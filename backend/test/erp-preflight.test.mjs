import test from "node:test";
import assert from "node:assert/strict";
import { domainFixture, domainSheets as s } from "./fixtures/erp-workbooks.mjs";
import { preflightWorkbook } from "../dist/erp/import/preflight.js";
import { legacyBarcode } from "../dist/erp/import/preflight.js";
import { mapWorkbook } from "../dist/erp/import/mapping.js";
test("numeric barcodes respect exact pure-zero display padding", () => {
  assert.equal(
    legacyBarcode({ type: "n", value: "1234", numberFormat: "0000000000000" }),
    "0000000001234",
  );
  assert.equal(legacyBarcode({ type: "n", value: "123456", numberFormat: "0000" }), "123456");
  assert.equal(
    legacyBarcode({ type: "inlineStr", value: "001234", numberFormat: "0000000000" }),
    "001234",
  );
});

test("34 missing defaults block the whole 67-SKU batch before any business mapping", () => {
  const f = domainFixture(false),
    preflight = preflightWorkbook(f.workbook);
  assert.equal(preflight.ok, false);
  assert.equal(preflight.skuCount, 67);
  assert.equal(preflight.sourceSha256, "b".repeat(64));
  assert.equal(preflight.issues.filter((x) => x.code === "DEFAULT_PRICE_REQUIRED").length, 34);
  assert.equal(preflight.issues.find((x) => x.cell === "E44").barcode, null);
  assert.equal(preflight.issues.find((x) => x.cell === "E44").name, "Combo trùng");
  const mapped = mapWorkbook(f.workbook, f.approval);
  for (const entity of ["customers", "skus", "prices", "orders", "receipts"])
    assert.deepEqual(mapped[entity], []);
  assert.deepEqual(mapped.issues, preflight.issues);
});
test("corrected positive defaults pass while nullable barcode/unit stay unresolved", () => {
  assert.equal(preflightWorkbook(domainFixture().workbook).ok, true);
});
test("a boolean cache is not a positive default price", () => {
  const f = domainFixture();
  f.set(s.skus, "E2", "1", "b");
  assert.equal(preflightWorkbook(f.workbook).ok, false);
});
for (const value of [
  null,
  "",
  " ",
  "0",
  "0.0000",
  "-1",
  "12,000",
  "1e3",
  "NaN",
  "1.00001",
  "100000000000000",
])
  test(`default ${JSON.stringify(value)} blocks rather than coercing or borrowing an override`, () => {
    const f = domainFixture();
    f.set(s.skus, "E2", value);
    const p = preflightWorkbook(f.workbook);
    assert.equal(p.ok, false);
    assert.equal(p.issues.find((x) => x.cell === "E2").code, "DEFAULT_PRICE_REQUIRED");
  });
test("missing required sheets and a named-row-free SKU sheet return issues, not crashes", () => {
  const f = domainFixture();
  f.workbook.cells = [];
  const p = preflightWorkbook(f.workbook);
  assert.equal(p.ok, false);
  assert.equal(p.skuCount, 0);
  assert.equal(p.issues.filter((x) => x.code === "REQUIRED_SHEET_MISSING").length, 4);
  f.workbook.cells = [
    {
      sheet: "SP",
      address: "A1",
      value: "STT",
      type: "inlineStr",
      formula: null,
      rawPartHash: "a".repeat(64),
    },
  ];
  assert.ok(preflightWorkbook(f.workbook).issues.some((x) => x.code === "SKU_REQUIRED"));
});
test("partially populated SKU rows do not disappear because their name or STT is blank", () => {
  const f = domainFixture();
  f.set(s.skus, "B2", "");
  const p = preflightWorkbook(f.workbook);
  assert.equal(p.skuCount, 67);
  assert.ok(p.issues.some((x) => x.cell === "B2" && x.code === "SKU_NAME_REQUIRED"));
});
