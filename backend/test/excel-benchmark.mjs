import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { xlsx } from "../dist/erp/reports/excel.js";
import { templates } from "../dist/erp/sheet-import/sheet.js";
import { createErpFixture } from "./helpers/erp.mjs";
const legacy = process.env.BASELINE === "1";
test("excel HTTP benchmark", async (t) => {
  const f = await createErpFixture(t),
    { admin } = await f.http();
  const array = (n, fn) => Array.from({ length: n }, (_, i) => fn(i));
  async function send(path, body) {
    const r = await admin("/api/erp/" + path, { body, status: null });
    if (r.status !== 200 || r.data.errors?.length)
      throw Error(JSON.stringify([path, r.status, r.data.errors?.slice(0, 1), r.data.error]));
    return r.data;
  }
  async function load(kind, batches) {
    const { sheet, headers } = templates[kind];
    let preview = 0,
      commit = 0;
    for (const batch of batches) {
      const file = xlsx({ [sheet]: [headers, ...batch] }).toString("base64");
      const start = performance.now(),
        path = "sheet-import/" + kind + "/";
      const { token } = await send(path + "preview", { file });
      const mid = performance.now();
      await send(path + "commit", { file, token });
      preview += mid - start;
      commit += performance.now() - mid;
    }
    console.log(kind, batches.length, Math.round(preview), Math.round(commit));
  }
  await load("customers", [array(28, (i) => ["K" + i, "Buyer " + i, "Cá nhân", "Có"])]);
  await load("items", [array(69, (i) => ["S" + i, "Book " + i, "Cuốn", "12500", "00000" + i])]);
  const orders = array(151, (i) =>
    array(i < 128 ? 11 : 10, (j) => [
      "G" + i,
      "2026-05-15",
      "K" + (i % 28),
      "Có",
      "S" + j,
      "1",
      "12500",
      "Test",
    ]),
  );
  const groups = [];
  for (const order of orders) {
    if (!groups.length || (legacy && groups.at(-1).length + order.length > 200)) groups.push([]);
    groups.at(-1).push(...order);
  }
  await load("sales", groups);
  assert.equal(+(await f.scalar("SELECT COUNT(*) FROM sales_line_versions")), 1638);
  const items = await f.rows("SELECT public_id id,code FROM sales_items ORDER BY id");
  const buyers = await f.rows("SELECT id,code FROM customers ORDER BY id");
  const rows = array(734, (i) => ({
    sku: items[i % 69].code,
    customer: buyers[Math.floor(i / 69)].code,
  }));
  const start = performance.now();
  const changes = [];
  for (let i = 0; i < rows.length; i += legacy ? 1 : 250) {
    const batch = rows.slice(i, i + (legacy ? 1 : 250));
    const data = legacy
      ? await send(
          "prices?q=" + batch[0].sku + "&customer=" + batch[0].customer + "&row=0&column=0&size=50",
        )
      : await send("prices/lookup", { rows: batch });
    for (const r of batch) {
      const item = data.items.find((x) => x.code === r.sku),
        customer = data.customers.find((x) => x.code === r.customer);
      changes.push({
        itemId: item.id,
        customerId: customer.id,
        price: "12000",
        defaultRevision: Number(item.defaultRevision),
        generation: 0,
      });
    }
  }
  const mid = performance.now();
  console.log("lookup", Math.round(mid - start));
  const size = legacy ? 50 : 1000;
  for (let i = 0; i < changes.length; i += size)
    await send("prices", {
      key: randomUUID(),
      changes: changes.slice(i, i + size),
      reason: "Excel",
    });
  console.log("write", Math.round(performance.now() - mid));
  assert.equal(+(await f.scalar("SELECT COUNT(*) FROM customer_prices")), 734);

  if (legacy) return;
  const source = await send("prices/lookup", { rows: [{ sku: "S0", customer: "K0" }] });
  assert.equal(
    source.items[0].id,
    await f.scalar("SELECT public_id FROM sales_items WHERE name=\x27Book 0\x27"),
  );
  assert.equal(source.customers[0].source, "K0");
  const all = array(1000, (i) => ({
    itemId: items[i % 69].id,
    customerId: buyers[Math.floor(i / 69)].id,
    price: "13000",
    defaultRevision: 1,
    generation: i < 734 ? 1 : 0,
  }));
  const body = { key: randomUUID(), reason: "Excel", changes: all };
  await admin("/api/erp/prices", {
    body: { ...body, changes: [...all.slice(0, -1), { ...all.at(-1), generation: 9 }] },
    status: 409,
  });
  assert.equal(+(await f.scalar("SELECT COUNT(*) FROM customer_price_versions")), 734);
  await send("prices", body);
  await send("prices", body);
  assert.equal(+(await f.scalar("SELECT COUNT(*) FROM customer_price_versions")), 1734);
  const check = await send("prices/lookup", { rows: rows.slice(0, 250) });
  assert.equal(check.cells.length, 250);
  assert.ok(check.cells.every((c) => c.generation === "2" && Number(c.price) === 13000));
});
