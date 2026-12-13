import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { domainFixture, domainSheets as s } from "./fixtures/erp-workbooks.mjs";
import { mapWorkbook } from "../dist/erp/import/mapping.js";
const map = (f) => mapWorkbook(f.workbook, f.approval);
const row = (list, n) => list.find((x) => x.source.row === n);
const has = (mapped, code) => mapped.issues.some((x) => x.code === code);

test("price-only SP rows cannot disappear", () => {
  const f = domainFixture();
  f.set(s.skus, "G69", "17.25", "n");
  assert.equal(has(map(f), "SKU_NAME_REQUIRED"), true);
});
test("populated prices without headers cannot disappear", () => {
  const g = domainFixture();
  g.set(s.skus, "G1", "");
  assert.equal(has(map(g), "PRICE_HEADER_REQUIRED"), true);
});
test("an approved alias is invalid after changing its raw source token", () => {
  const f = domainFixture();
  f.set(s.orders, "D101", "001234,1,1|");
  const m = map(f);
  assert.equal(has(m, "SKU_ALIAS_STALE"), true);
  assert.equal(row(m.orders, 101), undefined);
});
test("conflicting receipt barcode/name resolution needs an evidence-bound explicit decision", () => {
  const f = domainFixture();
  delete f.approval.skuAliases[`${s.receipts}!4:6`];
  f.set(s.receipts, "C4", "K3");
  const m = map(f);
  assert.equal(has(m, "SKU_EVIDENCE_CONFLICT"), true);
  assert.equal(row(m.receipts, 4), undefined);
});
test("master customer rows cannot share a canonical UUID even with distinct codes", () => {
  const f = domainFixture();
  f.approval.customerRows[`${s.customers}!3`] = f.ids.customer2.toUpperCase();
  assert.equal(has(map(f), "CUSTOMER_ID_COLLISION"), true);
});
test("boolean barcodes and error units cannot activate unresolved SKUs", () => {
  const f = domainFixture();
  f.set(s.skus, "C2", "1", "b");
  const m = map(f),
    sku = row(m.skus, 2);
  assert.equal(sku.barcode, null);
  assert.equal(sku.active, false);
});
test("error unit caches remain unavailable rather than activating a SKU", () => {
  const f = domainFixture();
  f.set(s.skus, "D2", "#N/A", "e");
  const m = map(f),
    sku = row(m.skus, 2);
  assert.equal(sku.unit, null);
  assert.equal(sku.active, false);
});
test("error customer-code caches cannot become legacy customer codes", () => {
  const f = domainFixture();
  f.set(s.customers, "B2", "#N/A", "e");
  assert.equal(has(map(f), "CUSTOMER_CODE_REQUIRED"), true);
});
test("Q7 decisions bind interpreted dates and epoch, not only raw row strings", () => {
  const f = domainFixture();
  assert.equal(new Date(row(map(f).orders, 12).occurredAt).getUTCFullYear(), 2026);
  f.workbook.date1904 = true;
  const m = map(f);
  assert.equal(has(m, "PENDING_EXCEPTION"), true);
  assert.equal(row(m.orders, 12), undefined);
});
test("historical serialized documents require the terminal pipe", () => {
  const f = domainFixture();
  f.set(s.orders, "D2", "001234,3,19");
  assert.equal(has(map(f), "TOKEN_INVALID"), true);
});
test("a boolean cache is not a positive customer price", () => {
  const f = domainFixture();
  f.set(s.skus, "G2", "1", "b");
  assert.equal(has(map(f), "PRICE_INVALID"), true);
});

