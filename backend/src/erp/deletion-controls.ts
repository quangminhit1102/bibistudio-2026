import { randomUUID } from "node:crypto";
import type { RowDataPacket } from "mysql2/promise";
import type { BusinessId } from "./contracts";
import type { AuthorizedErpTransaction as DB } from "./transaction";
import { verifyContentBackupReceipt } from "../content/backup-proof";
import { ApiError } from "../http/errors";
import { command } from "./sales/contracts";
import { prepare } from "./sales/prepare";
import { applySaleInTransaction } from "./transitions";
import { filterDigest } from "./read/context";

export const recoveryHold = "Chưa xác minh khôi phục riêng từng bản ghi. Xóa vĩnh viễn đang khóa.";
export async function backupStatus(c: DB, now: Date) {
  const [[row]] = await c.execute<RowDataPacket[]>(
    "SELECT public_id,receipt_hash FROM erp_backup_receipts WHERE schema_version=9 AND created_at<=? AND expires_at>? ORDER BY id DESC LIMIT 1",
    [now, now],
  );
  if (!row) return null;
  try {
    const verified = await verifyContentBackupReceipt(c, row.receipt_hash, { now });
    return { id: row.public_id as string, revision: verified.dataRevision };
  } catch (error) {
    if (error && typeof error === "object" && "errno" in error) throw error;
    return null;
  }
}
export type DraftRef = { id: BusinessId; code: string; revision: number };
export async function linkedDrafts(c: DB, customer: boolean, id: string): Promise<DraftRef[]> {
  const [rows] = await c.execute<RowDataPacket[]>(
    `SELECT o.public_id id,o.code,o.revision,o.source FROM sales_orders o JOIN sales_order_versions v ON o.current_version_id=v.id AND v.order_id=o.id
 WHERE v.status=0 AND ${customer ? "v.customer_id=?" : "EXISTS (SELECT 1 FROM sales_line_versions l WHERE l.order_version_id=v.id AND l.sales_item_id=?)"} ORDER BY o.public_id LIMIT 26 FOR UPDATE`,
    [id],
  );
  if (rows.some((r) => Number(r.source) !== 0))
    throw new ApiError(409, "PROTECTED_DRAFT", "Phiếu nháp có nguồn đối soát. Hãy kiểm tra riêng.");
  return rows.map((r) => ({ id: r.id, code: r.code, revision: Number(r.revision) }));
}
export function distinctDrafts(groups: DraftRef[][]) {
  const refs = new Map<string, DraftRef>();
  for (const row of groups.flat()) {
    if (refs.has(row.id) && refs.get(row.id)?.revision !== row.revision)
      throw new ApiError(409, "DELETE_CHANGED", "Phiếu nháp đã thay đổi.");
    refs.set(row.id, row);
  }
  if (refs.size > 25)
    throw new ApiError(
      409,
      "DRAFT_LIMIT",
      "Có hơn 25 phiếu nháp liên quan. Hãy chọn nhóm nhỏ hơn.",
    );
  return [...refs.values()].sort((a, b) => a.id.localeCompare(b.id));
}
export async function cancelDraft(c: DB, d: DraftRef, actor: BusinessId, secret: string) {
  const cmd = command.parse({
    action: "void",
    id: d.id,
    revision: d.revision,
    key: randomUUID(),
    reason: "Hủy nháp khi chuyển danh mục vào thùng rác",
  });
  await applySaleInTransaction(
    c,
    {
      kind: "sale",
      action: "void",
      documentId: d.id,
      expectedRevision: d.revision,
      key: cmd.key,
      payloadHash: filterDigest(cmd),
      reason: cmd.reason,
    },
    async (connection) => {
      const posting = await prepare(connection, cmd, { actor, secret, company: "" }, true);
      if (
        !posting.old ||
        Number(posting.old.status) !== 0 ||
        Number(posting.version.status) !== 2 ||
        posting.preview.stock.some((s) => s.before !== s.after)
      )
        throw new ApiError(409, "DRAFT_CHANGED", "Chỉ được hủy phiếu nháp chưa ghi sổ.");
      return posting;
    },
  );
}
