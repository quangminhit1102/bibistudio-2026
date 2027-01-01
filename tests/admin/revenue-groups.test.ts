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
  expect(reportDecimal(r.itemDetails.get("Sổ")!.get("x")!.amount)).toBe("45.00000000");
  expect(reportDecimal(r.buyerDetails.get("Công ty")!.get("Chưa xác định")!.amount)).toBe(
    "50.00000000",
  );
  expect(r.buyerDetails.has("Chưa phân loại")).toBe(true);
});
test("separates namesakes, counts each order once and sums repeat product lines exactly", () => {
  const a = { ...line("Sổ", "10"), name: "Sổ A5", qty: "1.25" };
  const b = { ...a, key: "b", name: "Sổ A6", qty: "3" };
  const buyer = { customer: "Lan", customerKind: "bookstore", customerKey: "1", c: "20" };
  const data = groupSales([
    { ...buyer, lines: [a, b] },
    { ...buyer, lines: [a, a] },
    { ...buyer, customerKey: "2", lines: [b, b] },
  ]);
  expect(data.buyerDetails.get("Nhà sách")?.size).toBe(2);
  expect(data.buyerDetails.get("Nhà sách")?.get("1")?.count).toBe(2n);
  expect(reportDecimal(data.itemDetails.get("Sổ")!.get("x")!.count)).toBe("3.75000000");
  expect(reportDecimal(data.itemDetails.get("Sổ")!.get("b")!.amount)).toBe("30.00000000");
});
