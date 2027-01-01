import { reportUnits, type Order } from "./model";
const labels = new Map([
  ["bookstore", "Nhà sách"],
  ["company", "Công ty"],
  ["individual", "Cá nhân"],
]);
export function groupSales(orders: Pick<Order, "customerKind" | "lines" | "c">[]) {
  const buyers = new Map<string, bigint>(),
    items = new Map<string, bigint>(),
    matrix = new Map<string, Map<string, bigint>>();
  let customerTotal = 0n,
    itemTotal = 0n;
  function add(map: Map<string, bigint>, k: string, n: bigint) {
    map.set(k, (map.get(k) ?? 0n) + n);
  }
  for (const o of orders) {
    const buyer = labels.get(o.customerKind ?? "") ?? "Chưa phân loại",
      amount = reportUnits(o.c);
    add(buyers, buyer, amount);
    customerTotal += amount;
    for (const line of o.lines) {
      const k = line.itemType?.trim() || "Chưa phân loại",
        n = reportUnits(line.amount);
      add(items, k, n);
      itemTotal += n;
      const row = matrix.get(k) ?? new Map<string, bigint>();
      add(row, buyer, n);
      matrix.set(k, row);
    }
  }
  const sorted = (m: Map<string, bigint>) =>
    [...m].sort(([a, x], [b, y]) => (x === y ? a.localeCompare(b, "vi") : x > y ? -1 : 1));
  return { buyers: sorted(buyers), items: sorted(items), customerTotal, itemTotal, matrix };
}
