import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import { createErpFixture } from "./helpers/erp.mjs";
import { serve } from "./helpers/http.mjs";
import { erpRoutes } from "../dist/erp/routes.js";
import { errorHandler } from "../dist/http/errors.js";
import { installSecurity } from "../dist/http/security.js";
import { parseIntent } from "../dist/erp/customers/contracts.js";

const create = {
  action: "create",
  changes: {
    name: "Đặng  Ánh".normalize("NFD"),
    kind: "company",
    vat: false,
    phone: "001-23",
    email: "Test@example.org",
  },
};
async function setup(t) {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const app = express();
  installSecurity(app, f.config);
  const base = await serve(t, app.use("/api", erpRoutes(f, f.auth, f.config)).use(errorHandler));
  const login = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
  const post = async (intent, status = 200, token = login.accessToken, headers = {}) => {
    const res = await fetch(base + "/api/erp/customers/preview", {
      method: "POST",
      headers: {
        Origin: f.config.allowedOrigins[0],
        "X-Bibi-Request": "1",
        "Content-Type": "application/json",
        Authorization: "Bearer " + token,
        ...headers,
      },
      body: typeof intent === "string" ? intent : JSON.stringify(intent),
    });
    assert.equal(
      res.status,
      status,
      "HTTP " + res.status + " Cache-Control: " + res.headers.get("cache-control"),
    );
    assert.match(res.headers.get("cache-control"), /private, no-store/);
    return res.json();
  };
  const add = async (
    code,
    name,
    source = "erp_native",
    deleted = false,
    phone = null,
    email = null,
  ) => {
    const id = randomUUID();
    await f.pool.execute(
      "INSERT INTO customers(id,code,name,kind,vat_enabled,code_provenance,created_at,updated_at,deleted_at,active,phone,email) VALUES(?,?,?,'company',0,?,NOW(3),NOW(3),?,?,?,?)",
      [id, code, name, source, deleted ? "2026-01-01" : null, deleted ? 0 : 1, phone, email],
    );
    return id;
  };
  const existing = { id: f.ids.customer, expectedRevision: 1, reason: "review" };
  return { ...f, base, post, add, existing };
}

