import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { Id, Decimal } from "../contracts";
import { badRead, onlyKeys, readScope, staleRead } from "./context";
type Result = { key: Id; month: string; amount: Decimal; qty: Decimal | null };
const inFlight = new WeakMap<object, Map<string, Promise<Result[]>>>();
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
  // Join overlapping reads only after each caller has authorized its own snapshot.
  let reports = inFlight.get(scope.pool);
  if (!reports) inFlight.set(scope.pool, (reports = new Map()));
  const key = JSON.stringify([
    scope.principal.id,
    scope.generation,
    scope.publication,
    scope.revision,
    input.basis,
    input.from,
    input.to,
  ]);
  const pending = reports.get(key);
  if (pending) return (await pending).map((row) => ({ ...row }));
  const result = load();
  reports.set(key, result);
  try {
    return await result;
  } finally {
    reports.delete(key);
  }
  async function load() {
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
    // A key can occur in up to 60 months. Sort the distinct keys once, then
    // append to each month in that order within the same read snapshot.
    const groups = new Map<string, RowDataPacket[]>();
    for (const row of rows) {
      const group = groups.get(row.entityKey);
      if (group) group.push(row);
      else groups.set(row.entityKey, [row]);
    }
    const ordered: { key: Id; group: RowDataPacket[] }[] = [];
    if (customer) {
      for (const [key, group] of groups) ordered.push({ key: key as Id, group });
    } else {
      const ids = [...groups.keys()];
      for (let n = 0; n < ids.length; n += 500) {
        const batch = ids.slice(n, n + 500);
        const [keys] = await c.execute<RowDataPacket[]>(
          `SELECT CAST(requested.id AS CHAR) internalId,
           (SELECT k.public_id FROM erp_report_keys k WHERE k.id=requested.id) publicId
         FROM JSON_TABLE(?, '$[*]' COLUMNS(id BIGINT UNSIGNED PATH '$')) requested`,
          [JSON.stringify(batch)],
        );
        const publicKeys = new Map(keys.map((k) => [k.internalId, k.publicId]));
        for (const id of batch) {
          const key = publicKeys.get(id);
          if (!key) throw staleRead();
          ordered.push({ key, group: groups.get(id)! });
        }
      }
    }
    ordered.sort((a, b) => a.key.localeCompare(b.key));

    const buckets = new Map(months.map((month) => [month, [] as Result[]]));
    for (const { key, group } of ordered) {
      for (const row of group) {
        const bucket = buckets.get(row.month);
        if (!bucket) throw staleRead();
        bucket.push({
          key,
          month: row.month,
          amount: String(row.amount),
          qty: row.qty === null ? null : String(row.qty),
        });
      }
    }
    const result: Result[] = [];
    for (const bucket of buckets.values()) for (const row of bucket) result.push(row);
    return result;
  }
}
