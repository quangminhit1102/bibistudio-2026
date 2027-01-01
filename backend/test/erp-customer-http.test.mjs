import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createErpFixture } from "./helpers/erp.mjs";

import { cp, readFile, writeFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createDatabaseFixture } from "./helpers/database.mjs";
import { bridge } from "./helpers/native-backup.mjs";
import { runNativeTool } from "../dist/db/backup.js";
import { createContentBackup } from "../dist/content/backup-proof.js";
import { mapWorkbook } from "../dist/erp/import/mapping.js";
import { preflightWorkbook } from "../dist/erp/import/preflight.js";
import { identityCandidates } from "../dist/erp/import/identity.js";
import { stageWorkbook } from "../dist/erp/import/staging.js";
import { reconcileBatch } from "../dist/erp/import/reconcile.js";
import { publishBatch } from "../dist/erp/import/publish.js";
import { source } from "./helpers/erp-import-source.mjs";

const base = "/api/erp/customers";
const website = "/api/customers";
const availability = "/api/erp/availability";
const create = {
  action: "create",
  changes: { name: "Nhà sách thử", kind: "bookstore", vat: false, phone: "00123" },
};
const change = ({ id, revision }, action, changes) => ({
  id,
  expectedRevision: revision,
  action,
  reason: "Kiểm tra",
  ...(changes && { changes }),
});

async function command(client, intent) {
  const { token, expiresAt, blockers, duplicates } = await client(base + "/preview", {
    body: intent,
  });
  assert.ok(token && Number.isFinite(Date.parse(expiresAt)));
  assert.deepEqual(blockers, []);
  assert.deepEqual(duplicates, []);
  return { intent, token, key: randomUUID() };
}

test("tax code changes preserve private extras", async (t) => {
  const f = await createErpFixture(t);
  const { admin, user } = await f.http();
  const intent = { ...create, changes: { ...create.changes, taxCode: "001-02" } };
  const first = await admin(base, { body: await command(admin, intent), status: 201 });
  const path = base + "/" + first.id;
  await f.pool.query(
    "UPDATE customers SET extra=JSON_SET(extra,'$.other','private-key') WHERE id=?",
    [first.id],
  );
  const detail = await admin(path);
  assert.equal(detail.taxCode, "001-02");
  assert.equal(detail.extra, null);
  const body = await command(admin, change(first, "update", { taxCode: "003" }));
  await user(path, { method: "PATCH", body, status: 403 });
  const next = await admin(path, { method: "PATCH", body });
  assert.equal((await admin(path)).taxCode, "003");
  const history = await admin(path + "/history");
  assert.equal(history.items.length, 2);
  assert.equal(history.items[0].action, "update");
  assert.deepEqual(history.items[0].changes, [
    { field: "taxCode", before: "001-02", after: "003" },
  ]);
  assert.ok(!JSON.stringify(history).includes("private-key"));
  await admin(path, {
    method: "PATCH",
    body: await command(admin, change(next, "update", { taxCode: null })),
  });
  assert.equal((await admin(path)).taxCode, null);
  assert.equal(
    await f.scalar("SELECT JSON_UNQUOTE(JSON_EXTRACT(extra,'$.other')) FROM customers WHERE id=?", [
      first.id,
    ]),
    "private-key",
  );
});

test("availability distinguishes interrupted schema probes from definitive denials", async (t) => {
  const f = await createErpFixture(t);
  const { admin, user } = await f.http();
  assert.deepEqual(await admin(availability), { ready: true });
  const query = f.pool.query.bind(f.pool);
  let failAt = "information_schema.tables";
  t.mock.method(f.pool, "query", async (sql, ...args) => {
    if (sql.includes(failAt)) throw new Error("private probe failure");
    return query(sql, ...args);
  });
  assert.deepEqual(await user(availability), { ready: false });
  for (failAt of ["information_schema.tables", "SHOW CREATE TABLE"]) {
    const result = await admin(availability, { status: 503 });
    assert.equal(result.error.code, "SERVICE_UNAVAILABLE");
    assert.ok(!JSON.stringify(result).includes("private"));
  }
  failAt = "no failure";
  assert.deepEqual(await user(availability + "?site=1"), { ready: false, cutover: true });
  assert.deepEqual(await admin(availability), { ready: true });
  await f.pool.query("UPDATE content_schema_migrations SET state='dirty' WHERE version=9");
  assert.deepEqual(await admin(availability), { ready: false });
  await admin(base, { status: 503 });
  await f.pool.query(
    "UPDATE content_schema_migrations SET checksum=REPEAT('f',64) WHERE version=9",
  );
  assert.deepEqual(await admin(availability), { ready: false });
});

