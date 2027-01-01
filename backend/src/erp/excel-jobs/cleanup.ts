import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { rm } from "node:fs/promises";
import { jobDirectory } from "./parts";
import { transaction } from "./store";
const eligible =
  "cleaned=0 AND expires_at<=UTC_TIMESTAMP(3) AND state NOT IN ('writing','committing') AND (lease_until IS NULL OR lease_until<=UTC_TIMESTAMP(3))";
export async function cleanupJobs(c: PoolConnection) {
  const [rows] = await c.query<RowDataPacket[]>(
    "SELECT id FROM excel_jobs WHERE " + eligible + " ORDER BY expires_at LIMIT 10",
  );
  for (const { id } of rows) {
    await transaction(c, async () => {
      const [[job]] = await c.execute<RowDataPacket[]>(
        "SELECT id FROM excel_jobs WHERE id=? AND " + eligible + " FOR UPDATE SKIP LOCKED",
        [id],
      );
      if (!job) return;
      await rm(await jobDirectory(id), { recursive: true, force: true });
      for (const table of ["excel_parts", "excel_errors", "excel_keys", "excel_rows"]) {
        const [deleted] = await c.execute<ResultSetHeader>(
          "DELETE FROM " + table + " WHERE job_id=? LIMIT 1000",
          [id],
        );
        if (deleted.affectedRows === 1000) return;
      }
      await c.execute(
        "UPDATE excel_jobs SET state=IF(state='committed',state,'expired'),target=NULL,grid_meta=NULL,summary=NULL,cleaned=1,version=version+1 WHERE id=?",
        [id],
      );
    });
  }
}
