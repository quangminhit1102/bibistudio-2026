import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { ApiError } from "../http/errors";
import { parseDecimal } from "./decimal";

// A sale can include units that never left stock. Derive the actual issue from
// immutable deltas so restocking later cannot turn a short sale into a return.
export async function issuedBySku(c: PoolConnection, orderId: unknown) {
  const result = new Map<string, bigint>();
  if (orderId == null) return result;
  const [rows] = await c.execute<RowDataPacket[]>(
    "SELECT sales_item_id,CAST(-SUM(delta) AS CHAR) issued FROM stock_movements WHERE order_id=? GROUP BY sales_item_id",
    [String(orderId)],
  );
  for (const r of rows)
    result.set(String(r.sales_item_id), parseDecimal(r.issued, { precision: 38, scale: 4 }));
  return result;
}
export function saleDelta(onHand: bigint, previous: bigint, demand: bigint, issued: bigint) {
  if (issued < 0n || issued > previous)
    throw new ApiError(409, "STOCK_REBUILD_REQUIRED", "Sổ kho không khớp phiếu bán.");
  const increase = demand > previous ? demand - previous : 0n;
  const available = onHand > 0n ? onHand : 0n;
  const delta = demand < issued ? issued - demand : -(increase > available ? available : increase);
  return { delta, shortage: demand - issued + delta };
}
