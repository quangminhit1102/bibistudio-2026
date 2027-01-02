import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { unzipSync, zipSync, strToU8, strFromU8 } from "fflate";
import { xlsx } from "../dist/erp/reports/excel.js";
import { parseSheet, templates, examples } from "../dist/erp/sheet-import/sheet.js";
import { createErpFixture } from "./helpers/erp.mjs";

const file = (kind, ...rows) => {
  const { sheet, headers } = templates[kind];
  return xlsx({ [sheet]: [headers, ...rows] });
};
const sku = ["S1", "Sổ", "Cuốn", "12.3456", "0012", "Sổ tay"];
const customer = ["K1", "Lan", "Cá nhân", "Có", "0123456789"];
const sale = ["P1", "2026-12-20", "K1", "Có", "S1", "1.5", "12.3456", "Giao sáng"];

test("strict separate templates, text barcodes, original coordinates and exact decimals", async () => {
  const bytes = file("items", sku, [], ["S1", "B", "C", 0, 12, "Thiệp"]);
  const { rows, errors } = await parseSheet("items", bytes);
  assert.deepEqual(rows[0].values, sku);
  assert.deepEqual(
    errors.map((e) => e.column).sort(),
    ["Mã SKU", "Giá mặc định", "Mã vạch"].sort(),
  );
  assert.ok(errors.every((e) => e.row === 4 && e.sheet === "Sản phẩm" && e.message));
  await assert.rejects(parseSheet("customers", bytes));
  await assert.rejects(parseSheet("items", file("items")));
  await assert.rejects(parseSheet("items", Buffer.alloc(1024 * 1024 + 1)), { status: 413 });
  assert.deepEqual((await parseSheet("customers", file("customers", customer))).errors, []);
  assert.deepEqual((await parseSheet("sales", file("sales", sale, sale))).errors, []);
  const bad = await parseSheet(
    "sales",
    file("sales", sale, ["P1", "2026-02-30", "K2", "No", "S1", "0", "1.00001"]),
  );
  assert.ok(bad.errors.length >= 5);
});
test("reject macros and never import cached formula values", async () => {
  const parts = unzipSync(file("items", ["S", "A", "B", 10]));
  await assert.rejects(
    parseSheet("items", zipSync({ ...parts, "xl/vbaProject.bin": strToU8("test") })),
  );
  const path = "xl/worksheets/sheet1.xml";
  parts[path] = strToU8(strFromU8(parts[path]).replace("<v>10", "<f>5+5</f><v>10"));
  const { errors } = await parseSheet("items", zipSync(parts));
  assert.equal(errors[0].column, "Giá mặc định");
  parts[path] = strToU8(strFromU8(parts[path]).replace("<v>10</v>", ""));
  const uncached = await parseSheet("items", zipSync(parts));
  assert.equal(uncached.errors[0].value, "=5+5");
  assert.equal(uncached.errors[0].row, 2);
});
test("bound rows and expanded archive, reject decoded control characters", async () => {
  await assert.rejects(parseSheet("items", file("items", ...Array(501).fill(sku))), {
    status: 413,
  });
  const parts = unzipSync(file("items", sku));
  await assert.rejects(
    parseSheet("items", zipSync({ ...parts, junk: new Uint8Array(4 * 1024 * 1024) })),
    { status: 413 },
  );
  const { errors } = await parseSheet("items", file("items", ["S\0", "B", "C", 1]));
  assert.equal(errors[0].column, "Mã SKU");
});
const path = (kind, action) => "/api/erp/sheet-import/" + kind + "/" + action;
const upload = (kind, ...rows) => ({ file: file(kind, ...rows).toString("base64") });
async function setup(t) {
  const f = await createErpFixture(t);
  const { admin, user, anonymous } = await f.http();
  const preview = (kind, ...rows) => admin(path(kind, "preview"), { body: upload(kind, ...rows) });
  async function batch(kind, ...rows) {
    const body = upload(kind, ...rows);
    const { token, hash, errors } = await admin(path(kind, "preview"), { body });
    assert.deepEqual(errors, []);
    assert.ok(token);
    return {
      hash,
      commit: (status = 200) => admin(path(kind, "commit"), { body: { ...body, token }, status }),
    };
  }
  return { f, admin, user, anonymous, preview, batch };
}
test("all import endpoints require ERP rights, valid file and matching preview", async (t) => {
  const { f, admin, user, anonymous, preview, batch } = await setup(t);
  for (const kind of Object.keys(templates)) {
    await anonymous(path(kind, "template"), { status: 401 });
    const sample = await admin(path(kind, "template"), { binary: true });
    assert.ok(unzipSync(sample)["xl/workbook.xml"]);
    await user(path(kind, "template"), { status: 403 });
    for (const action of ["commit", "preview", "reconcile"])
      await user(path(kind, action), { body: {}, status: 403 });
  }
  const invalid = await preview("customers", customer, ["K2", "An", "Cá nhân", "Có", "abc"]);
  assert.equal(invalid.errors[0].column, "Điện thoại");
  assert.ok(!invalid.token);
  await admin(path("customers", "commit"), {
    body: { ...upload("customers", customer), token: "0".repeat(64) },
    status: 409,
  });
  const stale = await batch("customers", customer);
  await f.pool.query("UPDATE erp_aggregate_control SET data_revision=data_revision+1");
  await stale.commit(409);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM customers"), "0");
});
test("native masters and grouped draft only, replay, reconciliation and cross-file duplicates", async (t) => {
  const { f, admin, batch, preview } = await setup(t);
  assert.equal((await preview("sales", sale)).errors.length, 2);
  for (const [kind, row] of [
    ["customers", customer],
    ["items", sku],
  ]) {
    const job = await batch(kind, row);
    assert.deepEqual(await job.commit(), { count: 1, replayed: false });
    assert.deepEqual(await job.commit(), { count: 1, replayed: true });
    assert.ok((await preview(kind, row)).errors.length);
  }
  assert.equal(await f.scalar("SELECT barcode FROM sales_items"), "0012");
  assert.equal((await admin("/api/erp/items")).items[0].itemType, "Sổ tay");
  assert.equal(
    await f.scalar("SELECT phone FROM customers WHERE code_provenance='erp_native'"),
    "0123456789",
  );
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_master_versions"), "2");
  const job = await batch("sales", sale, sale);
  assert.deepEqual(await job.commit(), { count: 1, replayed: false });
  assert.deepEqual(await job.commit(), { count: 1, replayed: true });
  assert.deepEqual(await admin(path("sales", "reconcile"), { body: { hash: job.hash } }), {
    saved: { count: 1 },
  });
  assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_orders"), "1");
  assert.equal((await admin("/api/erp/sales-orders?q=P1")).rows.length, 1);
  assert.equal((await admin("/api/erp/sales-orders?q=P2")).rows.length, 0);
  assert.equal(
    await f.scalar("SELECT COUNT(*) FROM sales_line_versions WHERE price_source=0"),
    "2",
  );
  assert.equal(await f.scalar("SELECT status FROM sales_order_versions"), "0");
  assert.equal(
    Number(await f.scalar("SELECT customer_subtotal FROM sales_order_versions")),
    37.0368,
  );
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_customer_month"), "0");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_stock_balances WHERE on_hand<>0"), "0");
  assert.equal((await preview("sales", sale)).errors[0].column, "Mã nhóm phiếu");
  await f.pool.query("UPDATE sales_items SET active=0");
  assert.equal((await preview("sales", ["P2", ...sale.slice(1)])).errors[0].column, "Mã SKU");
});
test("DB exception after the first create rolls back versions, operations and masters", async (t) => {
  const { f, batch } = await setup(t);
  const job = await batch("customers", customer, ["K2", "An", ...customer.slice(2)]);
  await f.pool.query(
    "CREATE TRIGGER reject_second BEFORE INSERT ON customers FOR EACH ROW BEGIN IF NEW.name='An' THEN SIGNAL SQLSTATE '45000'; END IF; END",
  );
  await job.commit(503);
  for (const table of ["customers", "erp_operations", "erp_master_versions"])
    assert.equal(await f.scalar("SELECT COUNT(*) FROM " + table), "0");
  await f.pool.query("DROP TRIGGER reject_second");
  assert.equal((await job.commit()).count, 2);
});
test("sales import rechecks overrides on commit and replay; no Website lookups", async (t) => {
  const { f, user, batch, preview } = await setup(t);
  await (await batch("customers", customer)).commit();
  await (await batch("items", sku)).commit();
  await f.pool.query("UPDATE customers SET code_provenance='legacy_internal'");
  assert.equal((await preview("sales", sale)).errors[0].column, "Mã khách");
  await f.pool.query("UPDATE customers SET code_provenance='erp_native'");
  const grant = async (...codes) => {
    for (const p of codes)
      await f.pool.execute("INSERT INTO role_permissions VALUES('system-user',?)", [p]);
  };
  await grant("sales.view", "sales.create");
  const data = upload("sales", ["P2", sale[1], "K1", "Không", "S1", "1", "30"]);
  const check = (status = 200) => user(path("sales", "preview"), { body: data, status });
  await check(403);
  await grant("sales.import");
  assert.equal((await check()).errors[0].column, "VAT");
  await grant("sales.vat_toggle");
  assert.equal((await check()).errors[0].column, "Đơn giá");
  await grant("sales.price_override");
  const { token, hash } = await check();
  const attempt = (status) => user(path("sales", "commit"), { body: { ...data, token }, status });
  const revoke = () =>
    f.pool.query(
      "DELETE FROM role_permissions WHERE role_id='system-user' AND permission_id='sales.price_override'",
    );
  await revoke();
  await attempt(422);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_orders"), "0");
  await grant("sales.price_override");
  await attempt(200);
  assert.equal(await f.scalar("SELECT price_source FROM sales_line_versions"), "3");
  await revoke();
  await attempt(403);
  await user(path("sales", "reconcile"), { body: { hash }, status: 403 });
});