test("ERP9 HTTP readiness follows packaged site modules independently of schema and grants", async (t) => {
  const f = await createErpFixture(t);
  await f.pool.query("DELETE FROM role_permissions WHERE role_id='system-user'");
  for (const grant of [
    "customers.view",
    "customers.create",
    "customers.update",
    "customers.history",
  ])
    await f.pool.execute("INSERT INTO role_permissions VALUES('system-user',?)", [grant]);
  const siteDir = await mkdtemp(resolve("tests/fixtures/erp-off-"));
  t.after(() => rm(siteDir, { recursive: true, force: true }));
  await cp("tests/fixtures/site-blank", siteDir, { recursive: true });
  const config = join(siteDir, "site.config.ts");
  await writeFile(config, (await readFile(config, "utf8")).replace('"erp",', ""));
  const { user: enabled } = await f.http();
  assert.deepEqual(await enabled(availability), { ready: true });
  const body = await command(enabled, create);
  const { user: off, admin } = await f.http({ siteDir });
  assert.deepEqual(await off(availability), { ready: false });
  assert.equal((await admin(website)).total, 0);
  await off(base, { status: 503 });
  await off(base + "/preview", { body: create, status: 503 });
  await off(base, { body, status: 503 });
  assert.equal(await f.scalar("SELECT COUNT(*) FROM customers"), "0");
  const saved = await enabled(base, { body, status: 201 });
  const path = base + "/" + saved.id;
  assert.equal((await enabled(path)).id, saved.id);
  await off(path, { status: 503 });
  await off(path + "/history", { status: 503 });
  const patch = await command(enabled, change(saved, "update", { phone: "009" }));
  await off(path, { method: "PATCH", body: patch, status: 503 });
  assert.equal((await enabled(path)).revision, 1);
  for (const marker of [null, '"true"', "invalid"]) {
    const { admin: closed } = await f.http({ marker });
    assert.deepEqual(await closed(availability), { ready: false });
    await closed(base, { status: 503 });
  }
});

