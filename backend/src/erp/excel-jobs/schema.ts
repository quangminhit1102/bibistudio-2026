import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
const checksum = "e32128dd640e04771c2603045e2493d5c9bcb164b966c2ddb9de5b2cca921f45";
const tables = [
  "excel_schema",
  "excel_jobs",
  "excel_requests",
  "excel_parts",
  "excel_rows",
  "excel_keys",
  "excel_errors",
  "excel_receipts",
];
async function countTables(c: PoolConnection) {
  const [rows] = await c.query<RowDataPacket[]>(
    "SELECT ENGINE engine FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN (?)",
    [tables],
  );
  if (rows.some((row) => row.engine !== "InnoDB")) throw new Error("Excel requires InnoDB");
  return rows.length;
}
export async function assertExcelSchema(c: PoolConnection) {
  if ((await countTables(c)) !== tables.length) throw new Error("Missing Excel tables");
  const [rows] = await c.query<RowDataPacket[]>("SELECT version,checksum FROM excel_schema");
  if (rows.length !== 1 || Number(rows[0].version) !== 1 || rows[0].checksum !== checksum)
    throw new Error("Excel migration checksum mismatch");
}
export async function migrateExcel(c: PoolConnection) {
  const sql = await readFile(resolve(__dirname, "../../../excel-migrations/001_jobs.sql"), "utf8");
  if (createHash("sha256").update(sql).digest("hex") !== checksum)
    throw new Error("Excel migration asset checksum mismatch");
  // Partial installs require explicit operator inspection, never bless untracked tables.
  if (!(await countTables(c))) {
    for (const statement of sql.split(";")) if (statement.trim()) await c.query(statement);
    await c.execute("INSERT INTO excel_schema VALUES(1,?)", [checksum]);
  }
  await assertExcelSchema(c);
}
