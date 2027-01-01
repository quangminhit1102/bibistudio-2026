import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import { createErpFixture } from "./helpers/erp.mjs";
import { serve } from "./helpers/http.mjs";
import { erpRoutes } from "../dist/erp/routes.js";
import { saveCustomer } from "../dist/erp/customers/write.js";
import { errorHandler } from "../dist/http/errors.js";
import { installSecurity } from "../dist/http/security.js";

const create = {
  action: "create",
  changes: { name: " An ", kind: "company", vat: false, phone: "00123" },
};
const update = (id, changes) => ({
  action: "update",
  id,
  expectedRevision: 1,
  reason: " review ",
  changes,
});

async function setup(t) {
  const f = await createErpFixture(t);
  const app = express();
  installSecurity(app, f.config);
  const base = await serve(t, app.use("/api", erpRoutes(f, f.auth, f.config)).use(errorHandler));
  const login = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
  const send = async (path, body, status, headers = {}) => {
    const res = await fetch(base + "/api/erp/customers" + path, {
      method: path && path !== "/preview" ? "PATCH" : "POST",
      headers: {
        Origin: f.config.allowedOrigins[0],
        "Content-Type": "application/json",
        "X-Bibi-Request": "1",
        Authorization: "Bearer " + login.accessToken,
        ...headers,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    assert.equal(res.status, status);
    const data = await res.json();
    assert.match(res.headers.get("cache-control"), /private, no-store/);
    return data;
  };
  const command = async (intent, headers) => ({
    key: randomUUID(),
    intent,
    token: (await send("/preview", intent, 200, headers)).token,
  });
  const revision = () => f.scalar("SELECT data_revision FROM erp_aggregate_control WHERE id=1");
  return { ...f, send, command, revision };
}

test("tax code refuses unsafe extra data and stale revisions", async (t) => {
  const f = await setup(t);
  const { id } = await f.send("", await f.command(create), 201);
  const body = await f.command(update(id, { taxCode: "001" }));
  await f.pool.query("UPDATE customers SET extra=JSON_ARRAY(1) WHERE id=?", [id]);
  await f.send("/" + id, body, 409);
  assert.equal(await f.scalar("SELECT revision FROM customers WHERE id=?", [id]), "1");
  await f.pool.query("UPDATE customers SET extra=JSON_QUOTE('legacy') WHERE id=?", [id]);
  await f.send("/" + id, body, 409);
  await f.pool.query("UPDATE customers SET extra=NULL,revision=2 WHERE id=?", [id]);
  await f.send("/" + id, body, 409);
});

test("two concurrent creates and a late replay commit once", async (t) => {
  const f = await setup(t);
  const cmd = await f.command(create);
  const before = Number(await f.revision());
  const submit = () => f.send("", cmd, 201);
  const [first, second] = await Promise.all([submit(), submit()]);
  assert.deepEqual(first, second);
  assert.deepEqual(first, {
    id: first.id,
    code: "KH-" + first.id.slice(0, 8).toUpperCase(),
    revision: 1,
    state: "active",
  });
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  t.mock.timers.tick(301000);
  assert.deepEqual(await submit(), first);
  assert.deepEqual(
    await f.send(
      "",
      { ...cmd, intent: { ...create, changes: { ...create.changes, name: "An" } } },
      201,
    ),
    first,
  );
  const changed = { ...create, changes: { ...create.changes, name: "Other" } };
  assert.equal(
    (await f.send("", { ...cmd, intent: changed }, 409)).error.code,
    "IDEMPOTENCY_CONFLICT",
  );
  assert.equal(
    (await f.send("", { ...cmd, key: randomUUID() }, 409)).error.code,
    "CUSTOMER_PREVIEW_CHANGED",
  );
  assert.equal(await f.scalar("SELECT COUNT(*) FROM customers"), "1");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_master_versions"), "1");
  assert.equal(
    await f.scalar("SELECT COUNT(*) FROM audit_logs WHERE target_id=?", [first.id]),
    "1",
  );
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_operations"), "1");
  assert.equal(Number(await f.revision()), before + 1);
  assert.equal(
    await f.scalar("SELECT reason FROM erp_operations WHERE data_revision=?", [before + 1]),
    "Tạo khách hàng ERP",
  );
  assert.equal(
    await f.scalar(
      "SELECT COUNT(*) FROM customers WHERE active=1 AND vat_enabled=0 AND vat_rate=0 AND phone='00123' AND code_provenance='erp_native'",
    ),
    "1",
  );
  await f.pool.query("UPDATE erp_operations SET result_expires_at='2001-01-01'");
  assert.equal((await f.send("", cmd, 409)).error.code, "OPERATION_RESULT_EXPIRED");
  await f.pool.query("UPDATE erp_operations SET result_expires_at=NULL,tombstone=1,result=NULL");
  assert.equal((await f.send("", cmd, 409)).error.code, "OPERATION_RESULT_EXPIRED");
});

test("fresh duplicate evaluation serializes distinct keys and requires explicit confirmation", async (t) => {
  const f = await setup(t);
  const cmd = await f.command(create);
  await f.send("", cmd, 201);
  await f.send("", { ...cmd, key: randomUUID() }, 409);
  await f.send("", await f.command(create), 409);
  await f.send("", await f.command({ ...create, keepSeparate: true, reason: "Distinct" }), 201);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM customers"), "2");
});

test("PATCH rolls back failed audit, preserves snapshots and replays before revision checks", async (t) => {
  const f = await setup(t);
  const { id, code } = await f.send("", await f.command(create), 201);
  const path = "/" + id;
  await f.pool.query("UPDATE customers SET extra=JSON_OBJECT('source',42), active=0");
  const row = async () => JSON.parse(JSON.stringify((await f.rows("SELECT * FROM customers"))[0]));
  const before = await row();
  const cmd = await f.command(update(id, { vat: true, notes: " hello ", extra: {} }));
  const revision = await f.revision();
  await f.pool.query(
    "CREATE TRIGGER fail_audit BEFORE INSERT ON audit_logs FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture'",
  );
  await f.send(path, cmd, 503);
  assert.deepEqual(await row(), before);
  assert.equal(await f.revision(), revision);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_operations"), "1");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_master_versions"), "1");
  await f.pool.query("DROP TRIGGER fail_audit");
  const result = await f.send(path, cmd, 200);
  assert.deepEqual(result, { id, code, revision: 2, state: "inactive" });
  assert.deepEqual(await f.send(path, { ...cmd, token: "lost" }, 200), result);
  assert.equal(
    (await f.send(path, { ...cmd, key: randomUUID() }, 409)).error.code,
    "CUSTOMER_REVISION",
  );
  const after = await row();
  assert.equal(after.phone, "00123");
  assert.deepEqual(after.extra, before.extra);
  assert.equal(after.notes, "hello");
  assert.equal(after.vat_enabled, 1);
  assert.equal(Number(after.vat_rate), 10);
  const [version] = await f.rows(
    "SELECT CAST(before_snapshot AS CHAR) b,CAST(after_snapshot AS CHAR) a,reason FROM erp_master_versions WHERE entity_type=0 AND revision=2",
  );
  assert.deepEqual(JSON.parse(version.b), before);
  assert.deepEqual(JSON.parse(version.a), after);
  assert.equal(version.reason, "review");
});

test("PATCH rejects VAT changes when a draft appears after preview or is already present", async (t) => {
  const f = await setup(t);
  await f.seed("masters");
  const id = f.ids.customer;
  const intent = update(id, { vat: false });
  const cmd = await f.command(intent);
  await f.pool.execute(
    "INSERT INTO sales_orders(id,public_id,code,customer_id,source) VALUES(1,?,'draft',?,0)",
    [randomUUID(), id],
  );
  await f.pool.execute(
    `INSERT INTO sales_order_versions(id,public_id,order_id,revision,status,visible,customer_id,occurred_at,customer_snapshot,vat_enabled,line_subtotal,customer_subtotal,discrepancy,vat_amount,grand_total,calc_mode,field_provenance,calculation_version,reason)
    VALUES(1,?,1,1,0,0,?,NOW(3),'{}',1,19,19,0,1.52,20.52,0,'{}','1','test')`,
    [randomUUID(), id],
  );
  await f.pool.query("UPDATE sales_orders SET current_version_id=1,revision=1");
  assert.equal((await f.send("/" + id, cmd, 409)).error.code, "CUSTOMER_PREVIEW_CHANGED");
  assert.equal((await f.send("/" + id, await f.command(intent), 409)).error.code, "CUSTOMER_DRAFT");
  assert.equal(await f.scalar("SELECT vat_enabled FROM customers"), "1");
  await f.send("/" + id, await f.command(update(id, { notes: "OK" })), 200);
  assert.equal(
    await f.scalar(
      "SELECT COUNT(*) FROM sales_order_versions WHERE revision=1 AND grand_total=20.52 AND vat_enabled=1",
    ),
    "1",
  );
});

test("direct PATCH enforces Excel locks, provenance and Website isolation", async (t) => {
  const f = await setup(t);
  await f.seed("masters", "excel_import");
  const id = f.ids.customer;
  const path = "/" + id;
  const patch = (changes) => ({ key: randomUUID(), intent: update(id, changes), token: "invalid" });
  await f.send(path, patch({ notes: "x" }), 409);
  await f.pool.query("UPDATE customers SET phone='0001',vat_rate=0");
  const [original] = await f.rows("SELECT * FROM customers");
  await f.pool.execute(
    "INSERT INTO erp_master_versions(public_id,entity_type,entity_identity,customer_id,revision,after_snapshot,reason) VALUES(?,0,?,?,1,?,'import')",
    [randomUUID(), id, id, JSON.stringify(original)],
  );
  for (const changes of [{ name: "other" }, { vat: false }, { phone: null }])
    assert.equal((await f.send(path, patch(changes), 409)).error.code, "CUSTOMER_FIELD_LOCKED");
  await f.send(path, await f.command(update(id, { notes: "ERP" })), 200);
  assert.equal(
    await f.scalar(
      "SELECT COUNT(*) FROM customers WHERE vat_rate=0 AND vat_enabled=1 AND notes='ERP' AND phone='0001'",
    ),
    "1",
  );
  await f.pool.query("UPDATE customers SET code_provenance='legacy_internal'");
  await f.send(path, patch({ name: "other" }), 404);
});

test("writes reject wrong routes, origins, unknown keys and oversized JSON", async (t) => {
  const f = await setup(t);
  const cmd = await f.command(create);
  await f.send("", cmd, 403, { Origin: "https://invalid.example" });
  await f.send("", cmd, 415, { "Content-Type": "text/plain" });
  await f.send("", { ...cmd, key: "bad" }, 400);
  await f.send("", { ...cmd, revision: 1 }, 400);
  await f.send("/" + randomUUID(), cmd, 400);
  const escapedAtLimit = (command) => {
    const json = JSON.stringify(command).replaceAll("𠀀", "\\ud840\\udc00");
    const bytes = Buffer.byteLength(json);
    assert.ok(bytes > 32 * 1024 && bytes < 64 * 1024);
    return json + " ".repeat(64 * 1024 - bytes);
  };
  const changes = { address: "𠀀".repeat(1000), notes: "𠀀".repeat(2000) };
  const body = escapedAtLimit(
    await f.command({ ...create, changes: { ...create.changes, ...changes } }),
  );
  await f.send("", body + " ", 413);
  const { id } = await f.send("", body, 201);
  const patch = await f.command(
    update(id, { address: "𠀀".repeat(999), notes: "𠀀".repeat(1999) }),
  );
  await f.send("", patch, 400);
  await f.send("/" + randomUUID(), patch, 400);
  await f.send(
    "/" + id,
    { ...patch, intent: { action: "delete", id, expectedRevision: 1, reason: "no" } },
    400,
  );
  const payload = escapedAtLimit(patch);
  await f.send("/" + id, payload + " ", 413);
  await f.send("/" + id, payload, 200);
});

test("code collision rolls back and returns the allocation error", async (t) => {
  const f = await setup(t);
  await f.seed("masters", "legacy_internal");
  await f.pool.query(
    "CREATE TRIGGER collide BEFORE INSERT ON customers FOR EACH ROW SET NEW.code='TEST-" +
      f.ids.customer +
      "'",
  );
  const result = await f.send("", await f.command(create), 409);
  assert.equal(result.error.message, "Không thể cấp mã khách. Hãy thử lại.");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_operations"), "0");
});

test("revoked permission denies both new writes and replay", async (t) => {
  const f = await setup(t);
  await f.pool.query("DELETE FROM role_permissions WHERE role_id='system-user'");
  await f.pool.query(
    "INSERT INTO role_permissions VALUES('system-user','customers.view'),('system-user','customers.create')",
  );
  const { accessToken } = await f.auth.login({
    username: "user01",
    password: f.secrets.userPassword,
  });
  const headers = { Authorization: "Bearer " + accessToken };
  const staleActor = await f.auth.authenticate(accessToken);
  const cmd = await f.command(create, headers);
  await f.send("", cmd, 201, headers);
  const pending = await f.command(
    { ...create, changes: { ...create.changes, name: "other", phone: null } },
    headers,
  );
  await f.pool.query("DELETE FROM role_permissions WHERE role_id='system-user'");
  await f.send("", pending, 403, headers);
  await f.send("", cmd, 403, headers);
  await assert.rejects(saveCustomer(f, staleActor, cmd, f.config.jwtSecret), { status: 403 });
});
