import { createHmac, timingSafeEqual } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { BusinessId, InternalId } from "../contracts";
import { resolvePrices } from "../pricing";
import { erpCustomerScope } from "../customers/scope";
import { ApiError } from "../../http/errors";

export const missing = () =>
  new ApiError(404, "MASTER_NOT_FOUND", "Không tìm thấy khách hàng hoặc sản phẩm đang hoạt động.");
export const invalid = () =>
  new ApiError(400, "INVALID_SALE", "Dữ liệu dòng hoặc báo giá không hợp lệ.");
export const marks = (values: unknown[]) => values.map(() => "?").join(",");
export type Quote = {
  customerId: string;
  customerRevision: number;
  itemId: string;
  itemRevision: string;
  price: string;
  source: "custom" | "default";
  defaultRevision: number;
  cellGeneration: number;
};
export type Proof = { secret: string; actor: string };
function mac({ secret, actor }: Proof, body: string) {
  return createHmac("sha256", secret)
    .update("sales-quote/v1:" + actor + ":" + body)
    .digest("base64url");
}
export function sign(proof: Proof, quote: Quote) {
  const body = Buffer.from(JSON.stringify(quote)).toString("base64url");
  return body + "." + mac(proof, body);
}
export function verify(proof: Proof, token: string, itemId: string): Quote {
  const [body, sig] = token.split(".");
  if (
    !/^[\w-]+\.[\w-]{43}$/.test(token) ||
    !timingSafeEqual(Buffer.from(sig), Buffer.from(mac(proof, body)))
  )
    throw invalid();
  const quote = JSON.parse(Buffer.from(body, "base64url").toString()) as Quote;
  if (quote.itemId !== itemId) throw invalid();
  return quote;
}
export async function customers(c: PoolConnection, ids: string[], write: boolean) {
  if (!ids.length) return new Map<string, RowDataPacket>();
  const [rows] = await c.execute<RowDataPacket[]>(
    `SELECT id,name,code,kind,address,vat_enabled,vat_rate,revision FROM customers WHERE ${erpCustomerScope("customers", false)} AND active=1 AND id IN (${marks(ids)}) ORDER BY id ${write ? "LOCK IN SHARE MODE" : ""}`,
    ids,
  );
  return new Map(rows.map((r) => [r.id, r]));
}
export async function items(c: PoolConnection, ids: string[], write: boolean) {
  if (!ids.length) return new Map<string, RowDataPacket>();
  const [rows] = await c.execute<RowDataPacket[]>(
    `SELECT *,(SELECT JSON_UNQUOTE(JSON_EXTRACT(m.after_snapshot,'$.itemType')) FROM erp_master_versions m WHERE m.sales_item_id=sales_items.id AND JSON_EXTRACT(m.after_snapshot,'$.itemType') IS NOT NULL ORDER BY m.revision DESC LIMIT 1) itemType FROM sales_items WHERE public_id IN (${marks(ids)}) ORDER BY id ${write ? "FOR UPDATE" : ""}`,
    ids,
  );
  if (rows.length !== ids.length) throw missing();
  return new Map(rows.map((r) => [r.public_id, r]));
}
export function active(item: RowDataPacket) {
  if (Number(item.active) !== 1 || item.archived_at || item.deleted_at) throw missing();
}
export async function quotes(
  c: PoolConnection,
  customer: RowDataPacket,
  products: RowDataPacket[],
) {
  if (!customer) throw missing();
  products.forEach(active);
  const requested = products;
  products = [...new Map(products.map((p) => [p.id, p])).values()];
  const result: (Quote | (Omit<Quote, "price" | "source"> & { source: "manual"; price: null }))[] =
    [];
  for (let i = 0; i < products.length; i += 100) {
    const part = products.slice(i, i + 100);
    const prices = await resolvePrices(
      c,
      customer.id as BusinessId,
      part.map((p) => String(p.id) as InternalId),
    );
    prices.forEach(({ salesItemId: _, ...price }, j) =>
      result.push({
        ...price,
        customerId: customer.id,
        customerRevision: customer.revision,
        itemId: part[j].public_id,
        itemRevision: String(part[j].revision),
      }),
    );
  }
  const byItem = new Map(result.map((q) => [q.itemId, q]));
  return requested.map((p) => byItem.get(p.public_id)!);
}
