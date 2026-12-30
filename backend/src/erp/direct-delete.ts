import { inStockHistory } from "./inventory/history";
export type DirectTarget = {
  kind: "items" | "customers" | "orders" | "receipts" | "adjustments";
  id: string;
  revision: number;
  deletedOnly?: true;
};
export type DirectDetail = DirectTarget & {
  name: string;
  code: string | null;
  block: string;
  stock?: string;
  orders?: number;
  subtotal?: string;
  total?: string;
  vat?: string;
  status?: number;
  visible?: boolean;
};
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { RowDataPacket } from "mysql2/promise";
import { z } from "zod/v4";
import type { AuthPrincipal } from "../auth/service";
import { ApiError } from "../http/errors";
import { validate } from "../http/validation";
import type { BusinessId, EngineContext, InternalId } from "./contracts";
import { formatDecimal, parseDecimal } from "./decimal";
import { stockQuantity } from "./revenue";
import { filterDigest } from "./read/context";
import { applyTransition, transitionPayloadHash, type NextDocument } from "./transitions";
import {
  commitOperation,
  requireErpTransaction,
  withErpWrite,
  writeErpAudit,
  type AuthorizedErpTransaction,
} from "./transaction";
import { inspectOrder, deleteOrder } from "./direct-order";
import { inspectMaster, deleteMaster } from "./direct-master";

const request = z.strictObject({
  rows: z
    .array(
      z.strictObject({
        kind: z.enum(["items", "customers", "orders", "receipts", "adjustments"]),
        id: z.guid().toLowerCase(),
        revision: z.int().positive(),
        deletedOnly: z.literal(true).optional(),
      }),
    )
    .min(1)
    .max(25)
    .refine(
      (rows) =>
        new Set(rows.map((r) => r.id)).size === rows.length &&
        rows.every((r) => r.kind === rows[0].kind && r.deletedOnly === rows[0].deletedOnly) &&
        !(rows[0]?.deletedOnly && !["customers", "items"].includes(rows[0].kind)),
    ),
  token: z
    .string()
    .regex(/^\d{13}\.[a-f0-9]{64}$/)
    .optional(),
});
const grants = {
  items: ["sales_items.delete", "sales_items.view", "stock.adjust", "stock.view"],
  customers: ["customers.delete", "customers.view"],
  receipts: ["stock.void", "stock.view"],
  adjustments: ["stock.void", "stock.view", "stock.adjust"],
  orders: ["sales.void", "sales.view"],
};
const stale = () =>
  new ApiError(
    409,
    "DELETE_CHANGED",
    "Dữ liệu đã thay đổi hoặc xác nhận hết hạn. Vui lòng kiểm tra lại.",
  );

async function inspectHistory(c: AuthorizedErpTransaction, r: DirectTarget): Promise<DirectDetail> {
  const kind = r.kind === "receipts" ? "receipt" : "adjustment";
  const [[row]] = await c.execute<RowDataPacket[]>(
    `SELECT h.code,h.revision,v.reason FROM stock_${kind}s h JOIN ${kind}_versions v ON v.id=h.current_version_id AND v.${kind}_id=h.id WHERE h.public_id=? AND h.source=0 AND h.code<>CONCAT('DELETED-',h.public_id) AND ${inStockHistory("h.public_id")} FOR UPDATE`,
    [r.id],
  );
  if (!row || Number(row.revision) !== r.revision) throw stale();
  return {
    ...r,
    code: row.code,
    name: row.reason || (kind === "receipt" ? "Nhập kho" : "Điều chỉnh kho"),
    block: "",
  };
}
async function compensate(
  c: AuthorizedErpTransaction,
  ctx: EngineContext,
  actor: AuthPrincipal,
  d: DirectDetail,
  now: Date,
) {
  const occurredAt = now.toISOString();
  if (d.kind === "orders" && d.status !== 2) {
    const req = {
      kind: "sale",
      action: "void",
      key: randomUUID(),
      documentId: d.id as BusinessId,
      expectedRevision: d.revision,
      reason: "Xóa phiếu, giảm doanh thu và giữ nguyên kho",
    } as const;
    const next: NextDocument = {
      occurredAt,
      visible: !!d.visible,
      customerId: null,
      status: "void",
      lines: [],
    };
    await applyTransition(
      ctx,
      actor,
      { ...req, payloadHash: transitionPayloadHash(req, next) },
      next,
      c,
    );
  }
  if (d.kind === "items") {
    const id = d.id;
    const [[row]] = await c.execute<RowDataPacket[]>(
      `SELECT CAST(s.id AS CHAR) sku,b.on_hand FROM sales_items s
   JOIN erp_aggregate_control g ON g.id=1 LEFT JOIN erp_stock_balances b ON b.generation_id=g.active_generation_id AND b.sales_item_id=s.id
   WHERE s.public_id=? FOR UPDATE`,
      [id],
    );
    if (!row) throw stale();
    const balance = parseDecimal(row.on_hand ?? "0", stockQuantity);
    if (balance !== parseDecimal(d.stock ?? "0", stockQuantity)) throw stale();
    if (!balance) return;
    if (d.deletedOnly) throw stale();
    const reason = "Điều chỉnh về 0 khi xóa " + (d.code ?? d.id);
    const req = {
      kind: "adjustment",
      action: "adjust",
      key: randomUUID(),
      documentId: randomUUID() as BusinessId,
      expectedRevision: 0,
      reason,
    } as const;
    const next: NextDocument = {
      occurredAt,
      visible: true,
      customerId: null,
      status: "confirmed",
      lines: [{ salesItemId: row.sku as InternalId, delta: formatDecimal(-balance, 4) }],
    };
    await applyTransition(
      ctx,
      actor,
      { ...req, payloadHash: transitionPayloadHash(req, next) },
      next,
      c,
    );
  }
}

