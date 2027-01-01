import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { erpCustomerScope } from "../customers/scope";
import { positive } from "../sales/contracts";
import { marks } from "../sales/quotes";
import { priceCells } from "../workspace";
import { issue, readGrid } from "./sheet";
import { sheetAliases } from "./write";

// Resolve both ERP codes and the original Excel aliases within the same read snapshot.
async function masters(c: PoolConnection, customer: boolean, values: string[]) {
  const codes = [...new Set(values.filter((v) => v && v.length <= 100))];
  const result = new Map<string, RowDataPacket | null>();
  if (!codes.length) return result;
  const aliases = await sheetAliases(c, customer, codes);
  const all = [...new Set([...codes, ...aliases.map((a) => a.code)])];
  const sql = customer
    ? "SELECT id,code,name,kind,active,deleted_at deleted FROM customers WHERE " +
      erpCustomerScope("customers", false)
    : "SELECT public_id id,code,name,barcode,unit,default_price defaultPrice,CAST(default_revision AS CHAR) defaultRevision,active,deleted_at deleted,archived_at archived FROM sales_items WHERE deleted_at IS NULL AND archived_at IS NULL AND (legacy_identity IS NULL OR legacy_identity NOT LIKE 'history:%')";
  const [rows] = await c.execute<RowDataPacket[]>(
    sql + " AND active=1 AND code IN (" + marks(all) + ")",
    all,
  );
  for (const code of codes) {
    const matches = rows.filter(
      (r) => r.code === code || aliases.some((a) => a.aliasCode === code && a.id === r.id),
    );
    if (matches.length) result.set(code, matches.length === 1 ? matches[0] : null);
  }
  return result;
}

export async function readPrices(bytes: Uint8Array) {
  return readGrid("prices", bytes);
}
export async function previewPrices(
  c: PoolConnection,
  grid: Awaited<ReturnType<typeof readPrices>>,
  onPair?: (key: string, row: (typeof grid.rows)[number]) => void,
) {
  const { rows, errors, sheet } = grid;
  const items = await masters(
    c,
    false,
    rows.map((r) => r.values[0]),
  );
  const buyers = await masters(
    c,
    true,
    rows.map((r) => r.values[1]),
  );
  const seen = new Map<string, number>();
  const drafts: { item: RowDataPacket; customer?: RowDataPacket; price: string }[] = [];
  for (const r of rows) {
    const [sku, code, raw] = r.values;
    const item = items.get(sku),
      customer = code ? buyers.get(code) : undefined;
    const add = (index: number, message: string) => {
      if (!errors.some((e) => e.row === r.row && e.column === grid.headers[index]))
        errors.push(issue("prices", r, index, message));
    };
    if (!item)
      add(
        0,
        item === null ? "Mã trùng nhiều sản phẩm. Dùng mã ERP." : "Nhập mã SKU đang hoạt động.",
      );
    if (code && !customer)
      add(
        1,
        customer === null
          ? "Mã trùng nhiều khách hàng. Dùng mã ERP."
          : "Nhập mã khách đang hoạt động.",
      );
    const price = /^0(?:[.,]0{1,4})?$/.test(raw) ? "0" : raw.toUpperCase().replace(",", ".");
    if (!positive.safeParse(price).success && !(code && (price === "X" || price === "0")))
      add(
        2,
        "Nhập giá dương đến 1 tỷ, tối đa 4 chữ số thập phân. X và 0 chỉ dùng cho khách cụ thể.",
      );
    if (!item || (code && !customer)) continue;
    const key = item.id + ":" + (customer?.id ?? "");
    const first = seen.get(key);
    if (onPair) onPair(key, r);
    else if (first) add(0, "Trùng sản phẩm và khách hàng với dòng " + first + ".");
    else seen.set(key, r.row);
    drafts.push({ item, customer: customer ?? undefined, price });
  }
  errors.sort((a, b) => a.row - b.row);
  if (errors.length)
    return { rows, errors: errors.map((e) => ({ ...e, sheet })), count: rows.length };
  // Bound the customer × SKU lookup even when all 1,000 rows use distinct pairs.
  const cells: RowDataPacket[] = [];
  for (let start = 0; start < drafts.length; start += 50) {
    const chunk = drafts.slice(start, start + 50);
    const pairs = new Set(chunk.map((d) => d.item.id + ":" + d.customer?.id));
    const found = await priceCells(
      c,
      [...new Set(chunk.flatMap((d) => (d.customer ? [d.customer.id] : [])))],
      [...new Set(chunk.map((d) => d.item.id))],
    );
    cells.push(...found.filter((cell) => pairs.has(cell.itemId + ":" + cell.customerId)));
  }
  return {
    count: rows.length,
    errors,
    headers: ["Mã SKU", "Sản phẩm", "Mã khách", "Khách hàng", "Giá mới"],
    rows: rows.map((r, i) => {
      const { item, customer, price } = drafts[i];
      return {
        row: r.row,
        values: [
          r.values[0],
          item.name,
          r.values[1],
          customer?.name ?? "Giá mặc định",
          price === "X" ? "X · Không bán" : price === "0" ? "0 · Dùng mặc định" : price,
        ],
      };
    }),
    drafts: drafts.map((d) => ({
      ...d,
      cell: cells.find((v) => v.itemId === d.item.id && v.customerId === d.customer?.id),
    })),
  };
}
