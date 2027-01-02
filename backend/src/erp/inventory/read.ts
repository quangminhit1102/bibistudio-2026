import { codeSort } from "../code-sort";
import { inStockHistory } from "./history";
import { inventoryScope } from "./scope";
import { tableOptions, tablePage } from "../read/table";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { z } from "zod/v4";
import { ApiError } from "../../http/errors";
import { validate } from "../../http/validation";
import { readScope } from "../read/context";
import { normalizeSearchName } from "../pricing";
import { formatDecimal, parseDecimal } from "../decimal";
import { id } from "./write";

const offset = z.coerce.number().int().min(0).max(10000000).default(0);
const search = z.strictObject({ q: z.string().trim().max(191).default(""), offset });
const status = ["draft", "confirmed", "void"] as const;
const page = (rows: unknown[]) => ({ rows: rows.slice(0, 25), more: rows.length > 25 });
const like = (q: string) => "%" + q.replace(/[=%_]/g, "=$&") + "%";
const decimal = (v: unknown) =>
  formatDecimal(parseDecimal(String(v ?? "0"), { precision: 65, scale: 4 }), 4);
const local = (value: string) =>
  new Date(+new Date(value.replace(" ", "T") + "Z") + 7 * 3600000).toISOString().slice(0, 19);
type Kind = "receipt" | "adjustment";

