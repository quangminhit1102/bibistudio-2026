import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import { createErpFixture } from "./helpers/erp.mjs";
import { serve } from "./helpers/http.mjs";
import { erpRoutes } from "../dist/erp/routes.js";
import { errorHandler } from "../dist/http/errors.js";
import { withErpRead } from "../dist/erp/read/context.js";

async function setup(t) {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const base = await serve(
    t,
    express()
      .use("/api", erpRoutes(f, f.auth, f.config))
      .use(errorHandler),
  );
  const admin = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
  const get = async (suffix, token = admin.accessToken) => {
    const res = await fetch(base + "/api/erp/customers" + suffix, {
      headers: token ? { Authorization: "Bearer " + token } : {},
    });
    return {
      status: res.status,
      cache: res.headers.get("cache-control"),
      body: res.headers.get("content-type")?.includes("json") ? await res.json() : null,
    };
  };
  return { ...f, get, id: f.ids.customer };
}
async function add(f, code, source = "erp_native", deleted = null) {
  const id = randomUUID();
  await f.pool.execute(
    "INSERT INTO customers(id,code,name,kind,vat_enabled,code_provenance,created_at,updated_at,deleted_at,active) VALUES(?,?,?,'company',0,?,NOW(3),NOW(3),?,?)",
    [id, code, code, source, deleted, deleted ? 0 : 1],
  );
  return id;
}

test("deleted records and child tabs require their own grants", async (t) => {
  const f = await setup(t);
  const gone = await add(f, "000", "erp_native", "2026-01-01");
  const website = await add(f, "001", "legacy_internal");
  for (let i = 0; i < 50; i++) await add(f, "A" + i);
  await f.pool.query("DELETE FROM role_permissions WHERE role_id='system-user'");
  for (const grant of ["customers.view", "sales.view", "pricing.view"])
    await f.pool.execute("INSERT INTO role_permissions VALUES('system-user',?)", [grant]);
  const user = await f.auth.login({ username: "user01", password: f.secrets.userPassword });
  const limited = (path) => f.get(path, user.accessToken);
  assert.match((await f.get("")).cache, /private/);
  const { body: page } = await limited("?status=all");
  assert.equal(page.customers.length, 50);
  assert.equal(page.moreCustomers, true);
  const sorted = await limited("?vat=no&sort=name&direction=desc&limit=10");
  assert.equal(sorted.body.total, 50);
  assert.equal(sorted.body.customers.length, 10);
  assert.equal(sorted.body.customers[0].code, "A9");
  assert.equal((await limited("?sort=secret")).status, 400);
  assert.equal(page.customers[0].code, "A0");
  assert.equal((await limited("?status=all&row=50")).body.customers.length, 1);
  assert.equal((await limited("?status=deleted")).status, 403);
  assert.equal((await limited("/" + gone)).status, 404);
  assert.deepEqual((await limited("/" + f.id)).body.allowedActions, []);
  assert.equal((await f.get("/" + f.id, null)).status, 401);
  assert.equal((await f.get("/bad")).status, 400);
  const outOfScope = await f.get("/" + website);
  assert.equal(outOfScope.status, 404);
  assert.deepEqual((await f.get("/" + gone)).body.allowedActions, ["restore"]);
  assert.equal((await f.get("?status=deleted")).body.customers[0].id, gone);
  const actor = await f.auth.authenticate(user.accessToken);
  const { customerTab } = await import("../dist/erp/customers/tabs.js");
  for (const tab of ["prices", "orders", "history"]) {
    const denied = await limited("/" + website + "/" + tab);
    assert.equal(denied.status, 403);
    assert.equal((await f.get("/" + website + "/" + tab)).status, 404);
    await assert.rejects(
      withErpRead(f, actor, f.config.jwtSecret, (c) => customerTab(c, website, tab, {})),
      { status: 403 },
    );
  }
  await f.pool.execute("INSERT INTO role_permissions VALUES('system-user','customers.history')");
  assert.equal((await limited("/" + gone + "/history")).status, 404);
  assert.equal((await f.get("/" + f.id + "/other")).status, 404);
});

