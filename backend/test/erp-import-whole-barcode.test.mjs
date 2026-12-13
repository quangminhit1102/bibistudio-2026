import test from "node:test";
import assert from "node:assert/strict";
import { legacyBarcode, preflightWorkbook } from "../dist/erp/import/preflight.js";
import { domainFixture, domainSheets as s } from "./fixtures/erp-workbooks.mjs";
test("zero-padded numeric barcode forms normalize whole decimals and exponents exactly", () => {
  for (const value of [
    "8938565196437.0",
    "8.938565196437E12",
    "+8938565196437.000",
    "893856519643700e-2",
  ])
    assert.equal(
      legacyBarcode({ type: "n", value, numberFormat: "0000000000000" }),
      "8938565196437",
    );
  assert.equal(legacyBarcode({ type: "n", value: "1.234e3", numberFormat: "000000" }), "001234");
  for (const value of ["1234.5", "1e999999", "1e-999999"])
    assert.equal(legacyBarcode({ type: "n", value, numberFormat: "000000" }), null);
});
test("an ambiguous non-whole formatted barcode blocks rather than silently deactivating a SKU", () => {
  const i = domainFixture();
  i.set(s.skus, "C2", "1234.5", "n");
  i.workbook.cells.find((c) => c.sheet === s.skus && c.address === "C2").numberFormat = "000000";
  assert.ok(preflightWorkbook(i.workbook).issues.some((x) => x.code === "BARCODE_FORMAT_INVALID"));
});
