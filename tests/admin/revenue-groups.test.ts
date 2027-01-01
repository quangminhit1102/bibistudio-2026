import { test, expect } from "vitest";
import { groupSales } from "../../src/features/admin/erp/reports/groups";
import { reportDecimal } from "../../src/features/admin/erp/reports/model";
const line = (itemType: string, amount: string) => ({
  itemType,
  amount,
  sku: null,
  key: "x",
  qty: "1",
  name: "X",
  policy: "mapped" as const,
});
test("split mixed orders once by buyer and once per line, keeping legacy differences", () => {
  const r = groupSales([
    { customerKind: "company", c: "50", lines: [line("Sổ", "30"), line("Thiệp", "20")] },
    { customerKind: "bookstore", c: "15", lines: [line("Sổ", "15")] },
    { c: "4", lines: [line("", "3")] },
  ]);
  expect(reportDecimal(r.customerTotal)).toBe("69.00000000");
  expect(reportDecimal(r.itemTotal)).toBe("68.00000000");
  expect(reportDecimal(r.items[0][1])).toBe("45.00000000");
  expect(reportDecimal(r.matrix.get("Sổ")!.get("Công ty")!)).toBe("30.00000000");
  expect(r.buyers[2][0]).toBe("Chưa phân loại");
});