test("Excel profile locks source fields, omits unmanaged data and reads only stored overrides", async (t) => {
  const f = await setup(t);
  await f.pool.query(
    "UPDATE customers SET code_provenance='excel_import',active=0,phone='0012',extra=JSON_OBJECT('raw','private')",
  );
  const detail = await f.get("/" + f.id);
  assert.equal(detail.status, 200);
  assert.match(detail.cache, /no-store/);
  assert.equal(detail.body.phone, "0012");
  assert.equal(detail.body.vat, true);
  assert.equal(detail.body.state, "inactive");
  assert.equal(detail.body.source, "excel_import");
  assert.ok(detail.body.updatedAt);
  assert.deepEqual(detail.body.allowedActions, ["update", "activate"]);
  for (const key of ["code", "source", "name", "kind", "address", "vat"])
    assert.ok(detail.body.lockedFields.includes(key));
  assert.ok(!JSON.stringify(detail.body).includes("private"));
  await f.pool.execute("INSERT INTO price_cells VALUES(?,1,1)", [f.id]);
  await f.pool.execute("INSERT INTO customer_prices VALUES(?,1,15)", [f.id]);
  const path = "/" + f.id + "/prices";
  const prices = (await f.get(path)).body;
  assert.equal(prices.items[0].price, "15.0000");
  assert.equal(prices.items[0].defaultPrice, "19.0000");
  assert.equal(prices.items[0].name, "Sổ tay");
  for (let i = 2; i <= 21; i++) {
    await f.pool.execute(
      "INSERT INTO sales_items(id,public_id,code,name,name_search,default_price) VALUES(?,?,?,'Sổ tay','so tay',19)",
      [i, randomUUID(), "SKU" + i],
    );
    await f.pool.execute("INSERT INTO price_cells VALUES(?,?,1)", [f.id, i]);
    await f.pool.execute("INSERT INTO customer_prices VALUES(?,?,15)", [f.id, i]);
  }
  const first = (await f.get(path)).body;
  assert.equal(first.items.length, 20);
  const next = path + "?cursor=" + first.nextCursor;
  assert.deepEqual(
    (await f.get(next)).body.items.map((item) => item.code),
    ["SKU21"],
  );
  await f.pool.query("UPDATE customers SET revision=revision+1");
  assert.equal((await f.get(next)).status, 409);
  await f.pool.query("DELETE FROM customer_prices");
  assert.deepEqual((await f.get(path)).body, { items: [], nextCursor: null });
});

test("history returns only safe customer differences, tied dates page stably and cursors expire", async (t) => {
  const f = await setup(t);
  const other = await add(f, "OTHER");
  for (let i = 1; i <= 22; i++) {
    const id = i === 22 ? other : f.id;
    await f.pool.execute(
      `INSERT INTO erp_master_versions(id,public_id,entity_type,entity_identity,customer_id,revision,before_snapshot,after_snapshot,actor_id,reason,created_at)
    VALUES(?,?,0,?,?,?,?,?,?,?,'2026-01-01')`,
      [
        912345677 + i,
        randomUUID(),
        id,
        id,
        i,
        JSON.stringify({ phone: "01", name: "Same", code_provenance: "erp_native" }),
        JSON.stringify({
          code_provenance: "erp_native",
          phone: "02",
          name: "Same",
          deleted_by: "private",
          extra: { secret: "private" },
        }),
        f.actor.principal.id,
        "edit " + i,
      ],
    );
  }
  // An older revision may have a later wall-clock time after a clock correction.
  await f.pool.execute(
    "UPDATE erp_master_versions SET created_at='2026-01-02' WHERE customer_id=? AND revision=1",
    [f.id],
  );
  const path = "/" + f.id + "/history";
  const first = await f.get(path);
  assert.equal(first.status, 200);
  const history = first.body;
  assert.equal(history.items.length, 20);
  const latest = history.items[0];
  assert.equal(latest.reason, "edit 21");
  assert.equal(latest.action, "update");
  assert.deepEqual(latest.changes, [{ field: "phone", before: "01", after: "02" }]);
  assert.ok(latest.actor);
  const response = JSON.stringify(history);
  const decoded = history.nextCursor
    .split(".")
    .map((part) => Buffer.from(part, "base64url").toString())
    .join("");
  for (const value of [response, decoded]) {
    assert.doesNotMatch(value, /private|_snapshot|actor_id|9123456|"owner"/);
    assert.ok(!value.includes(f.actor.principal.id));
  }
  const suffix = "?cursor=" + history.nextCursor;
  await f.pool.query("DELETE FROM role_permissions WHERE role_id='system-user'");
  await f.pool.query(
    "INSERT INTO role_permissions VALUES('system-user','customers.view'),('system-user','customers.history')",
  );
  const user = await f.auth.login({ username: "user01", password: f.secrets.userPassword });
  assert.equal((await f.get(path, user.accessToken)).status, 200);
  assert.equal((await f.get(path + suffix, user.accessToken)).status, 400);
  const second = (await f.get(path + suffix)).body;
  assert.deepEqual(
    second.items.map((x) => x.reason),
    ["edit 1"],
  );
  assert.equal(second.nextCursor, null);
  assert.equal((await f.get("/" + other + "/history" + suffix)).status, 400);
  assert.equal((await f.get("/" + f.id + "/prices" + suffix)).status, 400);
  assert.equal((await f.get(path + suffix + "x")).status, 400);
  await f.pool.query("UPDATE erp_aggregate_control SET data_revision=data_revision+1");
  assert.equal((await f.get(path + suffix)).status, 409);
});

