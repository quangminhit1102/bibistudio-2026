import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { ApiError } from "../http/errors";
import { requireErpTransaction, type AuthorizedErpTransaction } from "./transaction";
export async function businessSettings(c: PoolConnection) {
  try {
    const [[r]] = await c.query<RowDataPacket[]>(
      "SELECT revision,vat_rate FROM erp_business_settings ORDER BY revision DESC LIMIT 1",
    );
    return { revision: Number(r?.revision ?? 0), rate: Number(r?.vat_rate ?? 10) };
  } catch (e) {
    if ((e as { code?: string }).code !== "ER_NO_SUCH_TABLE") throw e;
    return { revision: 0, rate: 10, unavailable: true };
  }
}
export async function setVat(c: AuthorizedErpTransaction, v: { revision: number; rate: number }) {
  const { actorId, principal } = await requireErpTransaction(c);
  if (!principal?.fullAccess)
    throw new ApiError(403, "FORBIDDEN", "Chỉ quản trị viên được đổi thuế suất.");
  await c.query("SELECT id FROM erp_aggregate_control WHERE id=1 FOR UPDATE");
  const last = await businessSettings(c);
  if (last.unavailable) throw new ApiError(503, "ERP_SETUP", "Chưa cài bảng cấu hình.");
  if (v.revision !== last.revision) throw new ApiError(409, "ERP_CHANGED", "Tải lại cấu hình mới.");
  if (last.rate === v.rate) return last;
  await c.execute("INSERT INTO erp_business_settings(revision,vat_rate,actor_id) VALUES(?,?,?)", [
    last.revision + 1,
    v.rate,
    actorId,
  ]);
  await c.query("UPDATE erp_aggregate_control SET data_revision=data_revision+1 WHERE id=1");
  return { revision: last.revision + 1, rate: v.rate };
}
