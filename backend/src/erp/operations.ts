import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { requireErpTransaction } from "./transaction";
export { commitOperation, findOperation, withErpOperation } from "./transaction";
export type { OperationInput } from "./transaction";

export async function previewOperationRetention(c: PoolConnection, now: Date, limit: number) {
  await requireErpTransaction(c);
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > 500)
    throw new Error("Invalid retention limit");
  if (!limit) return { candidates: 0, limited: false };
  const [rows] = await c.query<RowDataPacket[]>(
    "SELECT id FROM erp_operations WHERE tombstone=0 AND state=1 AND result_expires_at<=? ORDER BY result_expires_at,id LIMIT ?",
    [now, limit],
  );
  return { candidates: rows.length, limited: rows.length === limit };
}
