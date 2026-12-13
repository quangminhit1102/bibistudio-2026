import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { Id, Decimal } from "../contracts";
import { badRead, onlyKeys, readScope, staleRead } from "./context";
export async function readMonthly(
  c: PoolConnection,
  input: { basis: "customer" | "product"; from: string; to: string },
): Promise<{ key: Id; month: string; amount: Decimal; qty: Decimal | null }[]> {
  const scope = readScope(c, "reports.view");
  onlyKeys(input, ["basis", "from", "to"]);
  if (
    !["customer", "product"].includes(input.basis) ||
    !/^\d{4}-\d\d-01$/.test(input.from) ||
    !/^\d{4}-\d\d-01$/.test(input.to) ||
    input.from >= input.to
  )
    throw badRead();
  const start = new Date(input.from),
    end = new Date(input.to);
  if (
    !Number.isFinite(+start) ||
    !Number.isFinite(+end) ||
    start.toISOString().slice(0, 10) !== input.from ||
    end.toISOString().slice(0, 10) !== input.to ||
    end.getUTCFullYear() * 12 +
      end.getUTCMonth() -
      start.getUTCFullYear() * 12 -
      start.getUTCMonth() >
      60
  )
    throw badRead();
  const customer = input.basis === "customer",
    select = customer
      ? "SELECT customer_id entityKey,month_start month,customer_subtotal amount,NULL qty FROM erp_customer_month"
      : "SELECT CAST(report_key_id AS CHAR) entityKey,month_start month,line_subtotal amount,qty FROM erp_product_month";
  const months: string[] = [];
  for (const month = new Date(start); month < end; month.setUTCMonth(month.getUTCMonth() + 1))
    months.push(month.toISOString().slice(0, 10));
  const [rows] = await c.execute<RowDataPacket[]>(
    months.map(() => `${select} WHERE generation_id=? AND month_start=?`).join(" UNION ALL "),
    months.flatMap((month) => [scope.generation, month]),
  );
  const publicKeys = new Map<string, Id>();
  if (!customer) {
    const ids = [...new Set(rows.map(({ entityKey }) => String(entityKey)))];
    for (let n = 0; n < ids.length; n += 500) {
      const batch = ids.slice(n, n + 500);
      const [keys] = await c.execute<RowDataPacket[]>(
        `SELECT CAST(requested.id AS CHAR) internalId,
           (SELECT k.public_id FROM erp_report_keys k WHERE k.id=requested.id) publicId
         FROM JSON_TABLE(?, '$[*]' COLUMNS(id BIGINT UNSIGNED PATH '$')) requested`,
        [JSON.stringify(batch)],
      );
      for (const key of keys) publicKeys.set(key.internalId, key.publicId);
    }
    for (const row of rows) {
      const publicId = publicKeys.get(row.entityKey);
      if (!publicId) throw staleRead();
      row.entityKey = publicId;
    }
  }
  rows.sort(
    (a, b) =>
      String(a.month).localeCompare(String(b.month)) ||
      String(a.entityKey).localeCompare(String(b.entityKey)),
  );
  return rows.map((r) => ({
    key: r.entityKey as Id,
    month: r.month,
    amount: String(r.amount),
    qty: r.qty === null ? null : String(r.qty),
  }));
}