test("source-scoped SKU aliases cannot accidentally authorize another line raw key", () => {
  const f = domainFixture();
  f.set(s.orders, "D2", "Nhập Kho!4:6,3,19|");
  const m = map(f);
  assert.equal(has(m, "SKU_MAPPING_REQUIRED"), true);
  assert.equal(row(m.orders, 2), undefined);
});
test("whitespace-only matrix cells reset to default without changing their raw evidence", () => {
  const f = domainFixture();
  f.set(s.skus, "X2", "  ");
  const m = map(f);
  assert.deepEqual(m.issues, []);
  const price = m.prices.find((p) => p.source.row === 2 && p.source.column === 24);
  assert.equal(price.price, null);
  assert.equal(price.rawValue, "  ");
});
test("duplicate barcodes are blocking issues rather than database surprises", () => {
  const f = domainFixture();
  f.set(s.skus, "C3", "001234");
  assert.equal(has(map(f), "BARCODE_DUPLICATE"), true);
});
test("duplicate customer codes block without silently merging raw customer rows", () => {
  const g = domainFixture();
  g.set(s.customers, "B3", "KH2");
  assert.equal(has(map(g), "CUSTOMER_CODE_DUPLICATE"), true);
});
test("every independent SKU/receipt/token keeps approved identities despite duplicate names/STT", () => {
  const f = domainFixture(),
    m = map(f);
  assert.deepEqual(m.issues, []);
  assert.equal(m.skus.length, 67);
  assert.equal(new Set(m.skus.map((x) => x.businessId)).size, 67);
  assert.notEqual(row(m.skus, 43).businessId, row(m.skus, 44).businessId);
  assert.equal(row(m.skus, 3).name, "Postcard – Việt Nam 😀 ");
  assert.equal(row(m.skus, 2).barcode, "001234");
  for (const n of [44, 55, 56]) {
    assert.equal(row(m.skus, n).barcode, null);
    assert.equal(row(m.skus, n).active, false);
  }
  for (const n of [49, 50, 51, 52]) {
    assert.equal(row(m.skus, n).unit, null);
    assert.equal(row(m.skus, n).active, false);
  }
  assert.equal(m.receipts.length, 67);
  assert.equal(new Set(m.receipts.map((x) => x.businessId)).size, 67);
  assert.equal(row(m.orders, 88).lines.length, 32);
  assert.equal(new Set(row(m.orders, 88).lines.map((x) => x.businessId)).size, 32);
  assert.deepEqual(row(m.orders, 88).lines.at(-1).source, {
    sheet: s.orders,
    row: 88,
    column: 4,
    tokenOrdinal: 32,
  });
});
test("first-row address/VAT snapshots and last-header positive-only prices are separate decisions", () => {
  const f = domainFixture(),
    m = map(f),
    o = row(m.orders, 43);
  assert.equal(m.customers.length, 3);
  assert.equal(row(m.customers, 3).address.value, "Địa chỉ cuối");
  assert.equal(row(m.customers, 3).vatEnabled, false);
  assert.equal(o.customerId, f.ids.customer3);
  assert.deepEqual(o.snapshot.address, {
    value: "Địa chỉ đầu",
    inferred: true,
    source: { sheet: s.customers, row: 2, column: 4, tokenOrdinal: null },
  });
  assert.deepEqual(o.snapshot.vatEnabled, {
    value: true,
    inferred: true,
    source: { sheet: s.customers, row: 2, column: 5, tokenOrdinal: null },
  });
  const prices = m.prices.filter((x) => x.customerId === f.ids.customer2);
  assert.equal(prices.length, 67);
  assert.equal(row(prices, 2).price, null);
  assert.equal(row(prices, 3).price, null);
  assert.equal(row(prices, 2).source.column, 24);
  assert.equal(m.prices.filter((x) => x.price !== null).length, 1);
  assert.equal(m.prices.find((x) => x.price !== null).price, "17.25");
});
test("dual historical totals, three zero lines and report-only 500 / 3060000 never invent SKUs", () => {
  const f = domainFixture(),
    m = map(f);
  assert.deepEqual(m.issues, []);
  assert.equal(row(m.orders, 12).customerSubtotal, "1500000");
  assert.equal(row(m.orders, 12).lineSubtotal, "1700000");
  assert.equal(row(m.orders, 16).lineSubtotal, "2700000");
  assert.equal(m.orders.flatMap((x) => x.lines).filter((x) => x.unitPrice === "0").length, 3);
  const lines = m.orders
    .flatMap((x) => x.lines)
    .filter((x) => x.stockPolicy === "approved_report_only");
  assert.equal(lines.length, 2);
  assert.equal(
    lines.reduce((n, l) => n + BigInt(l.qty), 0n),
    500n,
  );
  assert.equal(
    lines.reduce((n, l) => n + BigInt(l.qty) * BigInt(l.unitPrice), 0n),
    3060000n,
  );
  assert.ok(lines.every((x) => x.salesItemId === null && x.name.value === null));
  assert.equal(m.skus.length, 67);
  assert.match(row(m.orders, 12).exceptionRefs[0], /Minh\/Q7/);
  assert.equal(row(m.orders, 12).legacyResolution, "accepted_excel_origin");
  for (const n of [28, 45, 46]) {
    const receipt = row(m.receipts, n);
    assert.equal(receipt.lines[0].qty, "0");
    assert.equal(receipt.lines[0].stockPolicy, "non_posting");
    assert.match(receipt.exceptionRefs[0], /Minh\/Q7/);
  }
  assert.ok(m.receipts.every((x) => x.lines[0].unitPrice === null));
});
test("unmatched names keep unavailable address/VAT and original words/template placeholders", () => {
  const m = map(domainFixture()),
    o = row(m.orders, 47);
  assert.equal(o.snapshot.customerName.value, "Ngoài danh mục");
  assert.equal(o.snapshot.customerName.inferred, false);
  for (const key of [
    "address",
    "vatEnabled",
    "companyHeader",
    "template",
    "notes",
    "calculationVersion",
    "wordsRuleVersion",
    "amountInWords",
  ])
    assert.deepEqual(o.snapshot[key], { value: null, inferred: false, source: null });
  assert.equal(row(m.orders, 2).occurredAt, "2026-07-04T13:36:26.000Z");
  assert.equal(row(m.orders, 2).raw.A, "2026-07-04T20:36:26");
  assert.equal(m.provenance.timeZone, "Asia/Ho_Chi_Minh");
  assert.equal(row(m.receipts, 4).occurredAt, "2026-08-24T01:00:00.000Z");
});
test("historical fallback names require explicit aliases and preserve trailing-space provenance", () => {
  const f = domainFixture(),
    m = map(f),
    line = row(m.orders, 101).lines[0];
  assert.equal(line.rawKey, "Postcard – Việt Nam 😀 ");
  assert.equal(line.name.value, line.rawKey);
  assert.equal(line.name.inferred, false);
  assert.equal(line.salesItemId, f.ids.sku3);
  delete f.approval.skuAliases[`${s.orders}!101:4:1`];
  assert.equal(has(map(f), "SKU_MAPPING_REQUIRED"), true);
});
test("missing, ambiguous and unmatched customers require approved row/header/code mappings", () => {
  for (const key of [`${s.orders}!43`, `${s.orders}!84`, `${s.orders}!47`, "SP!1:24"]) {
    const f = domainFixture();
    delete f.approval.customerRows[key];
    assert.equal(has(map(f), "CUSTOMER_MAPPING_REQUIRED"), true, key);
  }
  const f = domainFixture();
  delete f.approval.customerCodes[`${s.customers}!4`];
  assert.equal(has(map(f), "CUSTOMER_CODE_REQUIRED"), true);
  delete f.approval.customerRows[`${s.customers}!2`];
  assert.equal(has(map(f), "CUSTOMER_MAPPING_REQUIRED"), true);
});
test("business identities cannot be numeric internal IDs, generated from content, or merged", () => {
  const f = domainFixture();
  delete f.approval.businessRows["SP!2"];
  assert.equal(has(map(f), "BUSINESS_MAPPING_REQUIRED"), true);
  f.approval.businessRows["SP!2"] = "9007199254740993";
  assert.equal(has(map(f), "BUSINESS_MAPPING_REQUIRED"), true);
  f.approval.businessRows["SP!2"] = f.ids.sku3;
  assert.equal(has(map(f), "BUSINESS_ID_COLLISION"), true);
  f.approval.customerRows[`${s.customers}!2`] = "1";
  assert.equal(has(map(f), "CUSTOMER_MAPPING_REQUIRED"), true);
});
for (const raw of [
  "001234,1|",
  "001234,1,2,extra|",
  "001234,1,2||",
  ",1,2|",
  "001234,,2|",
  "001234,1e2,2|",
  "001234,1,2.00001|",
  "001234,-1,2|",
  "001234,1,-2|",
])
  test(`strict serialized tokens reject ${raw}`, () => {
    const f = domainFixture();
    f.set(s.orders, "D2", raw);
    const m = map(f);
    assert.ok(
      m.issues.some((x) =>
        ["TOKEN_INVALID", "TOKEN_KEY_REQUIRED", "DECIMAL_INVALID"].includes(x.code),
      ),
    );
    assert.ok(m.issues.some((x) => x.sheet === s.orders && x.cell === "D2" && x.tokenOrdinal >= 1));
  });
