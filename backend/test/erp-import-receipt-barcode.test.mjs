import test from "node:test";
import assert from "node:assert/strict";
import { domainFixture, domainSheets as s } from "./fixtures/erp-workbooks.mjs";
import { mapWorkbook } from "../dist/erp/import/mapping.js";
test("a padded numeric receipt barcode cannot silently select a different named SKU", () => {
  const i = domainFixture();
  delete i.approval.skuAliases[`${s.receipts}!4:6`];
  i.set(s.skus, "C2", "1234", "n");
  i.workbook.cells.find((c) => c.sheet === s.skus && c.address === "C2").numberFormat = "000000";
  i.set(s.receipts, "C4", "1234", "n");
  i.workbook.cells.find((c) => c.sheet === s.receipts && c.address === "C4").numberFormat =
    "000000";
  i.set(
    s.receipts,
    "D4",
    i.workbook.cells.find((c) => c.sheet === s.skus && c.address === "B3").value,
  );
  const m = mapWorkbook(i.workbook, i.approval);
  assert.ok(m.issues.some((x) => x.code === "SKU_EVIDENCE_CONFLICT"));
  assert.ok(!m.receipts.some((r) => r.source.row === 4));
});
