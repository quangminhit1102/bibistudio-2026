import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createErpFixture } from "./helpers/erp.mjs";
import { readWorkbook } from "../dist/erp/import/workbook.js";
import { makeWorkbook } from "./fixtures/erp-workbooks.mjs";

const path = "/api/erp/reports",
  query = "?from=2026-01-01&to=2026-12-31",
  rec = "/api/erp/reconciliation";
const contentType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
test("reports-only: current revisions, exact amounts, no repeated C, safe workbook and reauthorization", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const { admin, user, anonymous } = await f.http();
  await anonymous(path + query, { status: 401 });
  await user(path + query, { status: 403 });
  await f.pool.query("INSERT INTO role_permissions VALUES('system-user','reports.view')");
  assert.equal((await user("/api/erp/availability")).ready, true);
  await user(rec, { status: 403 });
  await user(path + query + "&from=bad", { status: 400 });
  await user(path + "?from=2026-02-29&to=2026-03-01", { status: 400 });
  const customerId = f.ids.customer,
    itemId = await f.scalar("SELECT public_id FROM sales_items");
  await f.pool.query("UPDATE customers SET name='=2+2'");
  await f.pool.query("UPDATE erp_report_keys SET raw_identity='00123'");
  const sale = "/api/erp/sales-orders";
  const [quote] = (await admin(sale + "/quotes", { body: { customerId, itemIds: [itemId] } })).rows;
  const line = { itemId, qty: "0.5", quote: quote.token };
  const form = {
    customerId,
    customerRevision: 1,
    day: "2026-01-01",
    address: "A",
    notes: "",
    vat: true,
    lines: [line, line],
  };
  const write = (action, fields) =>
    admin(sale, { body: { action, ...fields, key: randomUUID(), reason: "Test" } });
  const pin = await write("create", { form });
  assert.equal((await user(path + query)).orders.length, 0);
  const confirmed = await write("confirm", pin);
  const data = await user(path + query);
  assert.equal(data.voidCount, 0);
  assert.deepEqual(data.overview, { year: 2026, revenue: "19", activeProducts: 1 });
  assert.equal(data.customers[0].code, data.customerOptions[0].code);
  const otherPeriod = await user(path + "?from=2025-01-01&to=2025-12-31");
  assert.equal(otherPeriod.c, "0");
  assert.deepEqual(otherPeriod.overview, data.overview);
  const otherBuyer = await user(path + "?from=2026-02-01&to=2026-02-28&customerId=" + randomUUID());
  assert.equal(otherBuyer.overview.revenue, "0");
  assert.equal((await user(path + query + "&customerId=" + data.customerOptions[0].id)).c, "19");
  assert.equal((await user(path + query + "&customerId=" + randomUUID())).orders.length, 0);
  await user(path + query + "&customerId=bad", { status: 400 });
  assert.equal(data.c, "19");
  const annual = await user(path + "/years?first=2025&last=2026");
  assert.deepEqual(annual.years, [2025, 2026]);
  assert.deepEqual(annual.customers.find((c) => c.id === customerId).amounts, ["0", "19"]);
  await user(path + "/years?first=2000&last=2026", { status: 400 });
  assert.equal(data.d, "19");
  assert.equal(data.qty, "1");
  assert.equal(data.customers[0].months.length, 12);
  assert.equal(data.customers[0].months[0], "19");
  assert.equal(data.products[0].key, "00123");
  const download = path + "/export" + query + "&revision=" + data.revision;
  await user(download, { status: 403 });
  await f.pool.query("INSERT INTO role_permissions VALUES('system-user','reports.export')");
  const x = await user(path + "/export" + query + "&revision=" + data.revision, { binary: true });
  const w = await readWorkbook([x], { extension: ".xlsx", contentType });
  assert.ok(w.cells.some((c) => c.value === "00123"));
  assert.ok(w.cells.some((c) => c.value === "=2+2"));
  assert.ok(w.cells.every((c) => !c.formula));
  await f.pool.query("DELETE FROM role_permissions WHERE permission_id='reports.export'");
  await user(download, { status: 403 });
  assert.equal((await user(path + query)).c, "19");
  await f.pool.query("INSERT INTO role_permissions VALUES('system-user','reports.export')");
  const hidden = await write("hide", confirmed);
  await write("void", await write("unhide", hidden));
  const voided = await user(path + query);
  assert.equal(voided.customerOptions[0].id, customerId);
  assert.equal((await user(path + query + "&customerId=" + customerId)).voidCount, 1);
  assert.equal((await user(path + query)).products.length, 0);
  await user(path + "/export" + query + "&revision=" + data.revision, { status: 409 });
  await f.pool.query("DELETE FROM role_permissions WHERE permission_id='reports.view'");
  await user(path + "/export" + query + "&revision=" + data.revision, { status: 403 });
  for (const options of [{ erp: false }, { marker: null }]) {
    const closed = (await f.http(options)).admin;
    await closed(path + query, { status: 503 });
    await closed(rec, { status: 503 });
  }
});
test("preview: synthetic history beyond template limits, hidden, two years, no import or approval", async (t) => {
  const f = await createErpFixture(t);
  const { admin, user } = await f.http();
  const upload = (client, rawBody, status = 200, year = 2026) =>
    client(rec + "/preview?year=" + year, { rawBody, method: "POST", contentType, status });
  await upload(user, makeWorkbook(), 403);
  await upload(admin, Buffer.from("bad"), 400);
  const { xlsx } = await import("../dist/erp/reports/excel.js");
  const book = (bad = false) =>
    xlsx({
      "Khách Hàng": [["KH"]],
      SP: [["SP"], ["1", "A", "001", "cái", bad ? "" : "1"]],
      "Nhập Kho": [["NK"]],
      "Tồn Kho": [["TK"], [], [], ["", "001", "A", "", "2", "1", "1"]],
      "Lịch Sử Đơn Hàng": [
        ["LS"],
        ...Array.from({ length: 32 }, (_, i) => [
          "2026-01-01T00:00:00",
          "KH" + i,
          "15",
          Array.from({ length: 15 }, (_, j) => "00" + (i * 15 + j) + ",1,1|").join(""),
          "True",
        ]),
        ["2026-01-03T00:00:00", "Ẩn", "100", "Hidden,1,100|", "False"],
        ["2025-01-01T00:00:00", "Cũ", "7", "007,2,3|", "1"],
      ],
    });
  const data = await upload(admin, book());
  assert.equal(data.excel.c, "480");
  assert.equal(data.excel.products.length, 480);
  assert.equal(data.excel.customers.length, 32);
  assert.equal(data.excel.qty, "480");
  assert.equal(data.excel.orders.length, 32);
  assert.equal(data.stock[0].ending, "1");
  assert.equal((await upload(admin, book(), 200, 2025)).excel.difference, "1");
  assert.equal((await upload(admin, book(), 200, 2024)).excel.c, "0");
  assert.equal((await upload(admin, book(true))).issues[0].cell, "E2");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM import_batches"), "0");
});
test("private reconciliation: P1 exception evidence, no staged revenue, deny another owner and tampered receipt", async (t) => {
  const { source } = await import("./helpers/erp-import-source.mjs");
  const { stageWorkbook } = await import("../dist/erp/import/staging.js");
  const { reconcileBatch } = await import("../dist/erp/import/reconcile.js");
  const f = await createErpFixture(t),
    input = source({ dual: true });
  const { batchId } = await stageWorkbook(f, f.actor, input);
  const receipt = await reconcileBatch(f, f.actor, { batchId, manifest: input.manifest });
  assert.ok(receipt.ok);
  const { admin, user } = await f.http();
  assert.equal((await admin(path + query)).orders.length, 0);
  const [batch] = (await admin(rec)).rows;
  assert.equal(batch.hash, receipt.receiptHash);
  const body = { batchId, hash: batch.hash };
  const result = await admin(rec + "/verify", { body });
  assert.equal(result.exceptions.length, 3);
  assert.equal(result.result.reportOnlyQty, "500");
  assert.equal(result.result.discrepancy, "1");
  await f.pool.query("INSERT INTO role_permissions VALUES('system-user','imports.reconcile')");
  assert.deepEqual((await user(rec)).rows, []);
  await user(rec + "/verify", { body, status: 403 });
  await f.pool.query("UPDATE reconciliation_exceptions SET reason='changed'");
  await admin(rec + "/verify", { body, status: 409 });
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_publications"), "0");
});

