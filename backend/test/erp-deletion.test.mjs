import test from "node:test";
import assert from "node:assert/strict";
import { createErpFixture } from "./helpers/erp.mjs";
import { changeRecords, trashList, checkAccess, impactBlock } from "../dist/erp/deletion.js";

test("Only full access can purge and restore", () => {
  for (const mode of ["restore", "purge"]) {
    assert.throws(() => checkAccess(mode, false), { code: "FORBIDDEN" });
    assert.doesNotThrow(() => checkAccess(mode, true));
  }
});
test("protect history and stock but allow hiding a historical master", () => {
  assert.match(impactBlock("purge", 1, 0, 0), /liên kết/);
  assert.equal(impactBlock("trash", 1, 0, 0), "");
  assert.match(impactBlock("trash", 1, 1, 0), /nháp/);
  assert.match(impactBlock("trash", 1, 0, 1), /kho/);
});
test("reject arbitrary tables, duplicate targets and bulk purge before querying", async () => {
  const row = { id: "00000000-0000-4000-8000-000000000001", revision: 1, kind: "items" };
  for (const rows of [
    [{ ...row, kind: "users" }],
    [row, row],
    [row, { ...row, kind: "customers" }],
    [],
  ])
    await assert.rejects(
      changeRecords({}, {}, "test", { mode: "purge", rows }),
      (e) => e.status === 400 || e.statusCode === 400,
    );
});
test("isolated fixture: undo, stale proof, restore, locked purge, protected SKU", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const row = { kind: "customers", id: f.ids.customer, revision: 1 };
  const run = (mode, token, entry = row) =>
    changeRecords(f, f.actor, f.config.jwtSecret, { mode, rows: [entry], token });
  const first = await run("purge");
  const trash = await run("trash");
  await assert.rejects(run("purge", trash.token), { code: "DELETE_CHANGED" });
  await run("trash", trash.token);
  await assert.rejects(run("purge", first.token), { code: "DELETE_CHANGED" });
  row.revision++;
  assert.equal((await trashList(f, f.actor, { page: 0, q: "ERP customer" })).rows.length, 1);
  await run("undo");
  assert.equal(await f.scalar("SELECT active FROM customers WHERE id=?", [row.id]), "1");
  row.revision++;
  await run("trash", (await run("trash")).token);
  row.revision++;
  await run("restore", (await run("restore")).token);
  row.revision++;
  assert.ok((await run("purge")).details[0].block);
  await run("trash", (await run("trash")).token);
  row.revision++;
  await assert.rejects(run("purge", (await run("purge")).token), { code: "PURGE_LOCKED" });
  assert.equal(await f.scalar("SELECT COUNT(*) FROM customers WHERE id=?", [row.id]), "1");
  const sku = {
    kind: "items",
    id: await f.scalar("SELECT public_id FROM sales_items WHERE id=1"),
    revision: 1,
  };
  const check = await run("purge", undefined, sku);
  assert.ok(check.details[0].block);
  await assert.rejects(run("purge", check.token, sku), { code: "DELETE_CHANGED" });
});
test("HTTP rejects unauthenticated and unprivileged calls, rolls back a protected batch", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const { admin, user, anonymous } = await f.http();
  const path = "/api/erp/records/change";
  const row = { kind: "customers", id: f.ids.customer, revision: 1 };
  const body = { mode: "purge", rows: [row] };
  await anonymous(path, { body, status: 401 });
  await user(path, { body, status: 403 });
  await user("/api/erp/records/trash", { body: { q: "", page: 0 }, status: 403 });
  const sku = {
    kind: "items",
    id: await f.scalar("SELECT public_id FROM sales_items WHERE id=1"),
    revision: 1,
  };
  const batch = { mode: "trash", rows: [row, sku] };
  const preview = await admin(path, { body: batch });
  assert.ok(preview.details.some((r) => r.block));
  await admin(path, { body: { ...batch, token: preview.token }, status: 409 });
  assert.equal(
    await f.scalar(
      "SELECT COUNT(*) FROM customers WHERE id=? AND active=1 AND deleted_at IS NULL",
      [row.id],
    ),
    "1",
  );
  assert.equal(
    await f.scalar(
      "SELECT COUNT(*) FROM erp_operations WHERE action IN ('customers.trash','sales_items.trash')",
    ),
    "0",
  );
});

import { distinctDrafts } from "../dist/erp/deletion-controls.js";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createDatabaseFixture } from "./helpers/database.mjs";
import { bridge } from "./helpers/native-backup.mjs";
import { runNativeTool } from "../dist/db/backup.js";
import { createContentBackup } from "../dist/content/backup-proof.js";

test("distinct drafts deduplicate shared links and reject conflicts and oversized batches", () => {
  const d = { id: randomUUID(), revision: 1, code: "D1" };
  assert.deepEqual(distinctDrafts([[d], [{ ...d }]]), [d]);
  assert.throws(() => distinctDrafts([[d], [{ ...d, revision: 2 }]]), { code: "DELETE_CHANGED" });
  assert.throws(
    () => distinctDrafts([Array.from({ length: 26 }, () => ({ ...d, id: randomUUID() }))]),
    { code: "DRAFT_LIMIT" },
  );
});

