import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { ApiError } from "../http/errors";

// Period 000000 is outside the monthly document namespace. Type 0 is PMH.
// Reserve inside the same transaction as the insert, after replay checks.
export async function reserveMasterCodes(
  c: PoolConnection,
  prefix: "KH" | "SP",
  sourceCodes: readonly string[] = [""],
  excluded: readonly string[] = [],
) {
  const count = sourceCodes.length;
  if (!count) return [];
  const customer = prefix === "KH";
  const type = customer ? 1 : 2;
  const table = customer ? "customers" : "sales_items";
  await c.execute(
    "INSERT INTO erp_sequences(document_type,period,next_value) VALUES(?,'000000',1) ON DUPLICATE KEY UPDATE next_value=next_value",
    [type],
  );
  const [[row]] = await c.execute<RowDataPacket[]>(
    "SELECT CAST(next_value AS CHAR) n FROM erp_sequences WHERE document_type=? AND period='000000' FOR UPDATE",
    [type],
  );
  let n = BigInt(row.n);
  if (n === 1n) {
    // Do not interpret old zero-padded codes or eight-digit GUID fragments as counters.
    const [[legacy]] = await c.execute<RowDataPacket[]>(
      `SELECT CAST(MAX(CAST(SUBSTRING(code,4) AS UNSIGNED)) AS CHAR) lastCode FROM ${table} WHERE code REGEXP ?`,
      ["^" + prefix + "-[1-9][0-9]{0,6}$"],
    );
    if (legacy.lastCode) n = BigInt(legacy.lastCode) + 1n;
  }
  // Existing aliases belong to other records. Current sheet keys can own
  // their matching number, but must never redirect another row's lookup.
  const blocked = new Set(excluded.map((code) => code.toUpperCase()));
  const owners = new Map<string, number>();
  sourceCodes.forEach((raw, index) => {
    const key = raw.toUpperCase();
    if (!key.startsWith(prefix + "-")) return;
    if (owners.has(key)) blocked.add(key);
    else owners.set(key, index);
  });
  const foreign = customer ? "customer_id" : "sales_item_id";
  const identity = customer ? "id" : "public_id";
  const [aliases] = await c.execute<RowDataPacket[]>(
    `SELECT JSON_UNQUOTE(JSON_EXTRACT(v.after_snapshot,'$.sheetCode')) aliasCode
 FROM erp_master_versions v JOIN ${table} m ON m.id=v.${foreign} AND m.${identity}=v.entity_identity
 WHERE v.entity_type=? AND v.revision=1 HAVING aliasCode REGEXP ?`,
    [type - 1, "^" + prefix + "-[1-9][0-9]*$"],
  );
  for (const r of aliases) blocked.add(r.aliasCode.toUpperCase());
  const codes: string[] = [];
  while (codes.length < count) {
    const candidates: string[] = [];
    const size = Math.min(500, count - codes.length);
    while (candidates.length < size) {
      if (n >= 18446744073709551615n)
        throw new ApiError(409, "CODE_LIMIT", "Đã hết dãy số cấp mã.");
      const code = prefix + "-" + n++;
      if (!blocked.has(code)) candidates.push(code);
    }
    const [taken] = await c.query<RowDataPacket[]>(
      `SELECT code FROM ${table} WHERE code IN (?) FOR UPDATE`,
      [candidates],
    );
    const used = new Set(taken.map((r) => r.code));
    codes.push(...candidates.filter((code) => !used.has(code)));
  }
  await c.execute(
    "UPDATE erp_sequences SET next_value=? WHERE document_type=? AND period='000000'",
    [n.toString(), type],
  );
  // Match across the whole batch before filling unmatched rows in input
  // order. Never advance to a high source number outside the allocated range.
  const assigned = new Array<string>(count);
  const remaining: string[] = [];
  for (const code of codes) {
    const owner = owners.get(code);
    if (owner === undefined) remaining.push(code);
    else assigned[owner] = code;
  }
  let next = 0;
  return sourceCodes.map((_, i) => assigned[i] ?? remaining[next++]);
}