test("sheet rejects blocked SKU even at the default price and preserves X", async (t) => {
  const { f, admin, batch } = await setup(t);
  await (await batch("customers", customer)).commit();
  await (await batch("items", sku)).commit();
  const customerId = await f.scalar("SELECT id FROM customers WHERE name='Lan'");
  const itemId = await f.scalar("SELECT public_id FROM sales_items WHERE barcode='0012'");
  await admin("/api/erp/prices", {
    body: {
      key: randomUUID(),
      reason: "Nhập tay",
      itemId,
      customerId,
      price: "X",
      defaultRevision: 1,
      generation: 0,
    },
  });
  const rejected = await admin(path("sales", "preview"), {
    body: upload("sales", sale),
    status: 409,
  });
  assert.equal(rejected.error.code, "ITEM_NOT_FOR_SALE");
  for (const table of [
    "sales_orders",
    "sales_order_versions",
    "sales_line_versions",
    "erp_customer_month",
  ])
    assert.equal(await f.scalar("SELECT COUNT(*) FROM " + table), "0");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_stock_balances WHERE on_hand<>0"), "0");
  const { rows } = await admin("/api/erp/sales-orders/quotes", {
    body: { customerId, itemIds: [itemId] },
  });
  assert.equal(rows[0].source, "manual");
});
test("authenticated sheet bodies larger than the global JSON limit reach validation and commit", async (t) => {
  const { admin } = await setup(t);
  const body = upload(
    "items",
    ...Array.from({ length: 100 }, (_, i) => [
      "T" + i,
      Array.from({ length: 5 }, () => randomUUID()).join(""),
      "A",
      1,
      "BAR" + i,
      "Sổ tay",
    ]),
  );
  assert.ok(body.file.length > 16384);
  const { token, errors } = await admin(path("items", "preview"), { body });
  assert.deepEqual(errors, []);
  assert.equal((await admin(path("items", "commit"), { body: { ...body, token } })).count, 100);
});

