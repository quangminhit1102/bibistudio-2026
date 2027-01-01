import { reportUnits, type Order } from "./model";
const labels = new Map([
  ["bookstore", "Nhà sách"],
  ["company", "Công ty"],
  ["individual", "Cá nhân"],
]);
type Member = { name: string; amount: bigint; count: bigint };
export type Breakdown = Map<string, Map<string, Member>>;
function record(
  groups: Breakdown,
  group: string,
  id: string,
  name: string,
  amount: bigint,
  count: bigint,
) {
  const members = groups.get(group) ?? new Map<string, Member>();
  const entry = members.get(id) ?? { name, amount: 0n, count: 0n };
  entry.amount += amount;
  entry.count += count;
  members.set(id, entry);
  groups.set(group, members);
}
export function groupSales(
  orders: (Pick<Order, "customerKind" | "lines" | "c" | "customerKey"> & { customer?: string })[],
) {
  const buyerDetails: Breakdown = new Map(),
    itemDetails: Breakdown = new Map();
  let customerTotal = 0n,
    itemTotal = 0n;
  for (const o of orders) {
    const buyer = labels.get(o.customerKind ?? "") ?? "Chưa phân loại",
      amount = reportUnits(o.c);
    const name = o.customer || "Chưa xác định";
    record(buyerDetails, buyer, o.customerKey || name, name, amount, 1n);
    customerTotal += amount;
    for (const line of o.lines) {
      const k = line.itemType?.trim() || "Chưa phân loại",
        n = reportUnits(line.amount);
      record(itemDetails, k, line.key, line.name, n, reportUnits(line.qty));
      itemTotal += n;
    }
  }
  return {
    customerTotal,
    itemTotal,
    buyerDetails,
    itemDetails,
  };
}
