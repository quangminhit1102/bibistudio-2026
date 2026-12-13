import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { Id, Decimal } from "../contracts";
import { badRead, onlyKeys, readScope } from "./context";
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
    table = customer ? "erp_customer_month" : "erp_product_month",
    identity = customer ? "customer_id" : "report_key_id";
  const months: string[] = [];
  for (const month = new Date(start); month < end; month.setUTCMonth(month.getUTCMonth() + 1))
    months.push(month.toISOString().slice(0, 10));
  const [rows] = await c.execute<RowDataPacket[]>(
    months
      .map(
        () =>
          `SELECT CAST(${identity} AS CHAR) entityKey,month_start month,${customer ? "customer_subtotal" : "line_subtotal"} amount,${customer ? "NULL" : "qty"} qty FROM ${table} WHERE generation_id=? AND month_start=?`,
      )
      .join(" UNION ALL "),
    months.flatMap((month) => [scope.generation, month]),
  );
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