export async function directDelete(
  ctx: EngineContext,
  actor: AuthPrincipal,
  secret: string,
  raw: unknown,
) {
  const { rows, token } = validate(request, raw);
  rows.sort((a, b) => a.id.localeCompare(b.id));
  const permissions = grants[rows[0].kind];
  return withErpWrite(
    ctx,
    actor,
    permissions[0],
    async (c) => {
      const { principal, actorId, now } = await requireErpTransaction(c);
      if (!principal?.fullAccess)
        throw new ApiError(403, "FORBIDDEN", "Chỉ quản trị viên được xóa vĩnh viễn.");
      const [[g]] = await c.execute<RowDataPacket[]>(
        "SELECT CAST(data_revision AS CHAR) rev,maintenance_job_id FROM erp_aggregate_control WHERE id=1 FOR UPDATE",
      );
      if (!g || g.maintenance_job_id != null) throw stale();
      const batch = filterDigest(["direct-v1", actorId, rows, token ?? null]);
      const key = (i: number) => "direct:" + batch + ":" + i;
      if (token) {
        const [[prior]] = await c.execute<RowDataPacket[]>(
          "SELECT id FROM erp_operations WHERE actor_identity=? AND client_key=? AND state=1 FOR UPDATE",
          [actorId, key(0)],
        );
        if (prior) return { saved: true, replayed: true };
      }
      const [[task]] = await c.execute<RowDataPacket[]>(
        "SELECT id FROM erp_rebuild_runs WHERE state=0 LIMIT 1 FOR UPDATE",
      );
      if (task) throw new ApiError(409, "ERP_BUSY", "Đang đối soát tồn kho và doanh thu.");
      const details: DirectDetail[] = [];
      for (const row of rows)
        details.push(
          await (
            row.kind === "orders"
              ? inspectOrder
              : row.kind === "receipts" || row.kind === "adjustments"
                ? inspectHistory
                : inspectMaster
          )(c, row),
        );
      const expires = token ? Number(token.slice(0, 13)) : now.getTime() + 120000;
      const proof =
        expires +
        "." +
        createHmac("sha256", secret)
          .update(JSON.stringify(["direct-v1", actorId, rows, details, g.rev, expires]))
          .digest("hex");
      if (!token) return { details, token: proof, hold: "" };
      if (
        expires <= now.getTime() ||
        !timingSafeEqual(Buffer.from(proof), Buffer.from(token)) ||
        details.some((d) => d.block)
      )
        throw stale();
      for (const [i, d] of details.entries()) {
        await compensate(c, ctx, actor, d, now);
        if (d.kind === "orders") await deleteOrder(c, d);
        else if (d.kind === "items" || d.kind === "customers") await deleteMaster(c, d);
        await c.execute(
          "UPDATE erp_aggregate_control SET data_revision=data_revision+1 WHERE id=1",
        );
        const audit = {
          actorId,
          targetId: d.id as BusinessId,
          action: d.kind + ".direct_delete",
          fromRevision: d.revision,
          toRevision: d.revision + 1,
        };
        const operationId = await commitOperation(c, {
          ...audit,
          targetType:
            d.kind === "receipts"
              ? 1
              : d.kind === "adjustments"
                ? 2
                : d.kind === "orders"
                  ? 0
                  : d.kind === "customers"
                    ? 3
                    : 4,
          key: key(i),
          payloadHash: filterDigest(d),
          result: {
            removed: d.id,
            stock: d.stock ?? null,
            total: d.total ?? null,
            vat: d.vat ?? null,
          },
        });
        await c.execute(
          "UPDATE erp_operations SET reason=?, data_revision=(SELECT data_revision FROM erp_aggregate_control WHERE id=1) WHERE public_id=?",
          ["Xóa vĩnh viễn " + (d.code ?? d.id), operationId],
        );
        await writeErpAudit(c, { ...audit, operationId });
      }
      return { saved: true };
    },
    { permissions },
  );
}
