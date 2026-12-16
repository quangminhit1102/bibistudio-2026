import test from "node:test";
import assert from "node:assert/strict";
import { domainFixture, domainSheets as s } from "./fixtures/erp-workbooks.mjs";
import { mapWorkbook } from "../dist/erp/import/mapping.js";
test("positive master defaults and overrides must fit native price range", () => {
  for (const address of ["E2", "G3"]) {
    const f = domainFixture();
    f.set(s.skus, address, "1000000001", "n");
    assert.ok(
      mapWorkbook(f.workbook, f.approval).issues.some(
        (x) => x.code === (address === "E2" ? "DEFAULT_PRICE_REQUIRED" : "PRICE_INVALID"),
      ),
    );
  }
});
