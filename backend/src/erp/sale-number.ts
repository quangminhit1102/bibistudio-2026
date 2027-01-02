import type { PoolConnection, RowDataPacket } from "mysql2/promise";

// 000000 is outside all calendar months. This row survives document deletion.
// Caller holds an ERP transaction. The counter and inserts commit together.
export async function reserveSaleCodes(
  c: PoolConnection,
  count: number,
  excluded: ReadonlySet<string> = new Set(),
) {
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
    codes.push(...candidates.filter((code) => !used.has(code) && !excluded.has(code)));
  }
  const advance = () =>
    c.execute("UPDATE erp_sequences SET next_value=? WHERE document_type=0 AND period='000000'", [
      n.toString(),
    ]);
  return { codes, code: codes[0], advance };
}

// Both workbook writers hold the ERP write lock. Look ahead under the same
// sequence lock before chunking, but let each existing writer advance the
// counter only when it actually inserts. External group IDs never set the counter.
export async function orderSaleDrafts<T extends { group: string }>(
  c: PoolConnection,
  drafts: readonly T[],
  excluded?: ReadonlySet<string>,
): Promise<readonly T[]> {
  if (drafts.length < 2 || !drafts.some((d) => /^PMH-[1-9][0-9]*$/.test(d.group))) return drafts;
  const { codes } = await reserveSaleCodes(c, drafts.length, excluded);
  const available = new Set(codes);
  const owners = new Map<string, T>();
  const unmatched: T[] = [];
  for (const draft of drafts) {
    if (available.has(draft.group) && !owners.has(draft.group)) owners.set(draft.group, draft);
    else unmatched.push(draft);
  }
  let index = 0;
  return codes.map((code) => owners.get(code) ?? unmatched[index++]);
}
