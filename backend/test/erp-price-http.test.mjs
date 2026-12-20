import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createErpFixture } from "./helpers/erp.mjs";

const path = "/api/erp/prices";
async function setup(t) {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const { admin, user, anonymous } = await f.http();
  const { items } = await admin(path);
  const cell = {
    itemId: items[0].id,
    customerId: f.ids.customer,
    generation: 0,
    defaultRevision: 1,
    price: "0.0001",
  };
  const base = { ...cell, customerId: null, price: "1000000000.0000" };
  const command = { key: randomUUID(), reason: "Bán lẻ" };
  return { f, admin, user, anonymous, cell, base, command };
}

test("pricing HTTP: strict decimals, inherited resets, batch replay and per-cell audit", async (t) => {
  const { f, admin, cell, base, command } = await setup(t);
  const save = (body, status = 200) => admin(path, { body, status });
  for (const price of [
    0,
    1,
    null,
    "",
    "-1",
    "1.00001",
    "01",
    "1e2",
    "1000000000.0001",
    "1,2",
    " 1",
  ])
    await save({ ...cell, ...command, price }, 400);
  for (const changes of [
    [],
    [base, { ...base, itemId: base.itemId.toUpperCase() }],
    [cell, cell],
    [{ ...base, price: "0.00" }],
    [{ ...cell, price: "0" }],
    [{ ...base, actorId: "fake" }],
    Array(51).fill(base),
  ])
    await save({ ...command, changes }, 400);
  await f.pool.execute(
    "INSERT INTO sales_orders(public_id,code,customer_id,source) VALUES(?,'PGH-202612-10001',?,0)",
    [randomUUID(), f.ids.customer],
  );
  const order = await f.scalar("SELECT MAX(id) FROM sales_orders");
  await f.pool.execute(
    "INSERT INTO sales_order_versions(public_id,order_id,revision,status,visible,customer_id,occurred_at,customer_snapshot,vat_enabled,line_subtotal,customer_subtotal,discrepancy,vat_amount,grand_total,calc_mode,field_provenance,calculation_version,reason) VALUES(?,?,1,0,1,?,NOW(3),'{}',1,19,19,0,1.52,20.52,0,'{}','exact_v1','fixture')",
    [randomUUID(), order, f.ids.customer],
  );
  const version = await f.scalar("SELECT MAX(id) FROM sales_order_versions");
  await f.pool.execute(
    "INSERT INTO sales_line_versions(public_id,order_version_id,order_id,line_no,sales_item_id,report_key_id,stock_policy,qty,unit_price,line_total,name_snapshot,field_provenance,price_source) VALUES(?,?,?,1,1,1,0,1,19,19,'SKU','{}',0)",
    [randomUUID(), version, order],
  );
  const snapshots = () =>
    Promise.all(
      ["sales_order_versions", "sales_line_versions"].map((table) =>
        f.rows("SELECT * FROM " + table),
      ),
    );
  const saved = await snapshots();
  const batch = { ...command, changes: [base, cell] };
  assert.deepEqual(await save(batch), { count: 2 });
  assert.deepEqual(await save(batch), { count: 2 });
  await save({ ...batch, reason: "changed" }, 409);
  const matrix = await admin(path);
  assert.equal(matrix.items[0].defaultPrice, "1000000000.0000");
  assert.equal(matrix.cells[0].price, "0.0001");
  assert.equal(matrix.history.length, 2);
  assert.equal(
    await f.scalar("SELECT COUNT(*) FROM audit_logs WHERE action LIKE 'erp.pricing.%'"),
    "2",
  );
  assert.equal(
    await f.scalar(
      "SELECT COUNT(*) FROM erp_operations WHERE action LIKE 'pricing.%' AND data_revision IS NOT NULL",
    ),
    "2",
  );
  const reset = {
    ...cell,
    ...command,
    key: randomUUID(),
    defaultRevision: 2,
    generation: 1,
    price: "0.0000",
  };
  assert.deepEqual(await save(reset), { revision: 2 });
  const after = await admin(path);
  assert.equal(after.cells[0].price, null);
  assert.equal(after.cells[0].generation, "2");
  assert.equal(after.history.find((h) => h.afterPrice === null).beforePrice, "0.0001");
  await save({ ...reset, key: randomUUID(), generation: 2 }, 409);
  await save({ ...reset, key: randomUUID(), price: "0.01" }, 409);
  await save({ ...reset, key: randomUUID(), generation: 2, price: "0.01" });
  assert.equal((await admin(path)).cells[0].price, "0.0100");
  await f.pool.query(
    "UPDATE customer_price_versions SET reason='excel-origin:private; reconcile:private',operation_id=NULL",
  );
  assert.doesNotMatch(JSON.stringify((await admin(path)).history), /private/);
  assert.deepEqual(await snapshots(), saved);
});

test("two editors: stale cell rolls back all prices, evidence and data revision", async (t) => {
  const { f, admin, user, cell, base, command } = await setup(t);
  for (const code of ["pricing.view", "customers.view", "sales_items.view", "pricing.update"])
    await f.pool.execute("INSERT INTO role_permissions VALUES ('system-user',?)", [code]);
  const body = { ...command, ...cell };
  await user(path, { body });
  assert.equal((await user(path)).history, undefined);
  const digest = async () =>
    Promise.all(
      [
        "SELECT data_revision FROM erp_aggregate_control",
        "SELECT COUNT(*) FROM erp_operations",
        "SELECT COUNT(*) FROM audit_logs WHERE action LIKE 'erp.pricing.%'",
        "SELECT COUNT(*) FROM erp_master_versions",
        "SELECT COUNT(*) FROM customer_price_versions",
      ].map((sql) => f.scalar(sql)),
    );
  const before = await digest();
  await admin(path, { body: { ...command, changes: [base, cell] }, status: 409 });
  assert.deepEqual(await digest(), before);
  assert.equal((await admin(path)).items[0].defaultPrice, "19.0000");
  await f.pool.query(
    "DELETE FROM role_permissions WHERE role_id='system-user' AND permission_id='pricing.update'",
  );
  await user(path, { body, status: 403 });
});

test("pricing HTTP blocks missing grants, anonymous, R0 and disabled module", async (t) => {
  const { f, admin, user, anonymous, cell, command } = await setup(t);
  const body = { ...command, ...cell };
  for (const [client, status] of [
    [anonymous, 401],
    [user, 403],
    [(await f.http({ erp: false })).admin, 503],
    [(await f.http({ marker: null })).admin, 503],
  ]) {
    await client(path, { status });
    await client(path, { body, status });
  }
  await admin(path, { body, origin: "https://invalid.example", status: 403 });
  assert.equal(await f.scalar("SELECT COUNT(*) FROM price_cells"), "0");
});

test("matrix keys use the customer identity returned by the server", async (t) => {
  const { admin, cell, command } = await setup(t);
  await admin(path, { body: { ...cell, ...command, customerId: cell.customerId.toUpperCase() } });
  const matrix = await admin(path + "?customer=ERP&q=so%20tay");
  assert.equal(matrix.cells[0].customerId, matrix.customers[0].id);
  assert.equal(matrix.cells[0].itemId, matrix.items[0].id);
  assert.equal((await admin(path + "?customer=not-found")).cells.length, 0);
});