test("synthetic baseline shape: 23 × 12, 70 distinct keys, 67 endings and separate C/D", async () => {
  const { xlsx } = await import("../dist/erp/reports/excel.js");
  const { preview } = await import("../dist/erp/reports/preview.js");
  const { summarize } = await import("../dist/erp/reports/current.js");
  const stock = Array.from({ length: 67 }, (_, i) => ["", "00" + i, "SP" + i, "", "1", "1", "0"]);
  const lines = Array.from({ length: 1640 }, (_, i) => "K" + (i % 68) + ",1,1|");
  lines[0] = "K0,70580,1|";
  lines[1] = "K1,1,903450784|";
  lines[2] = "Only1,300,2200|";
  lines[3] = "Only2,200,12000|";
  const history = Array.from({ length: 151 }, (_, i) => {
    const tokens = lines.slice(Math.floor((i * 1640) / 151), Math.floor(((i + 1) * 1640) / 151));
    const d = tokens.reduce((sum, t) => {
      const [, q, p] = t.slice(0, -1).split(",");
      return sum + Number(q) * Number(p);
    }, 0);
    return [
      "2026-" + String((i % 12) + 1).padStart(2, "0") + "-01T00:00:00",
      "KH" + (i % 23),
      String(d + (i === 0 ? -200000 : i === 1 ? 4000000 : 0)),
      tokens.join(""),
      "True",
    ];
  });
  const bytes = xlsx({
    "Khách Hàng": [["KH"]],
    SP: [["SP"], ...stock.map(([, code, name]) => ["1", name, code, "cái", "1"])],
    "Nhập Kho": [["NK"]],
    "Tồn Kho": [["TK"], [], [], ...stock],
    "Lịch Sử Đơn Hàng": [["LS"], ...history],
  });
  const source = preview(await readWorkbook([bytes], { extension: ".xlsx", contentType }), "2026");
  assert.deepEqual(source.issues, []);
  const r = summarize(source.orders);
  assert.equal(r.customers.length, 23);
  assert.ok(r.customers.every((c) => c.months.length === 12));
  assert.equal(r.products.length, 70);
  assert.equal(source.stock.filter((x) => x.ending === "0").length, 67);
  assert.equal(r.qty, "72717");
  assert.equal(r.d, "906583000");
  assert.equal(r.c, "910383000");
  assert.equal(r.difference, "3800000");
});

