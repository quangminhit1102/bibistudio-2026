import { z } from "zod";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { validate } from "../http/validation";
import { views } from "./workspace";
import { erpCustomerScope } from "./customers/scope";
import { readScope } from "./read/context";
import { marks } from "./sales/quotes";
import { manualJoin } from "./pricing";
import { sheetAliases } from "./sheet-import/write";
const code = z.string().min(1).max(100);
const input = z.strictObject({
  rows: z
    .array(z.strictObject({ sku: code, customer: code.or(z.literal("")) }))
    .min(1)
    .max(250),
});
export async function priceLookup(c: PoolConnection, raw: unknown) {
  for (const p of views.prices) readScope(c, p);
  const { rows } = validate(input, raw);
  async function lookup(customer: boolean) {
    const codes = [...new Set(rows.map((r) => (customer ? r.customer : r.sku)).filter(Boolean))];
    if (!codes.length) return [];
    const aliases = await sheetAliases(c, customer, codes);
    const requested = [...new Set([...codes, ...aliases.map((a) => String(a.code))])];
    const [records] = await c.execute<RowDataPacket[]>(
      customer
        ? `SELECT id,code,name,kind,active,deleted_at deleted FROM customers WHERE ${erpCustomerScope("customers", false)} AND active=1 AND code IN (${marks(requested)})`
        : `SELECT public_id id,code,name,active,barcode,unit,deleted_at deleted,default_price defaultPrice,CAST(default_revision AS CHAR) defaultRevision FROM sales_items WHERE active=1 AND archived_at IS NULL AND deleted_at IS NULL AND (legacy_identity IS NULL OR legacy_identity NOT LIKE 'history:%') AND code IN (${marks(requested)})`,
      requested,
    );
    return codes.flatMap((source) => {
      const ids = new Set(aliases.filter((a) => a.aliasCode === source).map((a) => a.id));
      const matches = records.filter((r) => r.code === source || ids.has(r.id));
      return matches.length === 1 ? [{ ...matches[0], source, id: String(matches[0].id) }] : [];
    });
  }
  const items = await lookup(false),
    customers = await lookup(true);
  const pairs = rows.flatMap((r) => {
    const item = items.find((x) => x.source === r.sku),
      buyer = customers.find((x) => x.source === r.customer);
    return item && buyer ? [[buyer.id, item.id]] : [];
  });
  const cells = pairs.length
    ? (
        await c.execute<RowDataPacket[]>(
          `SELECT pc.customer_id customerId,s.public_id itemId,CAST(pc.generation AS CHAR) generation,CASE WHEN manual.id IS NOT NULL THEN 'X' ELSE CAST(v.price AS CHAR) END price FROM price_cells pc JOIN sales_items s ON s.id=pc.sales_item_id ${manualJoin} LEFT JOIN customer_prices v ON v.customer_id=pc.customer_id AND v.sales_item_id=pc.sales_item_id WHERE (pc.customer_id,s.public_id) IN (${pairs.map(() => "(?,?)")})`,
          pairs.flat(),
        )
      )[0]
    : [];
  return { items, customers, cells };
}
