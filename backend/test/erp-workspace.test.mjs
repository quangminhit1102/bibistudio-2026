import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createErpFixture } from "./helpers/erp.mjs";
import { withErpRead } from "../dist/erp/read/context.js";
import { workspace, changePrice, priceHistory } from "../dist/erp/workspace.js";

test("native customers participate in pricing but stopped customers cannot receive new prices", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const read = (page) => withErpRead(f, f.actor, f.config.jwtSecret, (c) => workspace(c, page, {}));
  const matrix = await read("prices");
  assert.equal(matrix.customers[0]?.id, f.ids.customer);
  assert.equal((await read("customers")).customers[0]?.id, f.ids.customer);
  const save = (generation) =>
    changePrice(f, f.actor, {
      itemId: matrix.items[0].id,
      customerId: f.ids.customer,
      price: "20",
      generation,
      defaultRevision: 1,
      reason: "native price",
      key: randomUUID(),
    });
  await save(0);
  await f.pool.query("UPDATE customers SET active=0");
  await assert.rejects(save(1), { status: 409 });
  const history = () =>
    withErpRead(f, f.actor, f.config.jwtSecret, (c) =>
      priceHistory(c, { itemId: matrix.items[0].id, customerId: f.ids.customer }),
    );
  const stopped = await read("prices");
  assert.equal(stopped.customers.length, 0);
  assert.equal((await history()).history[0].code, matrix.customers[0].code);
  await f.pool.query("UPDATE customers SET active=1, deleted_at=NOW(3)");
  await assert.rejects(save(1), { status: 409 });
  assert.equal((await read("customers")).customers.length, 0);
  assert.equal((await history()).history.length, 0);
});

test("workspace preserves independent SKUs, prices, audit and stale generations", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  await f.pool.query("UPDATE customers SET code_provenance='excel_import'");
  const legacy = randomUUID();
  await f.pool.execute(
    "INSERT INTO customers(id,code,name,kind,vat_enabled,created_at,updated_at) VALUES(?,'LEGACY','Website','individual',1,NOW(3),NOW(3))",
    [legacy],
  );
  await f.pool.query("UPDATE sales_items SET barcode='BT28'");
  await f.pool.execute(
    "INSERT INTO sales_items(public_id,name,name_search,default_price) VALUES(?,'Sổ tay','so tay',1)",
    [randomUUID()],
  );
  const read = (page, actor = f.actor) =>
    withErpRead(f, actor, f.config.jwtSecret, (c) => workspace(c, page, {}));
  const { items } = await read("items");
  assert.equal(items.length, 2);
  for (const page of ["items", "prices"]) {
    const found = await withErpRead(f, f.actor, f.config.jwtSecret, (c) =>
      workspace(c, page, { q: "SO  TAY" }),
    );
    assert.ok(found.items.some((item) => item.name === "Sổ tay"));
  }
  const sku = items.find((i) => i.barcode === "BT28");
  assert.equal(sku.defaultPrice, "19.0000");
  const { customers } = await read("customers");
  assert.deepEqual(
    customers.map(({ id }) => id),
    [f.ids.customer],
  );
  assert.equal(customers[0].vat, 1);
  const login = await f.auth.login({ username: "user01", password: f.secrets.userPassword });
  const limited = await f.auth.authenticate(login.accessToken);
  await assert.rejects(read("prices", limited), { status: 403 });
  const input = {
    itemId: sku.id,
    customerId: f.ids.customer,
    price: "15000",
    generation: 0,
    defaultRevision: 1,
    reason: "test price",
    key: randomUUID(),
  };
  const save = (patch = {}) => changePrice(f, f.actor, { ...input, ...patch });
  await assert.rejects(save({ customerId: legacy }), { status: 409 });
  await assert.rejects(save({ price: "0" }), { status: 400 });
  await assert.rejects(changePrice(f, limited, input), { status: 403 });
  await assert.rejects(changePrice({ pool: f.pool, clock: f.clock }, f.actor, input), {
    status: 503,
  });
  await save();
  await save();
  assert.equal((await read("prices")).cells[0].price, "15000.0000");
  await assert.rejects(save({ key: randomUUID() }), { status: 409 });
  await save({ key: randomUUID(), price: "0", generation: 1 });
  const matrix = await read("prices");
  assert.equal(matrix.cells[0].price, null);
  const { history } = await withErpRead(f, f.actor, f.config.jwtSecret, (c) =>
    priceHistory(c, { itemId: sku.id, customerId: f.ids.customer }),
  );
  assert.equal(history.length, 2);
  assert.equal(history[0].reason, "test price");
  for (const price of ["", "0", "-1", "1.23456", "1e3", "1000000001"])
    await assert.rejects(save({ key: randomUUID(), customerId: null, price }), { status: 400 });
  await save({ key: randomUUID(), customerId: null, price: "123" });
  assert.equal((await read("prices")).items[0].defaultPrice, "123.0000");
  await assert.rejects(save({ key: randomUUID(), generation: 2 }), { status: 409 });
});

test("customer filters retain legacy parameters and escape search metacharacters", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const read = (raw) =>
    withErpRead(f, f.actor, f.config.jwtSecret, (c) => workspace(c, "customers", raw));
  await f.pool.query("UPDATE customers SET active=0,address='A%_='");
  assert.equal((await read({})).customers.length, 0);
  const page = await read({ column: "0", customer: "", status: "hidden", q: "  %_=  " });
  assert.equal(page.customers[0].state, "inactive");
  assert.equal(page.customers[0].source, "erp_native");
  assert.equal((await read({ status: "inactive", source: "erp_native" })).customers.length, 1);
  assert.equal((await read({ status: "all", source: "excel_import" })).customers.length, 0);
  assert.equal((await read({ status: "inactive", q: "A%=" })).customers.length, 0);
  for (const raw of [
    { row: -1 },
    { row: 10000001 },
    { source: "legacy_internal" },
    { q: "x".repeat(101) },
  ])
    await assert.rejects(read(raw), { status: 400 });
});

test("single-axis pricing selects beyond the first grid page and keeps prices scoped", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  for (let i = 0; i < 11; i++) {
    await f.pool.execute(
      "INSERT INTO customers(id,code,code_provenance,name,kind,vat_enabled,created_at,updated_at) VALUES(?,?,'erp_native',?,'individual',0,NOW(3),NOW(3))",
      [randomUUID(), "KH-" + i, "Customer " + i],
    );
    await f.pool.execute(
      "INSERT INTO sales_items(public_id,name,name_search,default_price,active) VALUES(?,?,?,1,1)",
      [randomUUID(), "Test " + i, "test " + i],
    );
  }
  const read = (query) =>
    withErpRead(f, f.actor, f.config.jwtSecret, (c) => workspace(c, "prices", query));
  const grid = await read({ size: "10" });
  assert.equal(grid.customers.length, 10);
  const next = await read({ row: 10, column: 10 });
  const selected = next.customers[0].id;
  const buyer = await read({ focus: "customer", selected });
  assert.equal(buyer.choices.length, 12);
  assert.deepEqual(
    buyer.customers.map((c) => c.id),
    [selected],
  );
  assert.equal(buyer.items.length, 12);
  const item = await read({ focus: "item", selected: next.items[0].id });
  assert.equal(item.customers.length, 12);
  assert.equal(item.choices.length, 12);
  assert.deepEqual(
    item.items.map((i) => i.id),
    [next.items[0].id],
  );
});