test("preview accepts maximum Unicode fields through 64 KiB and rejects one more byte", async (t) => {
  const f = await setup(t);
  const label = "a".repeat(60);
  const text = "𠀀";
  const changes = {
    name: text.repeat(255),
    representative: text.repeat(255),
    address: text.repeat(1000),
    notes: text.repeat(2000),
    email: label + "@" + (label + ".").repeat(3) + "studio",
  };
  const body = JSON.stringify({
    ...f.existing,
    action: "update",
    changes,
    reason: text.repeat(500),
  });
  const bytes = Buffer.byteLength(body);
  assert.ok(bytes > 16 * 1024);
  for (const [path, status] of [
    ["/api/erp/prices", 401],
    ["/api/erp/items", 413],
  ]) {
    const response = await fetch(f.base + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    assert.equal(response.status, status, path);
  }
  const result = await f.post(body);
  assert.equal(result.changes.find((x) => x.field === "notes").after, changes.notes);
  const escaped = body.replaceAll(text, "\\ud840\\udc00");
  assert.ok(Buffer.byteLength(escaped) > 32 * 1024);
  const atLimit = escaped + " ".repeat(64 * 1024 - Buffer.byteLength(escaped));
  await f.post(atLimit);
  await f.post(atLimit + " ", 401, "");
  assert.equal((await f.post(atLimit + " ", 413)).error.code, "PAYLOAD_TOO_LARGE");
});

test("hidden duplicates never affect visible preview", async (t) => {
  const f = await setup(t);
  await f.pool.query("DELETE FROM role_permissions WHERE role_id='system-user'");
  for (const grant of ["customers.view", "customers.create"])
    await f.pool.execute("INSERT INTO role_permissions VALUES('system-user',?)", [grant]);
  const { accessToken } = await f.auth.login({
    username: "user01",
    password: f.secrets.userPassword,
  });
  const limited = () => f.post(create, 200, accessToken);
  const oldToken = (await limited()).token;
  const claims = JSON.parse(Buffer.from(oldToken.split(".")[1], "base64url").toString());
  assert.deepEqual(Object.keys(claims).sort(), ["binding", "exp", "iat"]);
  assert.equal(claims.exp - claims.iat, 300);
  await f.add("stopped", "đặng ánh");
  await f.pool.query("UPDATE customers SET active=0 WHERE code='stopped'");
  await f.add("gone", "đặng ánh", "erp_native", true);
  await f.add("website", "đặng ánh", "legacy_internal");
  const beforeWrites = await f.counts();
  const hidden = await limited();
  assert.deepEqual(hidden.duplicates, []);
  assert.deepEqual(await f.counts(), beforeWrites);
  const { verifyPreview, previewCustomer } = await import("../dist/erp/customers/preview.js");
  const actor = await f.auth.authenticate(accessToken);
  const c = await f.pool.getConnection();
  t.after(() => c.release());
  const current = (input = create, who = actor) =>
    previewCustomer(c, who, parseIntent(input), f.config.jwtSecret);
  const adminBefore = await current(create, {
    ...actor,
    principal: { ...actor.principal, id: f.actor.principal.id },
  });
  const ownBefore = await current();
  assert.throws(() => verifyPreview(adminBefore.token, ownBefore), { status: 409 });
  verifyPreview(oldToken, await current());
  assert.deepEqual(
    (await f.post(create)).duplicates.map((x) => x.id),
    [],
  );
  const sameNameId = await f.add("same", "ĐẶNG Ánh", "excel_import");
  const composed = await limited();
  assert.deepEqual(composed.duplicates, [
    { id: sameNameId, code: "same", name: "ĐẶNG Ánh", state: "active" },
  ]);
  const changed = await current();
  assert.throws(() => verifyPreview(oldToken, changed), { status: 409 });
  const phone = await f.add("phone", "Other", "erp_native", false, "(001) 23");
  const email = await f.add("email", "First", "erp_native", false, "123", " TEST@example.org ");
  await f.add("different", "Another", "erp_native", false, "123");
  const result = await limited();
  assert.deepEqual(
    result.duplicates.map((x) => x.id),
    [email, phone, sameNameId].sort(),
  );
  assert.equal(result.changes.find((x) => x.field === "phone").after, "001-23");
  assert.equal(result.changes.find((x) => x.field === "name").after, create.changes.name);
  const fresh = await current();
  verifyPreview(result.token, fresh);
  assert.throws(() => verifyPreview(result.token + "x", fresh), { status: 409 });
  for (const other of [
    await current({ ...create, keepSeparate: true, reason: "different" }),
    await current(create, f.actor),
  ])
    assert.throws(() => verifyPreview(result.token, other), { status: 409 });
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  t.mock.timers.tick(301000);
  assert.throws(() => verifyPreview(result.token, fresh), { status: 409 });
});

test("preview requires session, origin, JSON, view and specific grant before lookup", async (t) => {
  const f = await setup(t);
  await f.post(create, 401, "");
  await f.post(create, 403, undefined, { Origin: "https://invalid.example" });
  await f.post(create, 415, undefined, { "Content-Type": "text/plain" });
  await f.pool.query("DELETE FROM role_permissions WHERE role_id='system-user'");
  const { accessToken } = await f.auth.login({
    username: "user01",
    password: f.secrets.userPassword,
  });
  await f.pool.query("INSERT INTO role_permissions VALUES('system-user','customers.create')");
  await f.post(create, 403, accessToken);
  await f.pool.query("INSERT INTO role_permissions VALUES('system-user','customers.view')");
  await f.post({ ...f.existing, id: randomUUID(), action: "delete" }, 403, accessToken);
  await f.post({ ...create, changes: { ...create.changes, code: "x", source: "erp_native" } }, 400);
  await f.post({ ...create, keepSeparate: true }, 400);
  await f.post(
    { ...f.existing, action: "activate", id: await f.add("web", "Web", "legacy_internal") },
    404,
  );
});

test("filtered edits exclude self and enforce Excel locks without a read scope", async (t) => {
  const f = await setup(t);
  const update = {
    ...f.existing,
    action: "update",
    changes: { name: "ERP customer", phone: "001" },
  };
  const edited = await f.post(update);
  assert.deepEqual(edited.duplicates, []);
  assert.deepEqual(edited.changes, [{ field: "phone", before: null, after: "001" }]);
  await f.post({ ...update, expectedRevision: 2 }, 409);
  await f.pool.query("UPDATE customers SET code_provenance='excel_import',phone='002'");
  const { evaluateCustomer } = await import("../dist/erp/customers/preview.js");
  const c = await f.pool.getConnection();
  try {
    const edit = (changes) => evaluateCustomer(c, f.actor, parseIntent({ ...update, changes }));
    await assert.rejects(edit({ email: "a@example.org" }), { status: 409 });
    const id = f.ids.customer;
    await c.execute(
      "INSERT INTO erp_master_versions(public_id,entity_type,entity_identity,customer_id,revision,after_snapshot,reason) VALUES(?,0,?,?,1,?,'import')",
      [
        randomUUID(),
        id,
        id,
        JSON.stringify({
          id,
          revision: 1,
          code_provenance: "excel_import",
          name: "ERP customer",
          code: "TEST-" + id,
          address: null,
          vat_enabled: 1,
          phone: "002",
          email: null,
          notes: null,
          representative: null,
        }),
      ],
    );
    for (const changes of [
      { phone: null },
      { name: "New" },
      { vat: false },
      { kind: "company" },
      { address: "New" },
    ])
      await assert.rejects(edit(changes), { status: 409, code: "CUSTOMER_FIELD_LOCKED" });
    assert.deepEqual((await edit({ email: "a@example.org" })).blockers, []);
    await f.post({ ...update, changes: { phone: null } }, 409);
    await c.query("UPDATE customers SET active=0");
    const unpublished = await f.post({ ...f.existing, action: "activate" });
    assert.equal(unpublished.blockers[0]?.code, "CUSTOMER_SOURCE");
  } finally {
    c.release();
  }
});

test("state, draft and reset price blockers disclose no order data", async (t) => {
  const f = await setup(t);
  const action = (action) => f.post({ ...f.existing, action });
  assert.ok((await action("delete")).blockers.length);
  assert.ok(
    (await f.post({ ...f.existing, action: "update", changes: { vat: true } })).blockers.length,
  );
  await f.pool.query("UPDATE customers SET active=0");
  const clean = await action("delete");
  assert.deepEqual(clean.blockers, []);
  assert.deepEqual(clean.changes, [{ field: "state", before: "inactive", after: "deleted" }]);
  await f.pool.query("UPDATE customers SET name=' '");
  assert.equal((await action("activate")).blockers[0]?.code, "CUSTOMER_INCOMPLETE");
  await f.pool.query("UPDATE customers SET name='ERP customer'");
  await f.pool.execute("INSERT INTO price_cells VALUES(?,1,1)", [f.ids.customer]);
  assert.equal((await action("delete")).blockers[0].code, "CUSTOMER_DEPENDENCIES");
  const { previewCustomer, verifyPreview } = await import("../dist/erp/customers/preview.js");
  const current = await previewCustomer(
    f.pool,
    f.actor,
    parseIntent({ ...f.existing, action: "delete" }),
    f.config.jwtSecret,
  );
  assert.throws(() => verifyPreview(clean.token, current), { status: 409 });
  await f.pool.query("UPDATE customers SET active=1");
  await f.pool.execute(
    "INSERT INTO sales_orders(id,public_id,code,customer_id,source) VALUES(1,?,'private-order',?,0)",
    [randomUUID(), f.ids.customer],
  );
  await f.pool.execute(
    `INSERT INTO sales_order_versions(id,public_id,order_id,revision,status,visible,customer_id,occurred_at,customer_snapshot,vat_enabled,line_subtotal,customer_subtotal,discrepancy,vat_amount,grand_total,calc_mode,field_provenance,calculation_version,reason)
    VALUES(1,?,1,1,0,0,?,NOW(3),'{}',1,19,19,0,1.52,20.52,0,'{}','1','test')`,
    [randomUUID(), f.ids.customer],
  );
  await f.pool.query("UPDATE sales_orders SET current_version_id=1,revision=1");
  assert.deepEqual((await action("deactivate")).blockers, []);
  for (const result of [
    await f.post({ ...f.existing, action: "update", changes: { vat: false } }),
  ]) {
    assert.equal(result.blockers[0].code, "CUSTOMER_DRAFT");
    assert.ok(!JSON.stringify(result).includes("private-order"));
  }
});