test("example workbooks round trip through ERP parser", async () => {
  for (const kind of Object.keys(templates)) {
    const { rows, errors } = await parseSheet(kind, file(kind, ...examples[kind]));
    assert.deepEqual(errors, []);
    assert.deepEqual(
      rows.map((r) => r.values),
      examples[kind],
    );
  }
});
test("delete native imports, release soft-deleted codes by confirmation and reimport identical file", async (t) => {
  const { admin, f, batch, preview } = await setup(t);
  const data = [
    ["customers", customer],
    ["items", sku],
    ["sales", sale],
  ];
  const jobs = [];
  for (const [kind, row] of data) {
    const job = await batch(kind, row);
    jobs.push(job);
    await job.commit();
  }
  const remove = async (rows) => {
    const endpoint = "/api/erp/records/direct";
    const { token, details } = await admin(endpoint, { body: { rows } });
    assert.equal(details[0].block, "");
    await admin(endpoint, { body: { rows, token } });
  };
  const order = (await admin("/api/erp/sales-orders?q=P1")).rows[0];
  assert.equal(order.code, "PMH-1");
  const [[item]] = await f.pool.query(
    "SELECT public_id,code FROM sales_items WHERE barcode='0012'",
  );
  const [[client]] = await f.pool.query("SELECT id,code FROM customers WHERE name='Lan'");
  assert.equal(item.code, "SP-1");
  assert.equal(client.code, "KH-1");
  assert.deepEqual(
    (await preview("sales", ["P2", sale[1], client.code, "Có", item.code, ...sale.slice(5)]))
      .errors,
    [],
  );
  await remove([{ kind: "orders", id: order.id, revision: order.revision }]);
  await f.pool.query(
    "UPDATE sales_items SET active=0,archived_at=NOW(),deleted_at=NOW() WHERE barcode='0012'",
  );
  const { cleanup, errors } = await preview("items", sku);
  assert.equal(errors.length, 2);
  assert.equal(cleanup.length, 1);
  assert.ok(cleanup[0].deletedOnly);
  await remove(cleanup);
  const [[k]] = await f.pool.query("SELECT id,revision FROM customers WHERE name='Lan'");
  await remove([{ kind: "customers", ...k }]);
  for (const [kind, row] of data)
    assert.equal((await (await batch(kind, row)).commit()).replayed, false);
  const [clients] = await f.pool.query(
    "SELECT code,code_provenance FROM customers WHERE name='Lan' ORDER BY deleted_at IS NOT NULL",
  );
  assert.equal(clients.length, 2);
  assert.equal(clients[0].code, "KH-2");
  assert.equal(clients[1].code_provenance, "erp_history");
  assert.match(clients[1].code, /^history:/);
  assert.equal(await f.scalar("SELECT code FROM sales_items WHERE barcode='0012'"), "SP-2");
  for (const job of jobs) assert.ok((await job.commit()).replayed);
  assert.notEqual((await admin("/api/erp/sales-orders?q=P1")).rows[0].id, order.id);
  assert.equal((await admin("/api/erp/sales-orders?q=P1")).rows[0].code, "PMH-2");
});
test("hard deleting active template items releases both identifiers without a cleanup step", async (t) => {
  const { admin, f } = await setup(t);
  const file = (await admin(path("items", "template"), { binary: true })).toString("base64");
  async function load() {
    const { errors, token, cleanup } = await admin(path("items", "preview"), { body: { file } });
    assert.deepEqual(errors, []);
    assert.equal(cleanup, undefined);
    const result = await admin(path("items", "commit"), { body: { file, token } });
    assert.deepEqual(result, { count: 2, replayed: false });
    return (await admin("/api/erp/items")).items;
  }
  const old = await load();
  const rows = old.map(({ id, revision }) => ({ kind: "items", id, revision: Number(revision) }));
  const direct = "/api/erp/records/direct";
  const { token } = await admin(direct, { body: { rows } });
  await admin(direct, { body: { rows, token } });
  for (const item of old)
    assert.equal(
      await f.scalar("SELECT COUNT(*) FROM sales_items WHERE public_id=? OR code=? OR barcode=?", [
        item.id,
        item.code,
        item.barcode,
      ]),
      "0",
    );
  const next = await load();
  assert.deepEqual(
    next.map((i) => i.barcode),
    old.map((i) => i.barcode),
  );
  assert.ok(next.every((i) => old.every((o) => o.id !== i.id)));
});