test("preview matches trimmed customer names but keeps independent customer IDs in reports", async () => {
  const { summarize } = await import("../dist/erp/reports/current.js");
  const order = { day: "2026-01-01", customer: "A ", c: "10", lines: [] };
  const both = [order, { ...order, customer: "A" }];
  assert.equal(summarize(both, ["1", "2"]).customers.length, 2);
  assert.deepEqual(
    summarize(both).customers.map((x) => [x.key, x.amount]),
    [["A", "20"]],
  );
});

test("preview reconciles every ERP and Excel SKU including untouched, missing and ambiguous balances", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const { admin, user } = await f.http();
  const { xlsx } = await import("../dist/erp/reports/excel.js");
  const book = (names) =>
    xlsx({
      "Khách Hàng": [["KH"]],
      SP: [["SP"], ["1", "P", "001", "cái", "1"]],
      "Nhập Kho": [["NK"]],
      ...(names && {
        "Tồn Kho": [["TK"], [], [], ...names.map((n) => ["", "", n, "", "0", "0", "0"])],
      }),
      "Lịch Sử Đơn Hàng": [["LS"], ["2026-01-01T00:00:00", "A", "19", "fixture-sku,1,19|", "True"]],
    });
  const upload = (names, client = admin, status = 200) =>
    client(rec + "/preview?year=2026", {
      method: "POST",
      rawBody: book(names),
      contentType,
      status,
    });
  await f.pool.query("UPDATE sales_items SET name='Q'");
  await f.pool.query("UPDATE erp_stock_balances SET on_hand=18");
  await f.pool.query("UPDATE customers SET name='A '");
  const customerId = f.ids.customer,
    itemId = await f.scalar("SELECT public_id FROM sales_items");
  const sale = "/api/erp/sales-orders";
  const [quote] = (await admin(sale + "/quotes", { body: { customerId, itemIds: [itemId] } })).rows;
  const form = {
    customerId,
    customerRevision: 1,
    day: "2026-01-01",
    address: "A",
    notes: "",
    vat: true,
    lines: [{ itemId, qty: "1", quote: quote.token }],
  };
  const write = (action, fields) =>
    admin(sale, { body: { action, ...fields, key: randomUUID(), reason: "Test" } });
  await write("confirm", await write("create", { form }));
  for (const name of ["P", "D", "D", "R"])
    await f.pool.query(
      "INSERT INTO sales_items(public_id,name,name_search,default_price,active) VALUES(?,?,?,1,1)",
      [randomUUID(), name, name],
    );
  // A deleted duplicate must not make the current product ambiguous.
  await f.pool.execute(
    "INSERT INTO sales_items(public_id,name,name_search,default_price,active,deleted_at) VALUES(?, 'P','P',1,0,NOW(3))",
    [randomUUID()],
  );
  const data = await upload(["P", "X", "D", "R", "R"]);
  const rows = (name) => data.stock.filter((r) => r.name === name);
  assert.deepEqual(
    rows("Q").map((r) => [r.row, r.ending, r.erp, r.status]),
    [[null, null, "17", "missing_excel"]],
  );
  assert.deepEqual(
    rows("P").map((r) => [r.erp, r.difference, r.status]),
    [["0", "0", "matched"]],
  );
  assert.equal(rows("X")[0].status, "missing_erp");
  assert.equal(rows("D").length, 3);
  assert.equal(rows("R").length, 3);
  for (const [name, status] of [
    ["D", "ambiguous_erp"],
    ["R", "ambiguous_excel"],
  ])
    assert.ok(rows(name).every((r) => r.status === status && r.difference === null));
  assert.deepEqual(data.differences, []);
  assert.equal((await upload([])).stock.length, 5);
  const missing = await upload(null);
  assert.equal(missing.stockAvailable, false);
  assert.deepEqual(missing.stock, []);
  assert.deepEqual(missing.issues, []);
  await f.pool.query(
    "INSERT INTO role_permissions VALUES('system-user','imports.preview'),('system-user','imports.reconcile'),('system-user','reports.view')",
  );
  assert.deepEqual((await upload(["P"], user)).stock, []);
  await f.pool.query("DELETE FROM erp_stock_balances WHERE sales_item_id=1");
  await upload(["Q"], admin, 409);
});

