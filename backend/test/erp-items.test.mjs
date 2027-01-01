import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createErpFixture } from "./helpers/erp.mjs";
import { withErpWrite } from "../dist/erp/transaction.js";

const path = "/api/erp/items";
const fields = { itemType: "Sổ tay", name: "Sổ tay", barcode: "00123", unit: "Cuốn" };
const create = { action: "create", key: randomUUID(), ...fields, defaultPrice: "0.1234" };
test("SKU HTTP: strict decimals, duplicate keys, revision, lifecycle and replay", async (t) => {
  const f = await createErpFixture(t);
  await f.pool.query(
    "INSERT INTO role_permissions(role_id,permission_id) VALUES('system-user','sales_items.view'),('system-user','sales_items.import'),('system-user','product.update')",
  );
  const { admin, user } = await f.http();
  await user(path);
  const save = (body, status = 200) => admin(path, { body, status });
  await user(path, { body: create, status: 403 });
  await user(path + "?export=1", { status: 403 });
  for (const defaultPrice of ["0", "-1", "1e2", 1, "0.00001", "1000000001"])
    await save({ ...create, defaultPrice }, 400);
  await save({ ...create, itemType: undefined }, 400);
  const result = await save(create);
  assert.equal((await admin(path)).items[0].itemType, "Sổ tay");
  const lookup = { body: { key: create.key } };
  assert.deepEqual(await admin(path + "/reconcile", lookup), { saved: true });
  assert.deepEqual(await user(path + "/reconcile", lookup), { saved: false });
  assert.deepEqual(await save(create), result);
  assert.equal((await save({ ...create, name: "Khác" }, 409)).error.code, "IDEMPOTENCY_CONFLICT");
  await save({ ...create, code: "B", key: randomUUID() }, 400);
  const duplicate = await save({ ...create, barcode: " 00123 ", key: randomUUID() }, 409);
  assert.match(duplicate.error.message, /Mã vạch/);
  const id = result.id;
  const edit = {
    action: "update",
    id,
    expectedRevision: 1,
    key: randomUUID(),
    ...fields,
    name: "Bìa",
  };
  await save({ ...edit, defaultPrice: "5" }, 400);
  await save(edit);
  await save({ ...edit, key: randomUUID() }, 409);
  const [item] = (await admin(path)).items;
  assert.equal(item.code, "SP-" + id.slice(0, 8).toUpperCase());
  assert.equal(item.name, "Bìa");
  assert.equal(item.defaultPrice, "0.1234");
  assert.equal(item.barcode, "00123");
  await save({ action: "deactivate", id, key: randomUUID(), expectedRevision: 2 });
  assert.equal((await admin("/api/erp/prices")).items.length, 0);
  assert.equal((await admin(path + "?status=inactive")).total, 1);
  await save({ action: "activate", id, key: randomUUID(), expectedRevision: 3 });
  await save({ action: "delete", id, key: randomUUID(), expectedRevision: 4 });
  assert.equal((await admin(path + "?status=active")).total, 0);
  assert.equal((await admin(path + "?status=deleted")).total, 1);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_master_versions"), "5");
  assert.equal(await f.scalar("SELECT data_revision FROM erp_aggregate_control"), "5");
});

test("SKU links: nonzero balance, customer prices and draft receipts", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const { admin } = await f.http();
  const [{ id }] = (await admin(path)).items;
  const blocked = async (action, pattern) => {
    const { error } = await admin(path, {
      body: { action, id, key: randomUUID(), expectedRevision: 1 },
      status: 409,
    });
    assert.match(error.message, pattern);
  };
  await blocked("delete", /tồn/);
  await blocked("deactivate", /tồn/);
  await f.pool.query("UPDATE erp_stock_balances SET on_hand=0");
  await admin("/api/erp/prices", {
    body: {
      itemId: id,
      customerId: f.ids.customer,
      price: "23",
      defaultRevision: 1,
      generation: 0,
      reason: "Test",
      key: randomUUID(),
    },
  });
  await blocked("delete", /giá riêng/);
  for (const [generation, price] of [
    [1, "X"],
    [2, "0"],
  ]) {
    await admin("/api/erp/prices", {
      body: {
        itemId: id,
        customerId: f.ids.customer,
        price,
        defaultRevision: 1,
        generation,
        reason: "Test",
        key: randomUUID(),
      },
    });
    const tab = await admin("/api/erp/customers/" + f.ids.customer + "/prices");
    if (price === "X") {
      assert.equal(tab.items[0].price, "X");
      await blocked("delete", /giá riêng/);
    } else assert.deepEqual(tab.items, []);
  }
  await f.pool.query("INSERT INTO stock_receipts(public_id,code,source) VALUES(UUID(),'P01',0)");
  await f.pool.query(
    "INSERT INTO receipt_versions(public_id,receipt_id,revision,status,occurred_at,field_provenance,reason) VALUES(UUID(),1,1,0,NOW(),'{}','Test')",
  );
  await f.pool.query(
    "INSERT INTO receipt_line_versions(public_id,version_id,receipt_id,line_no,sales_item_id,qty,name_snapshot,field_provenance) VALUES(UUID(),1,1,1,1,1,'A','{}')",
  );
  await f.pool.query("UPDATE stock_receipts SET current_version_id=1");
  await blocked("deactivate", /nháp/);
  await blocked("delete", /phiếu nhập/);
});