test("customer lifecycle from HTTP to immutable history", async (t) => {
  const f = await createErpFixture(t);
  const { admin, user, anonymous } = await f.http();
  const { admin: r0 } = await f.http({ erp: false });
  const { ready: r0Ready } = await r0(availability);
  assert.equal(r0Ready, false);
  await r0(base, { status: 503 });
  await r0(base + "/preview", { body: create, status: 503 });
  assert.equal((await admin(availability)).ready, true);
  await anonymous(base, { status: 401 });
  await user(base, { status: 403 });

  const body = await command(admin, create);
  const first = await admin(base, { body, status: 201 });
  const { id, code } = first;
  assert.deepEqual(first, {
    id,
    code: "KH-" + id.slice(0, 8).toUpperCase(),
    revision: 1,
    state: "active",
  });
  const path = base + "/" + id;
  const websiteCanReadNative = (await admin(website + "/" + id, { status: 404 })).id === id;
  assert.equal(websiteCanReadNative, false);
  assert.equal((await admin(website)).total, 0);

  const summary = {
    id,
    code,
    ...create.changes,
    source: "erp_native",
    address: null,
    email: null,
    representative: null,
    active: 1,
    deleted: null,
    revision: 1,
    state: "active",
    vat: 0,
    vatRate: 0,
  };
  const { kind, ...row } = summary;
  assert.deepEqual(await admin(base + "?q=00123"), {
    customers: [{ ...row, invoiceComplete: 0 }],
    total: 1,
    moreCustomers: false,
    items: [],
    moreItems: false,
  });
  const detail = await admin(path);
  assert.equal(typeof detail.updatedAt, "string");
  assert.deepEqual(detail, {
    ...row,
    kind,
    vat: false,
    notes: null,
    taxCode: null,
    companyName: null,
    billingAddress: null,
    invoiceEmails: null,
    extra: null,
    updatedAt: detail.updatedAt,
    lockedFields: ["code", "source"],
    allowedActions: ["update", "deactivate"],
  });
  for (const tab of ["orders", "prices"])
    assert.deepEqual(await admin(path + "/" + tab), { items: [], nextCursor: null });

  const results = [first];
  const actions = ["update", "deactivate", "delete", "restore", "activate"];
  for (const action of actions) {
    const update = action === "update";
    const intent = change(results.at(-1), action, update ? { vat: true, vatRate: 10 } : undefined);
    const result = await admin(update ? path : path + "/" + action, {
      method: update ? "PATCH" : "POST",
      body: await command(admin, intent),
    });
    const saved = await admin(path);
    assert.deepEqual(result, { id, code, revision: saved.revision, state: saved.state });
    results.push(result);
  }
  const states = results.map((r) => r.state);
  const revisions = results.map((r) => r.revision);
  assert.deepEqual(states, ["active", "active", "inactive", "deleted", "inactive", "active"]);
  assert.deepEqual(revisions, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(await admin(base, { body, status: 201 }), first);
  const history = await admin(path + "/history");
  assert.equal(history.nextCursor, null);
  assert.deepEqual(
    history.items.map((v) => v.action),
    ["create", ...actions].reverse(),
  );
  assert.deepEqual(history.items[4].changes, [
    { field: "vat", before: false, after: true },
    { field: "vatRate", before: 0, after: 10 },
  ]);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM audit_logs WHERE target_id=?", [id]), "6");
});

test("Website customers cannot enter ERP or receive direct price writes", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const { admin } = await f.http();
  const fields = { name: create.changes.name, kind: "individual", vatRate: 0 };
  const { id } = await admin(website, { body: fields, status: 201 });
  assert.equal((await admin(website + "/" + id)).name, fields.name);
  await admin(base + "/" + id, { status: 404 });
  const { customers, items } = await admin("/api/erp/prices");
  assert.deepEqual(
    customers.map((c) => c.id),
    [f.ids.customer],
  );
  const price = {
    itemId: items[0].id,
    customerId: id,
    price: "20",
    generation: 0,
    defaultRevision: 1,
    reason: "Kiểm tra",
    key: randomUUID(),
  };
  assert.equal(
    (await admin("/api/erp/prices", { body: price, status: 409 })).error.code,
    "PRICE_CONFLICT",
  );
  assert.equal(await f.scalar("SELECT COUNT(*) FROM price_cells"), "0");
  await admin("/api/erp/prices", {
    body: { ...price, customerId: f.ids.customer, key: randomUUID() },
  });
  assert.equal((await admin(base + "/" + f.ids.customer + "/prices")).items[0].price, "20.0000");
  const native = await admin(base, { body: await command(admin, create), status: 201 });
  await admin(website + "/" + native.id, {
    method: "PUT",
    body: { revision: 1, active: false },
    status: 404,
  });
  assert.equal((await admin(website)).total, 1);
  const preview = await admin(website + "/import", {
    body: {
      dryRun: true,
      rows: [{ row: 1, action: "create", fields: { ...fields, name: "ERP customer" } }],
    },
  });
  assert.deepEqual(preview.rows[0].matches, []);
});

test("two different keys race one preview; failed audit rolls back before retry", async (t) => {
  const f = await createErpFixture(t);
  const { admin } = await f.http();
  const body = await command(admin, create);
  const revision = () => f.scalar("SELECT data_revision FROM erp_aggregate_control WHERE id=1");
  const before = await revision();
  await admin(base, { body, status: 403, origin: "https://invalid.example" });
  await f.pool.query(
    "CREATE TRIGGER fail_audit BEFORE INSERT ON audit_logs FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture'",
  );
  const failed = await admin(base, { body, status: 503 });
  assert.equal(failed.error.code, "SERVICE_UNAVAILABLE");
  assert.equal(await revision(), before);
  for (const table of ["customers", "erp_master_versions", "erp_operations"])
    assert.equal(await f.scalar("SELECT COUNT(*) FROM " + table), "0");
  await f.pool.query("DROP TRIGGER fail_audit");
  const commands = [body, { ...body, key: randomUUID() }];
  const responses = await Promise.all(commands.map((body) => admin(base, { body, status: null })));
  assert.deepEqual(responses.map((r) => r.status).sort(), [201, 409]);
  const winner = responses.findIndex((r) => r.status === 201);
  assert.equal(responses[1 - winner].data.error.code, "CUSTOMER_PREVIEW_CHANGED");
  const saved = responses[winner].data;
  assert.deepEqual(await admin(base, { body: commands[winner], status: 201 }), saved);
  for (const table of ["customers", "erp_master_versions", "erp_operations"])
    assert.equal(await f.scalar("SELECT COUNT(*) FROM " + table), "1");
  assert.equal(
    await f.scalar("SELECT COUNT(*) FROM audit_logs WHERE target_id=?", [saved.id]),
    "1",
  );
  assert.equal(Number(await revision()), Number(before) + 1);
});