async function sale(admin, confirm = false) {
  const path = "/api/erp/sales-orders";
  const [{ id: itemId }] = (await admin(path + "/items")).rows;
  return async (customerId) => {
    const [quote] = (await admin(path + "/quotes", { body: { customerId, itemIds: [itemId] } }))
      .rows;
    const form = {
      customerId,
      customerRevision: 1,
      day: "2026-12-20",
      address: "Test",
      notes: "",
      vat: true,
      lines: [{ itemId, qty: "1", quote: quote.token }],
    };
    const write = (body) =>
      admin(path, { body: { key: randomUUID(), reason: "fixture", ...body } });
    const { id, revision } = await write({ action: "create", form });
    if (confirm) await write({ action: "confirm", id, revision });
    return id;
  };
}
const balance = "SELECT on_hand FROM erp_stock_balances WHERE sales_item_id=1 AND generation_id=1";
test("linked draft requires fresh consent and retry never cancels twice", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const { admin } = await f.http();
  const rows = [{ kind: "customers", id: f.ids.customer, revision: 1 }];
  const run = (extra) =>
    changeRecords(f, f.actor, f.config.jwtSecret, { mode: "trash", rows, ...extra });
  const stale = await run();
  const id = await (await sale(admin))(f.ids.customer);
  const documents = async () =>
    (await trashList(f, f.actor, { page: 0, q: "", documents: "sales" })).documents;
  assert.ok((await documents()).some((x) => x.id === id && x.state === "draft"));
  await assert.rejects(run({ token: stale.token }), { code: "DELETE_CHANGED" });
  const { drafts, token } = await run();
  assert.deepEqual(
    drafts.map((d) => d.id),
    [id],
  );
  await assert.rejects(run({ token }), { code: "DRAFT_CONSENT" });
  const accepted = { token, cancelDrafts: true };
  await run(accepted);
  assert.equal((await run(accepted)).replayed, true);
  assert.ok((await documents()).some((x) => x.id === id && x.state === "void"));
  assert.deepEqual(
    (await trashList(f, f.actor, { page: 0, q: "", documents: "receipts" })).documents,
    [],
  );
  assert.equal(await f.scalar("SELECT revision FROM sales_orders WHERE public_id=?", [id]), "2");
  assert.equal(
    await f.scalar(
      "SELECT status FROM sales_order_versions WHERE id=(SELECT current_version_id FROM sales_orders WHERE public_id=?)",
      [id],
    ),
    "2",
  );
  assert.equal(Number(await f.scalar(balance)), 10);
  await assert.rejects(run({ mode: "undo", rows: [{ ...rows[0], revision: 2 }] }), {
    code: "DELETE_CHANGED",
  });
});

test("isolated recovery drill restores only an independent fixture customer and preserves later posting", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const id = randomUUID();
  await f.pool.execute(
    "INSERT INTO customers(id,code,name,kind,vat_enabled,code_provenance,created_at,updated_at,active,deleted_at) VALUES(?,?,'Recovery fixture','individual',1,'erp_native',NOW(3),NOW(3),0,NOW(3))",
    [id, "TEST-" + id],
  );
  const verifier = await createDatabaseFixture(t);
  const dir = await mkdtemp(join(tmpdir(), "erp-recovery-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const assetDirectory = join(dir, "assets");
  await mkdir(assetDirectory, { mode: 0o700 });
  const fields =
    "id,code,name,kind,vat_enabled,code_provenance,created_at,updated_at,revision,active,deleted_at";
  const select = "SELECT " + fields + " FROM customers WHERE id=?";
  let recovered;
  const backup = await createContentBackup({
    pool: f.pool,
    database: f.dbConfig,
    verifyDatabase: verifier.config.database,
    directory: join(dir, "backup"),
    assetDirectory,
    releaseId: "d".repeat(40) + "-14",
    flavor: process.env.BIBI_TEST_DB_FLAVOR || "mariadb",
    runTool: (kind, args, io) => bridge(kind, args, io, runNativeTool),
    verifyRestored: async (_, db) => {
      assert.equal(db, verifier.config.database);
      [[recovered]] = await verifier.pool.execute(select, [id]);
    },
  });
  await backup.persist();
  f.clock.set(new Date());
  const login = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
  const actor = await f.auth.authenticate(login.accessToken);
  const { admin } = await f.http();
  const run = (token) =>
    changeRecords(f, actor, f.config.jwtSecret, {
      mode: "purge",
      rows: [{ kind: "customers", id, revision: 1 }],
      token,
    });
  const first = await run();
  assert.ok(first.backup);
  const posted = await (await sale(admin, true))(f.ids.customer);
  await assert.rejects(run(first.token), { code: "DELETE_CHANGED" });
  const fresh = await run();
  assert.equal(fresh.backup, null);
  assert.ok(!fresh.details[0].block);
  await assert.rejects(run(fresh.token), { code: "PURGE_LOCKED" });
  const snapshot = () => admin("/api/erp/sales-orders/" + posted);
  const before = await snapshot();
  assert.equal(Number(await f.scalar(balance)), 9);
  const [original] = await f.pool.execute(select, [id]);
  assert.deepEqual(original, [recovered]);
  // Simulate loss only on this synthetic, newly generated row in the disposable DB.
  const [loss] = await f.pool.execute(
    "DELETE FROM customers WHERE id=? AND code=? AND revision=1 AND NOT EXISTS(SELECT 1 FROM sales_orders WHERE customer_id=?)",
    [id, "TEST-" + id, id],
  );
  assert.equal(loss.affectedRows, 1);
  await f.pool.execute(
    "INSERT INTO customers(" + fields + ") VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    fields.split(",").map((k) => recovered[k]),
  );
  assert.deepEqual((await f.pool.execute(select, [id]))[0], original);
  assert.deepEqual(await snapshot(), before);
  assert.equal(Number(await f.scalar(balance)), 9);
});