test("orders use inclusive Vietnam dates and current hidden or voided versions", async (t) => {
  const f = await setup(t);
  for (let i = 1; i <= 23; i++) {
    const at =
      i === 1
        ? "2026-02-28 16:59:59.999"
        : i === 2
          ? "2026-02-28 17:00:00"
          : i === 23
            ? "2026-03-01 17:00:00"
            : "2026-03-01 16:59:59.999";
    await f.pool.execute(
      "INSERT INTO sales_orders(id,public_id,code,customer_id,source) VALUES(?,?,?,?,0)",
      [i, randomUUID(), "P" + i, f.id],
    );
    await f.pool.execute(
      `INSERT INTO sales_order_versions(id,public_id,order_id,revision,status,visible,customer_id,occurred_at,customer_snapshot,vat_enabled,line_subtotal,customer_subtotal,discrepancy,vat_amount,grand_total,calc_mode,field_provenance,calculation_version,reason)
    VALUES(?,?,?,1,2,0,?,?,'{}',1,19,19,0,1.52,20.52,0,'{}','1','test')`,
      [i, randomUUID(), i, f.id, at],
    );
    await f.pool.execute("UPDATE sales_orders SET current_version_id=?,revision=1 WHERE id=?", [
      i,
      i,
    ]);
    await f.pool.execute("INSERT INTO erp_order_current VALUES(?,?,?,2,0,?,19,19,1,0)", [
      i,
      i,
      f.id,
      at,
    ]);
  }
  const path = "/" + f.id + "/orders?from=2026-03-01&to=2026-03-01";
  const result = await f.get(path);
  assert.equal(result.status, 200);
  const { items, nextCursor } = result.body;
  assert.equal(items.length, 20);
  assert.equal(items[0].code, "P22");
  assert.equal(items[0].status, 2);
  assert.equal(items[0].visible, false);
  assert.equal(items[0].grandTotal, "20.5200000000");
  const suffix = "&cursor=" + nextCursor;
  assert.deepEqual(
    (await f.get(path + suffix)).body.items.map((x) => x.code),
    ["P2"],
  );
  assert.equal((await f.get(path.replace("to=2026-03-01", "to=2026-03-02") + suffix)).status, 400);
  assert.equal((await f.get(path.replace("03-01", "02-30"))).status, 400);
});

test("bad customer inputs identify fields without echoing query values", async (t) => {
  const f = await setup(t);
  for (const [path, field] of [
    ["?source=private", "source"],
    ["/bad", "id"],
    ["/" + f.id + "/orders?from=private", "from"],
    ["/" + f.id + "/history?cursor=private", "cursor"],
  ]) {
    const res = await f.get(path);
    assert.equal(res.status, 400);
    assert.equal(res.body.error.details.fields[0].field, field);
    assert.ok(res.body.error.details.fields[0].code);
    assert.ok(res.body.error.details.fields[0].message);
    assert.ok(!JSON.stringify(res.body).includes("private"));
  }
});

test("Excel adoption never exposes the previous Website profile in customer history", async (t) => {
  const f = await setup(t);
  await f.pool.query("UPDATE customers SET code_provenance='excel_import'");
  const old = JSON.stringify({ name: "Website only", code_provenance: "legacy_internal" });
  for (const [revision, before, after] of [
    [1, null, old],
    [2, old, JSON.stringify({ name: "ERP", code_provenance: "excel_import" })],
  ]) {
    await f.pool.execute(
      `INSERT INTO erp_master_versions(public_id,entity_type,entity_identity,customer_id,revision,before_snapshot,after_snapshot,reason)
      VALUES(?,0,?,?,?,?,?,'import')`,
      [randomUUID(), f.id, f.id, revision, before, after],
    );
  }
  const result = await f.get("/" + f.id + "/history");
  assert.equal(result.status, 200);
  assert.equal(result.body.items.length, 1);
  assert.deepEqual(result.body.items[0].changes, [{ field: "name", before: null, after: "ERP" }]);
});

