import test from "node:test";
import assert from "node:assert/strict";
import { domainFixture, domainSheets as s } from "./fixtures/erp-workbooks.mjs";
import { mapWorkbook } from "../dist/erp/import/mapping.js";
test("an approved row cannot snapshot an error-typed historical customer name", () => {
  const f = domainFixture();
  f.set(s.orders, "B43", "#N/A", "e");
  const m = mapWorkbook(f.workbook, f.approval);
  assert.ok(m.issues.some((x) => x.code === "CUSTOMER_NAME_REQUIRED"));
  assert.ok(!m.orders.some((o) => o.source.row === 43));
});
