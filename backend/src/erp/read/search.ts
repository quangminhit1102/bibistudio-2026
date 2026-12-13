import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { Id, Decimal } from "../contracts";
import { normalizeSearchName } from "../pricing";
import { badRead, onlyKeys, readScope } from "./context";
export async function searchSkus(
  c: PoolConnection,
  input: { barcode?: string; prefix?: string; limit: number },
): Promise<
  { id: Id; barcode: string | null; name: string; defaultPrice: Decimal; stock: Decimal }[]
> {
  const scope = readScope(c, "sales_items.view");
  onlyKeys(input, ["barcode", "prefix", "limit"]);
  if (
    !Number.isInteger(input.limit) ||
    input.limit < 1 ||
    input.limit > 50 ||
    (input.barcode === undefined) === (input.prefix === undefined)
  )
    throw badRead();
  let where: string, values: string[], order: Map<string, number> | undefined;
  if (input.barcode !== undefined) {
    if (
      typeof input.barcode !== "string" ||
      !input.barcode ||
      Array.from(input.barcode).length > 128
    )
      throw badRead();
    where = "s.barcode=? AND BINARY s.barcode=BINARY ?";
    values = [input.barcode, input.barcode];
  } else {
    if (typeof input.prefix !== "string") throw badRead();
    const prefix = normalizeSearchName(input.prefix);
    if (Array.from(prefix).length < 2 || Array.from(prefix).length > 191) throw badRead();
    where = "s.name_search LIKE ? ESCAPE '='";
    values = [prefix.replace(/[=%_]/g, "=$&") + "%"];
    const [candidates] = await c.execute<RowDataPacket[]>(
      `SELECT CAST(s.id AS CHAR) stockId FROM sales_items s WHERE s.active=1 AND ${where} AND (SELECT COUNT(*) FROM sales_items live WHERE live.id=s.id AND live.archived_at IS NULL AND live.deleted_at IS NULL)=1 ORDER BY s.name_search,s.id LIMIT ?`,
      [...values, input.limit],
    );
    if (!candidates.length) return [];
    values = candidates.map((r) => String(r.stockId));
    order = new Map(values.map((id, i) => [id, i]));
    where = `s.id IN (${values.map(() => "?").join(",")})`;
  }
  const [rows] = await c.execute<RowDataPacket[]>(
    `SELECT CAST(s.id AS CHAR) stockId,s.public_id id,s.barcode,s.name,s.default_price defaultPrice,COALESCE(b.on_hand,0) stock FROM sales_items s LEFT JOIN erp_stock_balances b ON b.generation_id=? AND b.sales_item_id=s.id WHERE s.active=1 AND ${where} AND COALESCE(s.archived_at,s.deleted_at) IS NULL LIMIT ?`,
    [scope.generation, ...values, input.limit],
  );
  if (order) rows.sort((a, b) => order!.get(a.stockId)! - order!.get(b.stockId)!);
  return rows.map((r) => ({
    id: r.id as Id,
    barcode: r.barcode,
    name: r.name,
    defaultPrice: String(r.defaultPrice),
    stock: String(r.stock),
  }));
}
