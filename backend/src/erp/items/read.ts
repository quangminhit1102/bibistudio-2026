import { codeSort } from "../code-sort";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { z } from "zod/v4";
import { validate } from "../../http/validation";
import { ApiError } from "../../http/errors";
import { readScope } from "../read/context";
import { normalizeSearchName } from "../pricing";

const state =
  "CASE WHEN deleted_at IS NOT NULL THEN 'deleted' WHEN active=1 AND archived_at IS NULL THEN 'active' ELSE 'inactive' END";
const columns = {
  code: codeSort("SP"),
  name: "name_search",
  unit: "unit",
  barcode: "barcode",
  defaultPrice: "default_price",
  state,
};
const offset = z.coerce.number().int().min(0).max(10000000);
const filters = z.strictObject({
  q: z.string().trim().max(255).default(""),
  status: z.enum(["all", "active", "inactive", "deleted", "hidden"]).default("all"),
  sort: z.enum(["code", "name", "unit", "barcode", "defaultPrice", "state"]).default("name"),
  direction: z.enum(["asc", "desc"]).default("asc"),
  page: z.coerce.number().int().positive().max(1000001).default(1),
  pageSize: z.coerce
    .number()
    .pipe(z.union([z.literal(10), z.literal(20), z.literal(50)]))
    .default(50),
  export: z.literal("1").optional(),
  // Legacy workspace offsets.
  row: offset.optional(),
  column: offset.optional(),
  customer: z.string().max(100).optional(),
});
const pattern = (value: string) => "%" + value.replace(/[=%_]/g, "=$&") + "%";
export async function listItems(c: PoolConnection, raw: unknown) {
  const { principal } = readScope(c, "sales_items.view");
  const input = validate(filters, raw);
  if (input.export) readScope(c, "sales_items.export");
  const { q, status, pageSize, page, direction, sort } = input;
  const where: string[] = ["(legacy_identity IS NULL OR legacy_identity NOT LIKE 'history:%')"],
    params: string[] = [];
  if (status === "deleted" && !principal.fullAccess)
    throw new ApiError(403, "FORBIDDEN", "Chỉ quản trị viên được xem thùng rác.");
  if (status !== "deleted") where.push("deleted_at IS NULL");
  if (status === "hidden") where.push("(" + state + ")<>'active'");
  else if (status !== "all") {
    where.push("(" + state + ")=?");
    params.push(status);
  }
  if (q) {
    const normalized = normalizeSearchName(q);
    where.push(
      "(LOWER(CONCAT_WS(' ',code,name,barcode)) LIKE LOWER(?) ESCAPE '='" +
        (normalized ? " OR name_search LIKE ? ESCAPE '='" : "") +
        ")",
    );
    params.push(pattern(q));
    if (normalized) params.push(pattern(normalized));
  }
  const from = " FROM sales_items" + (where.length ? " WHERE " + where.join(" AND ") : "");
  const [[count]] = await c.execute<RowDataPacket[]>("SELECT COUNT(*) total" + from, params);
  const total = Number(count.total);
  if (input.export && total > 10000)
    throw new ApiError(400, "ITEM_EXPORT_LIMIT", "Lọc còn tối đa 10.000 sản phẩm để xuất CSV.");
  const start = input.export ? 0 : (input.row ?? (page - 1) * pageSize);
  const [items] = await c.execute<RowDataPacket[]>(
    `SELECT public_id id,code,name,barcode,unit,(SELECT JSON_UNQUOTE(JSON_EXTRACT(m.after_snapshot,'$.itemType')) FROM erp_master_versions m WHERE m.sales_item_id=sales_items.id AND JSON_EXTRACT(m.after_snapshot,'$.itemType') IS NOT NULL ORDER BY m.revision DESC LIMIT 1) itemType,default_price defaultPrice,CAST(default_revision AS CHAR) defaultRevision,active,archived_at archived,deleted_at deleted,CAST(revision AS CHAR) revision,${state} state
 ${from} ORDER BY ${columns[sort]} ${direction},id LIMIT ${input.export ? 10000 : pageSize} OFFSET ${start}`,
    params,
  );
  return { items, total, moreItems: start + items.length < total };
}
