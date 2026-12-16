import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { domainFixture, domainSheets as s } from "./fixtures/erp-workbooks.mjs";
import { mapWorkbook } from "../dist/erp/import/mapping.js";
test("receipt format changes invalidate approvals bound to the previously displayed barcode", () => {
  const i = domainFixture(),
    key = `${s.receipts}!6:6`;
  i.set(s.skus, "C4", "1234");
  i.set(s.receipts, "C6", "1234", "n");
  const cell = i.workbook.cells.find((c) => c.sheet === s.receipts && c.address === "C6");
  cell.numberFormat = "0000";
  const fields = [..."ABCDEF"].map((col) => {
    const c = i.workbook.cells.find((c) => c.sheet === s.receipts && c.address === col + "6");
    return { value: c.value, type: c.type };
  });
  const timestamp = new Date(fields[1].value + "+07:00").toISOString();
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify([
        "receipt_decision_v3",
        s.receipts,
        6,
        6,
        null,
        fields,
        false,
        timestamp,
        "1234",
      ]),
    )
    .digest("hex");
  i.approval.skuAliases[key].fingerprint = fingerprint;
  assert.deepEqual(mapWorkbook(i.workbook, i.approval).issues, []);
  cell.numberFormat = "000000";
  const mapped = mapWorkbook(i.workbook, i.approval);
  assert.ok(mapped.issues.some((x) => x.code === "SKU_ALIAS_STALE"));
  assert.ok(!mapped.receipts.some((r) => r.source.row === 6));
});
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