test("history excludes unverified after snapshots and redacts unverified before snapshots", async (t) => {
  const f = await setup(t);
  const unknown = { name: "unverified" };
  for (const [revision, before, after] of [
    [1, null, unknown],
    [2, unknown, { name: "published", code_provenance: "erp_native" }],
    [3, null, { ...unknown, code_provenance: null }],
    [4, null, { ...unknown, code_provenance: "other" }],
  ]) {
    await f.pool.execute(
      `INSERT INTO erp_master_versions(public_id,entity_type,entity_identity,customer_id,revision,before_snapshot,after_snapshot,reason)
    VALUES(?,0,?,?,?,?,?,'edit')`,
      [randomUUID(), f.id, f.id, revision, JSON.stringify(before), JSON.stringify(after)],
    );
  }
  const result = await f.get("/" + f.id + "/history");
  assert.equal(result.status, 200);
  assert.equal(result.body.items.length, 1);
  assert.deepEqual(result.body.items[0].changes, [
    { field: "name", before: null, after: "published" },
  ]);
});

test("Excel contacts unlock only with explicit evidence from the original import", async (t) => {
  const f = await setup(t);
  await f.pool.query("UPDATE customers SET code_provenance='excel_import'");
  const fields = ["phone", "email", "representative", "notes"];
  const locked = async () => {
    const { body } = await f.get("/" + f.id);
    return fields.filter((field) => body.lockedFields.includes(field));
  };
  assert.deepEqual(await locked(), fields);
  const insert = async (revision, snapshot) =>
    f.pool.execute(
      `INSERT INTO erp_master_versions(public_id,entity_type,entity_identity,customer_id,revision,after_snapshot,reason)
  VALUES(?,0,?,?,?,?,'import')`,
      [randomUUID(), f.id, f.id, revision, JSON.stringify(snapshot)],
    );
  const empty = { phone: null, email: null, representative: null, notes: null };
  await insert(1, empty);
  assert.deepEqual(await locked(), fields);
  await insert(2, { ...empty, code_provenance: "excel_import", id: f.id, revision: 2 });
  await f.pool.query("UPDATE customers SET revision=2");
  await f.pool.execute("UPDATE erp_master_versions SET before_snapshot=? WHERE revision=2", [
    JSON.stringify({ id: f.id, revision: 1, code_provenance: "legacy_internal" }),
  ]);
  assert.deepEqual(await locked(), fields);
  await f.pool.query(
    "UPDATE erp_master_versions SET after_snapshot=JSON_OBJECT('code_provenance','legacy_internal') WHERE revision=1",
  );
  assert.deepEqual(await locked(), []);
  await f.pool.query(
    "UPDATE erp_master_versions SET after_snapshot=JSON_OBJECT('id',customer_id,'revision',2,'code_provenance','excel_import','phone','001','email',NULL) WHERE revision=2",
  );
  assert.deepEqual(await locked(), ["phone", "representative", "notes"]);
});

test("a surviving revision 2 edit cannot unlock Excel contacts by copying an import reason", async (t) => {
  const f = await setup(t);
  await f.pool.query("UPDATE customers SET code_provenance='excel_import',revision=2");
  const snapshot = {
    id: f.id,
    code_provenance: "excel_import",
    phone: null,
    email: null,
    notes: null,
    representative: null,
  };
  const reason = "excel-origin:" + randomUUID() + "; Q7 ending-only; reconcile:" + "a".repeat(64);
  await f.pool.execute(
    `INSERT INTO erp_master_versions(public_id,entity_type,entity_identity,customer_id,revision,before_snapshot,after_snapshot,reason)
    VALUES(?,0,?,?,2,?,?,?)`,
    [
      randomUUID(),
      f.id,
      f.id,
      JSON.stringify({ ...snapshot, revision: 1, phone: "001" }),
      JSON.stringify({ ...snapshot, revision: 2 }),
      reason,
    ],
  );
  const phoneLocked = async () => {
    const detail = await f.get("/" + f.id);
    assert.equal(detail.status, 200);
    return detail.body.lockedFields.includes("phone");
  };
  assert.equal(await phoneLocked(), true);
  await f.pool.query("UPDATE erp_master_versions SET before_snapshot=NULL");
  assert.equal(await phoneLocked(), true);
  await f.pool.execute("UPDATE erp_master_versions SET before_snapshot=?", [
    JSON.stringify({ id: f.id, revision: 1, code_provenance: "legacy_internal" }),
  ]);
  assert.equal(await phoneLocked(), false);
  await f.pool.execute(
    "UPDATE erp_master_versions SET before_snapshot=NULL,revision=1,after_snapshot=?",
    [JSON.stringify({ ...snapshot, revision: 1 })],
  );
  assert.equal(await phoneLocked(), false);
});

