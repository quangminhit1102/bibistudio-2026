import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createErpFixture } from "./helpers/erp.mjs";
test("VAT settings: admin, validation, conflict and customer selector", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  await f.pool.query(
    readFileSync(new URL("../erp-extensions/001_business_settings.sql", import.meta.url), "utf8"),
  );
  const { admin, user } = await f.http(),
    url = "/api/erp/settings";
  assert.equal((await admin(url)).rate, 10);
  const body = { revision: 0, rate: 12 };
  await user(url, { body, status: 403 });
  for (const rate of [-1, 101, 1.2]) await admin(url, { body: { ...body, rate }, status: 400 });
  assert.equal((await admin(url, { body })).rate, 12);
  await admin(url, { body, status: 409 });
  assert.equal((await admin(url)).revision, 1);
  assert.equal((await admin("/api/erp/sales-orders/customers?q=ERP")).rows[0].vatRate, 12);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_business_settings"), "1");
});
test("VAT configured for new customer, old profile remains unchanged", async (t) => {
  const f = await createErpFixture(t);
  await f.pool.query(
    readFileSync(new URL("../erp-extensions/001_business_settings.sql", import.meta.url), "utf8"),
  );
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