test("separate editors cannot overwrite each other or commit after revocation", async (t) => {
  const f = await createErpFixture(t);
  await f.pool.query("DELETE FROM role_permissions WHERE role_id='system-user'");
  await f.pool.query(
    "INSERT INTO role_permissions VALUES('system-user','customers.view'),('system-user','customers.update')",
  );
  const { admin, user } = await f.http();
  const first = await admin(base, { body: await command(admin, create), status: 201 });
  const path = base + "/" + first.id;
  assert.deepEqual((await user(path)).allowedActions, ["update"]);
  for (const tab of ["orders", "prices", "history"]) await user(path + "/" + tab, { status: 403 });
  await user(base + "/preview", { body: create, status: 403 });
  const edits = await Promise.all(
    [admin, user].map(async (client, i) => {
      const intent = change(first, "update", { notes: "Edit " + i });
      return { client, body: await command(client, intent) };
    }),
  );
  const responses = await Promise.all(
    edits.map(({ client, body }) => client(path, { method: "PATCH", body, status: null })),
  );
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  const current = await user(path);
  assert.equal(current.revision, 2);
  assert.equal(
    current.notes,
    edits[responses.findIndex((r) => r.status === 200)].body.intent.changes.notes,
  );
  const body = await command(user, change(current, "update", { notes: "Not allowed" }));
  await f.pool.query(
    "DELETE FROM role_permissions WHERE role_id='system-user' AND permission_id='customers.update'",
  );
  await user(path, { method: "PATCH", body, status: 403 });
  assert.equal((await admin(path)).revision, 2);
  assert.equal((await admin(path + "/history")).items.length, 2);
});

async function publish(t, f, input) {
  const { manifest } = input;
  const { batchId } = await stageWorkbook(f, f.actor, input);
  const proof = await reconcileBatch(f, f.actor, { batchId, manifest });
  assert.equal(proof.ok, true);
  const root = resolve(".superpowers/sdd/2026-12-13-erp-p1");
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, "customer-http-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const assetDirectory = join(dir, "assets");
  await mkdir(assetDirectory, { mode: 0o700 });
  const verifier = await createDatabaseFixture(t);
  const backup = await createContentBackup({
    pool: f.pool,
    database: f.dbConfig,
    verifyDatabase: verifier.config.database,
    directory: join(dir, "backup"),
    assetDirectory,
    releaseId: "d".repeat(40) + "-14",
    flavor: process.env.BIBI_TEST_DB_FLAVOR || "mariadb",
    runTool: (kind, args, io) => bridge(kind, args, io, runNativeTool),
  });
  await backup.persist();
  f.clock.set(new Date());
  const request = {
    batchId,
    expectedMappingVersion: manifest.mappingVersion,
    operationKey: randomUUID(),
    backupReceiptHash: backup.receiptHash,
    reconcileReceiptHash: proof.receiptHash,
  };
  await publishBatch(f, f.actor, request);
  assert.equal((await publishBatch(f, f.actor, request)).replayed, true);
}

function appendCustomer(original) {
  const { workbook, approval, manifest } = structuredClone(original);
  const extra = source({ extraCustomers: 1 });
  const row = "Khách Hàng!3";
  approval.customerRows[row] = extra.approval.customerRows[row];
  workbook.cells.push(
    ...extra.workbook.cells.filter((c) => c.sheet === "Khách Hàng" && c.address.endsWith("3")),
  );
  workbook.sha256 = "c".repeat(64);
  const mapped = mapWorkbook(workbook, approval);
  const key = (r) => JSON.stringify([r.kind, r.source]);
  const prior = new Map(manifest.rows.map((r) => [key(r), r.businessId]));
  manifest.sourceVersion = "v2";
  manifest.sourceSha256 = workbook.sha256;
  manifest.rows = identityCandidates(mapped).map((r) => ({
    ...r,
    businessId: r.businessId ?? prior.get(key(r)) ?? randomUUID(),
  }));
  return { workbook, approval, manifest, mapped, preflight: preflightWorkbook(workbook) };
}

