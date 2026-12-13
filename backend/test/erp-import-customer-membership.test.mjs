import test from "node:test";
import assert from "node:assert/strict";
import { domainFixture, domainSheets as s } from "./fixtures/erp-workbooks.mjs";
import { mapWorkbook } from "../dist/erp/import/mapping.js";
test("customer bindings cannot point at a SKU identity", () => {
  for (const key of ["SP!1:24", `${s.orders}!47`]) {
    const f = domainFixture();
    f.approval.customerRows[key] = f.approval.businessRows["SP!2"];
    const m = mapWorkbook(f.workbook, f.approval);
    assert.ok(m.issues.some((x) => x.code === "CUSTOMER_MAPPING_REQUIRED"));
    assert.ok(m.prices.every((p) => p.customerId !== f.approval.businessRows["SP!2"]));
    assert.ok(m.orders.every((o) => o.customerId !== f.approval.businessRows["SP!2"]));
  }
});