export async function inventory(c: PoolConnection, raw: unknown) {
  const scope = readScope(c, "stock.view");
  const day = z.iso
    .date()
    .refine((d) => d >= "1000-01-02" && d < "9999-12-31")
    .optional();
  const {
    q,
    offset: start,
    export: csv,
    active,
    state,
    from,
    to,
    limit,
    sort,
    direction,
  } = validate(
    search
      .extend({
        ...tableOptions,
        export: z.literal("1").optional(),
        sort: z.enum(["code", "name", "unit", "onHand"]).optional(),
        active: z.literal("1").optional(),
        state: z.enum(["active", "inactive"]).optional(),
        from: day,
        to: day,
      })
      .refine((x) => !x.from || !x.to || x.from <= x.to),
    raw,
  );
  if (csv) readScope(c, "stock.export");
  const [rows] = await c.query<RowDataPacket[]>(
    `
 SELECT ${limit ? "COUNT(*) OVER() resultCount," : ""}s.id sku,s.public_id id,s.name,s.code,s.barcode,s.unit,s.active,s.archived_at,s.deleted_at,b.on_hand
 FROM sales_items s LEFT JOIN erp_stock_balances b ON b.generation_id=? AND b.sales_item_id=s.id
 WHERE ${inventoryScope} AND ${active || state === "active" ? "s.active=1 AND s.archived_at IS NULL AND " : state === "inactive" ? "(s.active=0 OR s.archived_at IS NOT NULL) AND " : ""}
 (LOWER(CONCAT_WS(' ',s.name,s.code,s.barcode)) LIKE LOWER(?) ESCAPE '=' OR s.name_search LIKE ? ESCAPE '='
 OR EXISTS(SELECT 1 FROM erp_report_keys k WHERE k.sales_item_id=s.id AND (k.approval_ref IS NOT NULL OR k.raw_identity<>CONCAT('native:',s.public_id)) AND LOWER(k.raw_identity) LIKE LOWER(?) ESCAPE '='))
 ORDER BY ${sort ? { name: "s.name_search", code: codeSort("SP", "s.code"), unit: "s.unit", onHand: "COALESCE(b.on_hand,0)" }[sort] : "s.barcode=? DESC,s.name_search"} ${direction ?? "asc"},s.id LIMIT ? OFFSET ?`,
    [
      scope.generation,
      like(q),
      like(normalizeSearchName(q)),
      like(q),
      ...(sort ? [] : [q]),
      (limit ?? 25) + 1,
      start,
    ],
  );
  if (!rows.length) return tablePage([], limit, 0);
  const ids = rows.map((r) => r.sku);
  const [aliases] = await c.query<RowDataPacket[]>(
    "SELECT k.sales_item_id,k.raw_identity FROM erp_report_keys k JOIN sales_items s ON s.id=k.sales_item_id WHERE k.sales_item_id IN (?) AND (k.approval_ref IS NOT NULL OR k.raw_identity<>CONCAT('native:',s.public_id)) ORDER BY k.raw_identity",
    [ids],
  );
  const bound = (date: string, offset: number) =>
    new Date(Date.parse(date) + (offset * 24 - 7) * 3600000)
      .toISOString()
      .slice(0, 19)
      .replace("T", " ");
  const startTime = from ? bound(from, 0) : "1000-01-01 00:00:00";
  const endTime = to ? bound(to, 1) : "9999-12-31 23:59:59";
  // Filter the posting ledger, not document dates: reversals belong to their posting period.
  const [totals] = await c.query<RowDataPacket[]>(
    `
 SELECT sales_item_id,SUM(IF(posted_at<?,delta,0)) opening,SUM(delta) closing,
 SUM(IF(receipt_id IS NOT NULL AND posted_at>=?,delta,0)) received,
 SUM(IF((order_id IS NOT NULL OR a.code=CONCAT('DELETED-',a.public_id)) AND posted_at>=?,-delta,0)) sold,
 SUM(IF(a.code<>CONCAT('DELETED-',a.public_id) AND posted_at>=?,delta,0)) adjusted
 FROM stock_movements m LEFT JOIN stock_adjustments a ON a.id=m.adjustment_id WHERE sales_item_id IN (?) AND product_id IS NULL AND posted_at<? GROUP BY sales_item_id`,
    [startTime, startTime, startTime, startTime, ids, endTime],
  );
  return tablePage(
    rows.map((r) => {
      const t = totals.find((t) => t.sales_item_id === r.sku);
      if (t && r.on_hand == null)
        throw new ApiError(409, "STOCK_REBUILD_REQUIRED", "Thiếu số dư kho, cần đối soát.");
      return {
        id: r.id,
        name: r.name,
        barcode: r.barcode,
        code: r.code,
        unit: r.unit,
        active: !!Number(r.active) && !r.archived_at && !r.deleted_at,
        aliases: aliases.filter((a) => a.sales_item_id === r.sku).map((a) => a.raw_identity),
        ...(from || to ? { opening: decimal(t?.opening), closing: decimal(t?.closing) } : {}),
        received: decimal(t?.received),
        sold: decimal(t?.sold),
        adjusted: decimal(t?.adjusted),
        onHand: decimal(r.on_hand),
      };
    }),
    limit,
    rows[0]?.resultCount,
  );
}
export async function ledger(c: PoolConnection, raw: unknown) {
  readScope(c, "stock.view");
  const { itemId, offset: start } = validate(z.strictObject({ itemId: id, offset }), raw);
  const [rows] = await c.query<RowDataPacket[]>(
    `
 SELECT m.id,m.delta,m.stock_before,m.stock_after,m.actor_name,m.posted_at,m.occurred_at,
 IF(op.action='imports.document','Nhập từ Excel',m.reason) reason,
 IF(op.action='deleted-order.stock',0,op.target_type) target_type,op.to_revision,
 COALESCE(JSON_UNQUOTE(JSON_EXTRACT(v.field_provenance,'$.code')),r.code,a.code,o.code) code,
 IF(op.action='deleted-order.stock' OR NOT (${inStockHistory("r.public_id")} AND ${inStockHistory("a.public_id")}),NULL,COALESCE(r.public_id,a.public_id)) documentId
 FROM sales_items s JOIN stock_movements m ON m.sales_item_id=s.id
 JOIN erp_operations op ON op.id=m.operation_id
 LEFT JOIN stock_receipts r ON r.id=m.receipt_id LEFT JOIN stock_adjustments a ON a.id=m.adjustment_id LEFT JOIN sales_orders o ON o.id=m.order_id
 LEFT JOIN adjustment_versions v ON op.action='deleted-order.stock' AND v.id=op.to_adjustment_version_id
 WHERE s.public_id=? AND m.product_id IS NULL ORDER BY op.data_revision DESC,m.id DESC LIMIT 26 OFFSET ?`,
    [itemId, start],
  );
  return page(
    rows.map((r) => ({
      id: r.id,
      kind: ["sale", "receipt", "adjustment"][Number(r.target_type)],
      code: r.code,
      documentId: r.documentId,
      revision: Number(r.to_revision),
      actor: r.actor_name,
      reason: r.reason,
      posted: local(r.posted_at),
      occurred: local(r.occurred_at),
      before: decimal(r.stock_before),
      after: decimal(r.stock_after),
      delta: decimal(r.delta),
    })),
  );
}
function summary(r: RowDataPacket, kind: Kind) {
  const imported = Number(r.source) === 1;
  return {
    id: r.documentId,
    kind,
    code: r.code,
    revision: Number(r.revision),
    currentRevision: Number(r.currentRevision),
    day: local(r.occurred_at).slice(0, 10),
    posted: local(r.created_at),
    status: status[Number(r.status)],
    imported,
    actor: r.snapshotActor ?? r.actor,
    actorIsLive: !r.snapshotActor,
    reason: imported && Number(r.revision) === 1 ? "Nhập từ Excel" : r.reason,
    nonPosting: Number(r.non_posting) === 1,
    direction: Number(r.direction) === 0 ? -1 : 1,
  };
}
const fields =
  "h.public_id documentId,h.source,h.code,h.revision currentRevision,v.*,u.display_name actor,(SELECT m.actor_name FROM stock_movements m WHERE m.operation_id=v.operation_id LIMIT 1) snapshotActor";