test("SKU search, stable sorted pages and transaction-scoped import rollback", async (t) => {
  const f = await createErpFixture(t);
  const { admin } = await f.http();
  for (let n = 0; n < 12; n++)
    await f.pool.execute(
      "INSERT INTO sales_items(public_id,code,name,name_search,default_price,active) VALUES(UUID(),?,'Sổ %','so %',?,1)",
      ["X" + n, n + 1],
    );
  const page = await admin(
    path + "?q=so%20%25&sort=defaultPrice&direction=desc&page=2&pageSize=10&status=active",
  );
  assert.equal(page.total, 12);
  assert.deepEqual(
    page.items.map((i) => i.code),
    ["X1", "X0"],
  );
  await admin(path + "?sort=internalId", { status: 400 });
  assert.equal((await admin(path + "?pageSize=10&export=1")).items.length, 12);
  const { createItem } = await import("../dist/erp/items/write.js");
  await assert.rejects(
    withErpWrite(f, f.actor, "sales_items.import", async (c) => {
      const { action, key, ...data } = create;
      await createItem(c, data, key);
      throw new Error("rollback");
    }),
    /rollback/,
  );
  assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_items"), "12");
});
test("Immutable SKU edits preserve a missing unit but cannot erase an existing one", async (t) => {
  const f = await createErpFixture(t);
  const { admin } = await f.http();
  const { id } = await admin(path, { body: create });
  const body = {
    action: "update",
    ...fields,

    unit: null,
    id,
    key: randomUUID(),
    expectedRevision: 1,
  };
  await admin(path, { body, status: 400 });
  await f.pool.execute("UPDATE sales_items SET unit=NULL WHERE public_id=?", [id]);
  await admin(path, { body: { ...body, code: "NEW" }, status: 400 });
  await admin(path, { body });
  const [row] = (await admin(path)).items;
  assert.equal(row.code, "SP-" + id.slice(0, 8).toUpperCase());
  assert.equal(row.unit, null);
});
test("price from item modal is permissioned, atomic and replayable", async (t) => {
  const f = await createErpFixture(t);
  await f.pool.query(
    "INSERT INTO role_permissions(role_id,permission_id) VALUES('system-user','sales_items.view'),('system-user','sales_items.update')",
  );
  const { admin, user } = await f.http();
  const { id } = await admin(path, { body: { ...create, key: randomUUID() } });
  const body = {
    ...fields,
    id,
    action: "update",
    name: "New",
    key: randomUUID(),
    expectedRevision: 1,
    priceChange: { defaultRevision: 1, price: "1234" },
  };
  await user(path, { body, status: 403 });
  await admin(path, {
    body: { ...body, priceChange: { price: "1", defaultRevision: 2 } },
    status: 409,
  });
  const result = await admin(path, { body });
  assert.equal(result.revision, 3);
  assert.deepEqual(await admin(path, { body }), result);
  const { history } = await admin("/api/erp/prices/history?itemId=" + id);
  assert.equal(history.length, 1);
  assert.match(JSON.stringify(history), /1234/);
});

test("parallel creates reserve distinct SKU and one trimmed barcode", async (t) => {
  const f = await createErpFixture(t);
  const { admin } = await f.http();
  const post = (barcode) =>
    admin(path, { body: { ...create, barcode, key: randomUUID() }, status: null });
  const pair = await Promise.all([post(" 0009 "), post("0009")]);
  assert.deepEqual(pair.map((x) => x.status).sort(), [200, 409]);
  assert.equal((await post("   ")).status, 400);
  assert.equal((await post(null)).status, 400);
  assert.equal(await f.scalar("SELECT COUNT(DISTINCT code) FROM sales_items"), "1");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_items WHERE barcode IS NULL"), "0");
});