test("changed exceptions cannot inherit Q7 approvals by row number or report-only code", () => {
  const f = domainFixture();
  f.set(s.orders, "C12", "1500001");
  assert.equal(has(map(f), "PENDING_EXCEPTION"), true);
  const g = domainFixture();
  g.set(s.orders, "D25", "a11,301,2200|");
  assert.equal(has(map(g), "PENDING_EXCEPTION"), true);
  const h = domainFixture();
  h.set(s.receipts, "F4", "0");
  assert.equal(has(map(h), "PENDING_EXCEPTION"), true);
  const i = domainFixture();
  i.approval.reportOnlyCodes.push("unapproved");
  i.set(s.orders, "D2", "unapproved,1,57|");
  assert.equal(has(map(i), "SKU_MAPPING_REQUIRED"), true);
  const j = domainFixture();
  j.approval.reportOnlyCodes = [];
  assert.equal(has(map(j), "REPORT_ONLY_APPROVAL_REQUIRED"), true);
});
test("VAT, visibility, prices and dates are strict; no locale or boolean coercion", () => {
  for (const [sheet, address, value, code] of [
    [s.customers, "E2", "yes", "VAT_INVALID"],
    [s.orders, "E2", "", "VISIBILITY_INVALID"],
    [s.orders, "E2", "yes", "VISIBILITY_INVALID"],
    [s.orders, "A2", "2026-02-30T10:00:00", "DATE_INVALID"],
    [s.skus, "G2", "1e3", "PRICE_INVALID"],
    [s.skus, "G2", "-1", "PRICE_INVALID"],
  ]) {
    const f = domainFixture();
    f.set(sheet, address, value);
    assert.equal(has(map(f), code), true, `${address} ${value}`);
  }
});
test("1900/1904 serials use validated epochs and keep raw date evidence", () => {
  for (const [serial, date1904, want] of [
    ["61", false, "1900-02-28T17:00:00.000Z"],
    ["61", true, "1904-03-01T17:00:00.000Z"],
    ["0", true, "1903-12-31T17:00:00.000Z"],
  ]) {
    const f = domainFixture();
    f.workbook.date1904 = date1904;
    f.set(s.orders, "A2", serial, "n");
    const o = row(map(f).orders, 2);
    assert.equal(o.occurredAt, want);
    assert.equal(o.raw.A, serial);
  }
  const f = domainFixture();
  f.set(s.orders, "A2", "60", "n");
  assert.equal(has(map(f), "DATE_INVALID"), true);
});
test("identical distinct orders never deduplicate and preview needs no private environment", () => {
  const f = domainFixture();
  for (const letter of ["A", "B", "C", "D", "E"])
    f.set(
      s.orders,
      `${letter}84`,
      f.workbook.cells.find((c) => c.sheet === s.orders && c.address === `${letter}43`).value,
    );
  const m = map(f);
  assert.notEqual(row(m.orders, 43).businessId, row(m.orders, 84).businessId);
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import{mapWorkbook}from'./backend/dist/erp/import/mapping.js';import{domainFixture}from'./backend/test/fixtures/erp-workbooks.mjs';const f=domainFixture();if(mapWorkbook(f.workbook,f.approval).issues.length)process.exit(1);`,
    ],
    { cwd: new URL("../..", import.meta.url), env: { PATH: process.env.PATH }, encoding: "utf8" },
  );
  assert.equal(child.status, 0, child.stderr);
});