export async function documents(c: PoolConnection, raw: unknown, kind: Kind, history?: string) {
  readScope(c, "stock.view");
  if (history) readScope(c, "stock.history");
  const {
    q,
    status: state,
    limit,
    sort,
    direction,
    offset: start,
  } = validate(
    search.extend({
      ...tableOptions,
      sort: z.enum(["code", "day", "status", "revision"]).optional(),
      status: z.enum(status).optional(),
    }),
    raw,
  );
  const [rows] = await c.query<RowDataPacket[]>(
    `
 SELECT ${limit ? "COUNT(*) OVER() resultCount," : ""}${fields} FROM stock_${kind}s h JOIN ${kind}_versions v ON ${history ? "v." + kind + "_id=h.id" : "v.id=h.current_version_id"}
 LEFT JOIN users u ON u.id=v.actor_id WHERE ${inStockHistory("h.public_id")} AND ${kind === "adjustment" ? "h.code<>CONCAT('DELETED-',h.public_id) AND " : ""}${history ? "h.public_id=?" : "(LOWER(h.code) LIKE LOWER(?) ESCAPE '=' OR LOWER(v.notes) LIKE LOWER(?) ESCAPE '=' OR LOWER(v.reason) LIKE LOWER(?) ESCAPE '=')"}
 ${state ? " AND v.status=?" : ""} ORDER BY ${sort ? { code: "h.code", day: "v.occurred_at", status: "v.status", revision: "v.revision" }[sort] : history ? "v.revision" : "v.occurred_at"} ${direction ?? "desc"},v.id DESC LIMIT ? OFFSET ?`,
    [
      ...(history ? [history] : [like(q), like(q), like(q)]),
      ...(state ? [status.indexOf(state)] : []),
      (limit ?? 25) + 1,
      start,
    ],
  );
  return tablePage(
    rows.map((r) => summary(r, kind)),
    limit,
    rows[0]?.resultCount,
  );
}
export async function detail(c: PoolConnection, raw: unknown, kind: Kind, documentId: string) {
  const scope = readScope(c, "stock.view");
  const { revision } = validate(
    z.strictObject({ revision: z.coerce.number().int().positive().optional() }),
    raw,
  );
  if (revision) readScope(c, "stock.history");
  const [[row]] = await c.execute<RowDataPacket[]>(
    `
 SELECT ${fields} FROM stock_${kind}s h JOIN ${kind}_versions v ON v.${kind}_id=h.id
 LEFT JOIN users u ON u.id=v.actor_id WHERE ${inStockHistory("h.public_id")} AND h.public_id=? AND ${kind === "adjustment" ? "h.code<>CONCAT('DELETED-',h.public_id) AND " : ""}v.revision=${revision ? "?" : "h.revision"}`,
    revision ? [documentId, revision] : [documentId],
  );
  if (!row) throw new ApiError(404, "NOT_FOUND", "Không tìm thấy phiếu.");
  const [lines] = await c.execute<RowDataPacket[]>(
    `
 SELECT l.*,s.public_id itemId,b.on_hand,JSON_UNQUOTE(JSON_EXTRACT(l.field_provenance,'$.rawKey')) rawKey
 FROM ${kind}_line_versions l JOIN sales_items s ON s.id=l.sales_item_id
 LEFT JOIN erp_stock_balances b ON b.sales_item_id=s.id AND b.generation_id=?
 WHERE l.version_id=? ORDER BY l.line_no`,
    [scope.generation, row.id],
  );
  return {
    ...summary(row, kind),
    notes: row.notes ?? "",
    lines: lines.map((l) => ({
      itemId: l.itemId,
      name: l.name_snapshot,
      barcode: l.barcode_snapshot,
      unit: l.unit_snapshot,
      qty: decimal(l.qty),
      onHand: decimal(l.on_hand),
      nonPosting: Number(l.non_posting) === 1,
      rawKey: l.rawKey,
    })),
  };
}

export async function lookupOperation(c: PoolConnection, key: string, now: Date) {
  const { principal } = readScope(c, "stock.view");
  const [[row]] = await c.execute<RowDataPacket[]>(
    `
 SELECT target_type,target_identity,to_revision,tombstone,result_expires_at<=? expired,
 CAST(result AS CHAR) result_json FROM erp_operations op
 WHERE ${inStockHistory("op.target_identity")} AND actor_identity=? AND client_key=? AND state=1
 AND ((target_type=1 AND receipt_id IS NOT NULL) OR (target_type=2 AND adjustment_id IS NOT NULL))`,
    [now, principal.id, key],
  );
  if (!row)
    throw new ApiError(
      404,
      "STOCK_OPERATION_NOT_FOUND",
      "Chưa thấy giao dịch đã ghi. Yêu cầu có thể còn đang xử lý.",
    );
  if (Number(row.tombstone) || Number(row.expired) || !row.result_json)
    throw new ApiError(
      409,
      "OPERATION_RESULT_EXPIRED",
      "Kết quả đã hết hạn. Vui lòng đối soát thủ công.",
    );
  const required = JSON.parse(row.result_json)?.requiredPermissions;
  if (!Array.isArray(required) || !required.length || !required.every((p) => typeof p === "string"))
    throw new ApiError(
      409,
      "OPERATION_AUTHORIZATION_MISSING",
      "Thao tác thiếu bằng chứng quyền đã dùng",
    );
  for (const permission of required) readScope(c, permission);
  return {
    id: row.target_identity,
    revision: Number(row.to_revision),
    kind: Number(row.target_type) === 1 ? "receipt" : "adjustment",
  };
}