test("append-only reimport preserves HTTP contacts, stop state and immutable order and price history", async (t) => {
  const f = await createErpFixture(t);
  f.clock.set(new Date());
  f.actor = await f.auth.authenticate(
    (await f.auth.login({ username: "admin", password: f.secrets.masterPassword })).accessToken,
  );
  const input = source();
  await publish(t, f, input);
  const { admin } = await f.http();
  const id = input.mapped.customers[0].businessId;
  const path = base + "/" + id;
  const initial = await admin(path);
  assert.equal(initial.source, "excel_import");
  const provenance = () =>
    f.scalar(
      "SELECT reason FROM erp_master_versions WHERE customer_id=? ORDER BY revision LIMIT 1",
      [id],
    );
  const stored = await provenance();
  const [, batch, digest] = stored.match(
    /^excel-origin:([a-f0-9-]+); Q7 ending-only; reconcile:([a-f0-9]{64})$/,
  );
  const history = await admin(path + "/history");
  assert.equal(history.items[0].reason, "Nhập từ Excel");
  for (const privatePart of [batch, digest, "excel-origin:", "reconcile:"])
    assert.ok(!JSON.stringify(history).includes(privatePart));
  assert.equal(await provenance(), stored);
  assert.ok(initial.lockedFields.includes("name"));
  await admin(website + "/" + id, { status: 404 });
  const locked = await admin(base + "/preview", {
    body: change(initial, "update", { name: "Rejected" }),
    status: 409,
  });
  assert.equal(locked.error.code, "CUSTOMER_FIELD_LOCKED");
  const orders = path + "/orders?from=2026-07-01&to=2026-07-31";
  const before = await admin(orders);
  assert.ok(before.items.length > 0);
  for (const order of before.items) {
    assert.deepEqual(Object.keys(order).sort(), [
      "code",
      "customerSubtotal",
      "grandTotal",
      "lineSubtotal",
      "occurredAt",
      "status",
      "visible",
    ]);
    assert.match(order.code, /\S/);
    assert.match(order.occurredAt, /^2026-07-\d{2}[ T]\d{2}:\d{2}:\d{2}/);
    assert.ok([0, 1, 2].includes(order.status));
    assert.equal(typeof order.visible, "boolean");
    assert.match(order.grandTotal, /^-?\d+(\.\d+)?$/);
  }
  const prices = await admin(path + "/prices");
  assert.ok(prices.items.length > 0);
  const snapshots = () =>
    f.rows("SELECT id,customer_snapshot,grand_total FROM sales_order_versions ORDER BY id");
  const original = await snapshots();
  const edit = change(initial, "update", { phone: "001234" });
  edit.reason = "excel-origin: kiểm tra liên hệ";
  const updated = await admin(path, { method: "PATCH", body: await command(admin, edit) });
  assert.deepEqual(
    (await admin(path + "/history")).items.map((v) => v.reason),
    [edit.reason, "Nhập từ Excel"],
  );
  await admin(path + "/deactivate", { body: await command(admin, change(updated, "deactivate")) });
  await publish(t, f, appendCustomer(input));
  const stopped = await admin(path);
  assert.deepEqual([stopped.phone, stopped.state, stopped.revision], ["001234", "inactive", 3]);
  assert.equal((await admin(base + "?source=excel_import&status=all")).customers.length, 2);
  assert.deepEqual(await admin(orders), before);
  assert.deepEqual(await admin(path + "/prices"), prices);
  assert.deepEqual(await snapshots(), original);
  const result = await admin(path + "/activate", {
    body: await command(admin, change(stopped, "activate")),
  });
  assert.equal(result.state, "active");
});

test("Separate store and invoice fields validate every email, update and keep history", async (t) => {
  const f = await createErpFixture(t);
  const { admin } = await f.http();
  const changes = {
    ...create.changes,
    email:"contact@example.org",representative:"Người đại diện cũ",
    address: "Cửa hàng",
    companyName: "Công ty A",
    billingAddress: "Trụ sở",
    invoiceEmails: "a@example.org, b@example.org",
    taxCode: "001234",
  };
  await admin(base + "/preview", {
    body: { action: "create", changes: { ...changes, invoiceEmails: "a@example.org, bad" } },
    status: 400,
  });
  const first = await admin(base, {
    body: await command(admin, { action: "create", changes }),
    status: 201,
  });
  const path = base + "/" + first.id;
  const detail = await admin(path);
  for (const k of ["address", "companyName", "billingAddress", "invoiceEmails", "taxCode"])
    assert.equal(detail[k], changes[k]);
  assert.equal(Number((await admin(base)).customers[0].invoiceComplete), 1);
  await admin(path, {
    method: "PATCH",
    body: await command(admin, change(first, "update", { companyName: "B", invoiceEmails: null })),
  });
  const after = await admin(path);
  assert.equal(after.companyName, "B");
  for(const k of ["phone","email","representative","address","billingAddress"])assert.equal(after[k],changes[k]);
  assert.equal(after.invoiceEmails, null);
  assert.equal(after.taxCode, "001234");
  assert.equal(Number((await admin(base)).customers[0].invoiceComplete), 0);
  assert.ok(
    (await admin(path + "/history")).items[0].changes.some((r) => r.field === "companyName"),
  );
});