test("later Excel-to-Excel adoption needs the matching original publication", async (t) => {
  const f = await setup(t);
  const { source } = await import("./helpers/erp-import-source.mjs");
  const { stageWorkbook } = await import("../dist/erp/import/staging.js");
  const { reconcileBatch } = await import("../dist/erp/import/reconcile.js");
  const input = source();
  const batch = await stageWorkbook(f, f.actor, input);
  const run = await reconcileBatch(f, f.actor, {
    batchId: batch.batchId,
    manifest: input.manifest,
  });
  const id = input.mapped.customers[0].businessId;
  const actor = f.actor.principal.id;
  const reason = "excel-origin:" + batch.batchId + "; Q7 ending-only; reconcile:" + run.receiptHash;
  await f.pool.execute(
    "INSERT INTO customers(id,code,name,kind,vat_enabled,revision,created_at,updated_at,code_provenance) VALUES(?,?,'Existing','individual',0,3,NOW(3),NOW(3),'excel_import')",
    [id, input.mapped.customers[0].code],
  );
  const snapshot = {
    id,
    code_provenance: "excel_import",
    phone: null,
    email: null,
    notes: null,
    representative: null,
  };
  await f.pool.execute(
    `INSERT INTO erp_master_versions(public_id,entity_type,entity_identity,customer_id,revision,before_snapshot,after_snapshot,actor_id,reason)
    VALUES(?,0,?,?,3,?,?,?,?)`,
    [
      randomUUID(),
      id,
      id,
      JSON.stringify({ ...snapshot, revision: "2" }),
      JSON.stringify({ ...snapshot, revision: "3" }),
      actor,
      reason,
    ],
  );
  const locked = async () => (await f.get("/" + id)).body.lockedFields.includes("phone");
  assert.equal(await locked(), true);
  await f.pool.execute(
    "UPDATE legacy_mappings SET customer_id=? WHERE entity_type=0 AND business_id=?",
    [id, id],
  );
  await f.pool.execute(
    "INSERT INTO erp_operations(public_id,actor_id,actor_identity,client_key,action,target_type,target_identity,payload_hash,state,from_revision,to_revision,data_revision,reason) VALUES(?,?,?,?,'imports.publish',4,?,?,1,0,1,1,?)",
    [randomUUID(), actor, actor, randomUUID(), batch.batchId, "a".repeat(64), reason],
  );
  await f.pool.execute(
    "INSERT INTO erp_backup_receipts(public_id,receipt_hash,database_identity,schema_version,backup_sha256,assets_sha256,expires_at,evidence) VALUES(?,?,'fixture-only',9,?,?,DATE_ADD(NOW(3),INTERVAL 1 DAY),'{}')",
    [randomUUID(), "a".repeat(64), "a".repeat(64), "a".repeat(64)],
  );
  await f.pool.execute(
    `INSERT INTO erp_publications(public_id,batch_id,operation_id,reconciliation_run_id,backup_receipt_id,mapping_version,source_sha256,data_revision,actor_id,approval)
     SELECT ?,b.id,o.id,r.id,k.id,b.mapping_version,b.file_sha256,1,?,JSON_OBJECT('reconcileReceiptHash',r.receipt_hash)
     FROM import_batches b CROSS JOIN erp_operations o CROSS JOIN reconciliation_runs r CROSS JOIN erp_backup_receipts k WHERE r.receipt_hash=?`,
    [randomUUID(), actor, run.receiptHash],
  );
  await f.pool.query(
    "INSERT INTO erp_publication_entities(publication_id,dataset_id,business_id,source_version,mapping_version,mapping_id) SELECT p.id,m.dataset_id,m.business_id,m.source_version,m.mapping_version,m.id FROM legacy_mappings m CROSS JOIN erp_publications p WHERE m.entity_type=0",
  );
  assert.equal(await locked(), false);
  await f.pool.query("UPDATE erp_master_versions SET created_at=DATE_ADD(NOW(3),INTERVAL 1 DAY)");
  assert.equal(await locked(), true);
});
