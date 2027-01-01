import type { PoolConnection } from "mysql2/promise";
type Value = string | number | Date | null;
// Use bound values and cap both packet size and parameter count.
export async function insertRows(c: PoolConnection, prefix: string, rows: Value[][], suffix = "") {
  let start = 0;
  while (start < rows.length) {
    let end = start,
      size = 0;
    while (end < rows.length && end - start < 200) {
      const bytes = Buffer.byteLength(JSON.stringify(rows[end]));
      if (end > start && size + bytes > 524288) break;
      size += bytes;
      end++;
    }
    const part = rows.slice(start, end);
    await c.execute(
      prefix +
        " VALUES " +
        part.map((row) => "(" + row.map(() => "?").join(",") + ")").join(",") +
        suffix,
      part.flat(),
    );
    start = end;
  }
}