test("price preview resolves ERP and original sheet codes, collects row issues and never writes", async (t) => {
  const { admin, user, anonymous, batch, f } = await setup(t);
  const url = path("prices", "preview");
  const headers = ["Mã SKU", "Mã khách", "Giá"];
  const body = (...rows) => ({ file: xlsx({ Sheet1: [headers, ...rows] }).toString("base64") });
  const inspect = (...rows) => admin(url, { body: body(...rows) });
  await anonymous(url, { body: {}, status: 401 });
  await user(url, { body: {}, status: 403 });
  await user(path("prices", "template"), { status: 403 });
  const sample = await admin(path("prices", "template"), { binary: true });
  await (await batch("customers", ...examples.customers)).commit();
  await (await batch("items", ...examples.items)).commit();
  const valid = await admin(url, { body: { file: sample.toString("base64") } });
  assert.deepEqual(valid.errors, []);
  assert.deepEqual(
    valid.drafts.map((d) => d.price),
    ["25000", "X"],
  );
  const { item, customer: buyer } = valid.drafts[1];
  assert.match(item.code, /^SP-/);
  assert.match(buyer.code, /^KH-/);
  const ok = await inspect([item.code, buyer.code, "0"], [], ["DEMO-SP02", "", "1,25"]);
  assert.deepEqual(
    ok.rows.map((r) => r.row),
    [2, 4],
  );
  assert.deepEqual(
    ok.drafts.map((d) => d.price),
    ["0", "1.25"],
  );
  const bad = await inspect(
    [item.code, buyer.code, "x"],
    [],
    ["DEMO-SP01", "DEMO-KH01", 12],
    ["missing", "absent", -1],
    ["DEMO-SP02", "", "X"],
    ["DEMO-SP02", "DEMO-KH01", ""],
  );
  assert.equal(bad.count, 5);
  assert.equal(bad.drafts, undefined);
  assert.deepEqual(
    bad.errors.map((e) => [e.sheet, e.row, e.column]),
    [
      [4, "Mã SKU"],
      [5, "Mã SKU"],
      [5, "Mã khách"],
      [5, "Giá"],
      [6, "Giá"],
      [7, "Giá"],
    ].map((r) => ["Sheet1", ...r]),
  );
  assert.match(bad.errors[0].message, /dòng 2/);
  assert.equal(Number(await f.scalar("SELECT COUNT(*) FROM customer_prices")), 0);
  // Use a real workbook large enough to exercise the global 16 KiB parser boundary.
  const large = body(...Array.from({ length: 734 }, (_, i) => ["SKU-" + i, "", String(10000 + i)]));
  assert.ok(Buffer.byteLength(JSON.stringify(large)) > 16 * 1024);
  await anonymous(url, { body: large, status: 401 });
  await user(url, { body: large, status: 403 });
  await admin(url, { body: large, origin: "https://invalid.example", status: 403 });
  const preview = await admin(url, { body: large });
  assert.equal(preview.count, 734);
  assert.equal(preview.errors.length, 734);
  assert.equal(preview.errors.at(-1).row, 735);
  await admin(path("prices", "commit"), { body: large, status: 413 });
  const over = await admin(url, { body: body(...Array(1001).fill(["S", "", "1"])), status: 413 });
  assert.equal(over.error.code, "IMPORT_FILE_LIMIT");
  await admin(url, { body: { file: "A".repeat(1400 * 1024) }, status: 413 });
  const parts = unzipSync(Buffer.from(body([item.code, "", 10]).file, "base64"));
  const key = "xl/worksheets/sheet1.xml";
  parts[key] = strToU8(strFromU8(parts[key]).replace("<v>10", "<f>5+5</f><v>10"));
  const formulas = await admin(url, {
    body: { file: Buffer.from(zipSync(parts)).toString("base64") },
  });
  assert.equal(formulas.errors[0].value, "=5+5");
  assert.equal(formulas.errors[0].row, 2);
});