test("only native generated identities get collision-free local labels across Admin and all Excel sheets", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const { admin } = await f.http();
  const itemId = await f.scalar("SELECT public_id FROM sales_items"),
    customerId = f.ids.customer;
  await f.pool.query("DELETE FROM erp_report_keys");
  const sale = "/api/erp/sales-orders";
  const [quote] = (await admin(sale + "/quotes", { body: { customerId, itemIds: [itemId] } })).rows;
  const line = { itemId, qty: "1", quote: quote.token };
  const form = {
    customerId,
    customerRevision: 1,
    day: "2026-01-01",
    address: "A",
    notes: "",
    vat: true,
    lines: [line, line],
  };
  const write = (action, fields) =>
    admin(sale, { body: { action, ...fields, key: randomUUID(), reason: "Test" } });
  await write("confirm", await write("create", { form }));
  const generated = "native:" + itemId;
  assert.equal(await f.scalar("SELECT raw_identity FROM erp_report_keys"), generated);
  async function check(expected) {
    const report = await admin(path + query);
    assert.equal(report.products[0].key, expected);
    assert.deepEqual(
      report.orders[0].lines.map((l) => l.key),
      [expected, expected],
    );
    const bytes = await admin(path + "/export" + query + "&revision=" + report.revision, {
      binary: true,
    });
    const workbook = await readWorkbook([bytes], { extension: ".xlsx", contentType });
    for (const sheet of ["Sản phẩm D", "Số lượng", "Dòng"])
      assert.ok(
        workbook.cells.some((c) => c.sheet === sheet && c.value === expected),
        sheet,
      );
    assert.ok(!workbook.cells.some((c) => c.value === generated));
  }
  await check("Mã ERP 1");
  const original = "native:" + randomUUID();
  await f.pool.query("UPDATE erp_report_keys SET raw_identity=?", [original]);
  await check(original);
});
