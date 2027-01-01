import test from "node:test";
import assert from "node:assert/strict";
import { installBusinessSettings } from "../dist/erp/settings-schema.js";
import { createErpFixture } from "./helpers/erp.mjs";
test("VAT settings: admin, validation, conflict and customer selector", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  await installBusinessSettings(f.pool);
  const { admin, user } = await f.http(),
    url = "/api/erp/settings";
  assert.equal((await admin(url)).rate, 10);
  const body = { revision: 0, rate: 12 };
  await user(url, { body, status: 403 });
  for (const rate of [-1, 101, 1.2]) await admin(url, { body: { ...body, rate }, status: 400 });
  assert.equal((await admin(url, { body })).rate, 12);
  await admin(url, { body, status: 409 });
  await installBusinessSettings(f.pool);
  assert.equal((await admin(url)).revision, 1);
  assert.equal((await admin("/api/erp/sales-orders/customers?q=ERP")).rows[0].vatRate, 12);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_business_settings"), "1");
});
test("VAT configured for new customer, old profile remains unchanged", async (t) => {
  const f = await createErpFixture(t);
  await installBusinessSettings(f.pool);
  const { admin } = await f.http(),
    base = "/api/erp/customers";
  async function create(name) {
    const intent = { action: "create", changes: { name, vat: true, kind: "bookstore" } };
    const { token } = await admin(base + "/preview", { body: intent });
    const result = await admin(base, {
      body: { intent, token, key: crypto.randomUUID() },
      status: 201,
    });
    return base + "/" + result.id;
  }
  const old = await create("Nhà sách A");
  await admin("/api/erp/settings", { body: { revision: 0, rate: 12 } });
  const fresh = await create("Cửa hàng B");
  assert.equal((await admin(old)).vatRate, 10);
  assert.equal((await admin(fresh)).vatRate, 12);
});

test("VAT setup rejects incompatible existing data without replacing it", async (t) => {
  const f = await createErpFixture(t);
  await f.pool.query("CREATE TABLE erp_business_settings (revision INT PRIMARY KEY)");
  await f.pool.query("INSERT INTO erp_business_settings VALUES(7)");
  await assert.rejects(installBusinessSettings(f.pool), /Incompatible VAT/);
  assert.equal(await f.scalar("SELECT revision FROM erp_business_settings"), "7");
});
