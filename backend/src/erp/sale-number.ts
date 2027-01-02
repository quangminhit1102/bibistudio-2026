import type { PoolConnection, RowDataPacket } from "mysql2/promise";

// 000000 is outside all calendar months. This row survives document deletion.
// Caller holds an ERP transaction. The counter and inserts commit together.
export async function reserveSaleCodes(c: PoolConnection, count: number) {
  if (!Number.isSafeInteger(count) || count < 1) throw new RangeError("Invalid sale count");
  // Take an exclusive lock immediately. INSERT IGNORE can deadlock when competing readers upgrade to FOR UPDATE.
  await c.execute(
    "INSERT INTO erp_sequences(document_type,period,next_value) VALUES(0,'000000',1) ON DUPLICATE KEY UPDATE next_value=next_value",
  );
  const [[row]] = await c.execute<RowDataPacket[]>(
    "SELECT CAST(next_value AS CHAR) n FROM erp_sequences WHERE document_type=0 AND period='000000' FOR UPDATE",
  );
  let n = BigInt(row.n);
  const codes: string[] = [];
  while (codes.length < count) {
    const candidates = Array.from(
      { length: Math.min(500, count - codes.length) },
      () => "PMH-" + n++,
    );
    const [taken] = await c.query<RowDataPacket[]>(
      "SELECT code FROM sales_orders WHERE code IN (?) FOR UPDATE",
      [candidates],
    );
    const used = new Set(taken.map((r) => r.code.toUpperCase()));
    codes.push(...candidates.filter((code) => !used.has(code)));
  }
  const advance = () =>
    c.execute("UPDATE erp_sequences SET next_value=? WHERE document_type=0 AND period='000000'", [
      n.toString(),
    ]);
  return { codes, code: codes[0], advance };
}