test("Excel limits count data rows independently of the header", async () => {
  for (const [kind, row, max] of [
    ["customers", customer, 500],
    ["items", sku, 500],
    ["sales", sale, 2000],
  ]) {
    const rows = Array.from({ length: max }, (_, i) =>
      kind === "sales"
        ? ["P" + Math.floor(i / 10), ...row.slice(1)]
        : kind === "items"
          ? ["S" + i, ...row.slice(1, 4), "00" + i, "Sổ tay"]
          : ["C" + i, ...row.slice(1)],
    );
    const parsed = await parseSheet(kind, file(kind, ...rows));
    assert.equal(parsed.rows.length, max);
    assert.equal(parsed.errors.length, 0);
    await assert.rejects(parseSheet(kind, file(kind, ...rows, row)), { status: 413 });
  }
});
test("item import requires category in F and preserves the barcode", async () => {
  const { errors } = await parseSheet("items", file("items", sku.slice(0, 5)));
  assert.ok(errors.some((e) => e.column === "Loại sản phẩm"));
});

test("customer import persists invoice details separately from contact data", async (t) => {
  const { f, batch } = await setup(t);
  const job = await batch("customers", [
    ...customer,
    "store@example.com",
    "Điểm bán",
    "",
    "",
    "Công ty Mây",
    "Trụ sở",
    "0012345678",
    "a@example.com; B@example.com, A@example.com",
  ]);
  assert.equal(Number(await f.scalar("SELECT COUNT(*) FROM customers")), 0);
  await job.commit();
  const [[row]] = await f.pool.query("SELECT email,address,extra FROM customers WHERE name='Lan'");
  assert.equal(row.email, "store@example.com");
  assert.equal(row.address, "Điểm bán");
  assert.deepEqual(typeof row.extra === "string" ? JSON.parse(row.extra) : row.extra, {
    companyName: "Công ty Mây",
    billingAddress: "Trụ sở",
    taxCode: "0012345678",
    invoiceEmails: "a@example.com, B@example.com",
  });
});
