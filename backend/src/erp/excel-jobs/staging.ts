import { createHash, randomBytes } from "node:crypto";
import { buffer } from "node:stream/consumers";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { ApiError } from "../../http/errors";
import type { AuthPrincipal } from "../../auth/service";
import type { EngineContext } from "../contracts";
import { readScope, withErpRead } from "../read/context";
import type { Row, Issue } from "../sheet-import/sheet";
import { getJob, claim, assertLease, type Job, type Lease } from "./store";
import { openWorkbook } from "./parts";
import { rights, allow } from "./policy";
import { readJob, type Grid } from "./reader";
import { checkJob } from "./validate";
import { readStock, checkStock, validateStockTarget } from "./stock";
type Problem = Issue & { relatedRow?: number };
const invalid = () =>
  new ApiError(409, "EXCEL_JOB_CHANGED", "Phiên nhập đã thay đổi. Vui lòng kiểm tra lại.");
export async function loadGrid(c: PoolConnection, job: Job): Promise<Grid> {
  const [[meta]] = await c.execute<RowDataPacket[]>("SELECT grid_meta FROM excel_jobs WHERE id=?", [
    job.id,
  ]);
  const data = JSON.parse(meta.grid_meta);
  const rows: Row[] = [];
  const errors: Problem[] = [];
  while (rows.length < job.total) {
    const [part] = await c.execute<RowDataPacket[]>(
      "SELECT payload FROM excel_rows WHERE job_id=? AND seq>=? ORDER BY seq LIMIT 500",
      [job.id, rows.length],
    );
    if (!part.length) throw invalid();
    for (const r of part) {
      const { row, values, issues } = JSON.parse(r.payload);
      rows.push({ row, values });
      if (issues) errors.push(...issues);
    }
  }
  if (rows.length !== job.total || data.hash !== job.sha256) throw invalid();
  return { ...data, rows, errors };
}
async function locked(c: PoolConnection, lease: Lease, fn: () => Promise<void>) {
  await c.beginTransaction();
  try {
    await assertLease(c, lease);
    await fn();
    await c.commit();
  } catch (e) {
    await c.rollback();
    throw e;
  }
}
async function stage(c: PoolConnection, job: Job, lease: Lease, grid: Grid) {
  const { rows, errors, ...meta } = grid;
  const byRow = new Map<number, Problem[]>();
  for (const e of errors) {
    const found = byRow.get(e.row) ?? [];
    found.push(e);
    byRow.set(e.row, found);
  }
  const resume = job.total === rows.length && job.checked > 0;
  allow(job.kind, rows.length);
  if (!rows.length) throw new ApiError(400, "EMPTY_SHEET", "Tệp không có dòng dữ liệu.");
  if (!resume)
    // A new validation generation replaces temporary data only. A stale worker cannot publish it.
    await locked(c, lease, async () => {
      await c.execute("DELETE FROM excel_errors WHERE job_id=?", [job.id]);
      await c.execute("DELETE FROM excel_rows WHERE job_id=?", [job.id]);
      await c.execute(
        "UPDATE excel_jobs SET grid_meta=?,total=?,checked=0,error_rows=0,error_count=0,summary=NULL,preview_version=NULL WHERE id=?",
        [JSON.stringify(meta), rows.length, job.id],
      );
    });
  for (let i = resume ? job.checked : 0; i < rows.length; i += 500) {
    const values = rows
      .slice(i, i + 500)
      .map((r, j) => [
        job.id,
        grid.sheet,
        r.row,
        i + j,
        JSON.stringify({ ...r, issues: byRow.get(r.row) }),
      ]);
    await locked(c, lease, async () => {
      await insertBounded(
        c,
        "INSERT INTO excel_rows(job_id,sheet,row_num,seq,payload) VALUES ?",
        values,
      );
      await c.execute(
        "UPDATE excel_jobs SET checked=?,lease_until=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 120 SECOND) WHERE id=?",
        [i + values.length, job.id],
      );
    });
  }
}
async function saveErrors(c: PoolConnection, lease: Lease, errors: Problem[]) {
  for (let i = 0; i < errors.length; i += 500) {
    const values = errors
      .slice(i, i + 500)
      .map((e) => [lease.id, e.sheet, e.row, e.column, e.value, e.message, e.relatedRow ?? null]);
    await locked(c, lease, async () => {
      await insertBounded(
        c,
        "INSERT INTO excel_errors(job_id,sheet,row_num,column_name,cell_value,reason,related_row) VALUES ?",
        values,
      );
    });
  }
}
export async function validateNext(
  ctx: EngineContext,
  actor: AuthPrincipal,
  job: Job,
  secret: string,
  company: string,
) {
  if (job.state === "committed") return job;
  if (!["uploaded", "validating", "ready", "invalid", "stale"].includes(job.state)) throw invalid();
  const pool = ctx.writerPool ?? ctx.pool;
  let c = await pool.getConnection();
  let owned = true;
  try {
    const lease = await claim(c, job.id, job.version);
    try {
      if (!job.total || job.checked !== job.total) {
        const bytes = await buffer(await openWorkbook(job));
        if (
          bytes.length !== job.size ||
          createHash("sha256").update(bytes).digest("hex") !== job.sha256
        )
          throw invalid();
        const grid = job.kind === "stock" ? await readStock(bytes) : await readJob(job.kind, bytes);
        await stage(c, job, lease, grid);
        await locked(c, lease, async () => {
          await c.execute("UPDATE excel_jobs SET lease_until=NULL WHERE id=?", [job.id]);
        });
        return await getJob(c, job.id, job.actor);
      }
      const grid = await loadGrid(c, job);
      c.release();
      owned = false;
      const { revision, summary, errors } = await withErpRead(ctx, actor, secret, async (read) => {
        const permissions = rights(job);
        for (const p of permissions) readScope(read, p);
        const { principal, revision } = readScope(read, permissions[0]);
        const checked =
          job.kind === "stock"
            ? await checkStock(read, grid, validateStockTarget(job.target))
            : await checkJob(read, job.kind, grid, principal, {
                actor: principal.id,
                secret,
                company,
              });
        return {
          revision,
          errors: checked.errors,
          summary: {
            headers: grid.headers,
            sheet: grid.sheet,
            changed: checked.changed,
            unchanged: "unchanged" in checked ? checked.unchanged : 0,
            documents: "documents" in checked ? checked.documents : undefined,
          },
        };
      });
      c = await pool.getConnection();
      owned = true;
      await locked(c, lease, async () => {
        await c.execute("DELETE FROM excel_errors WHERE job_id=?", [job.id]);
      });
      await saveErrors(c, lease, errors);
      const preview = errors.length ? null : randomBytes(32).toString("hex");
      await locked(c, lease, async () => {
        const [[control]] = await c.query<RowDataPacket[]>(
          "SELECT CAST(data_revision AS CHAR) revision FROM erp_aggregate_control WHERE id=1",
        );
        if (control.revision !== revision) throw invalid();
        await c.execute(
          "UPDATE excel_jobs SET state=?,revision=?,preview_version=?,summary=?,error_rows=?,error_count=?,lease_until=NULL,expires_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 24 HOUR) WHERE id=?",
          [
            errors.length ? "invalid" : "ready",
            revision,
            preview,
            JSON.stringify(summary),
            new Set(errors.map((e) => e.row)).size,
            errors.length,
            job.id,
          ],
        );
      });
      return await getJob(c, job.id, job.actor);
    } catch (e) {
      await (owned ? c : pool).execute(
        "UPDATE excel_jobs SET state='stale',preview_version=NULL,lease_until=NULL WHERE id=? AND version=? AND state='validating'",
        [job.id, lease.version],
      );
      throw e;
    }
  } finally {
    if (owned) c.release();
  }
}

// Keep inserts bounded even for rows with long free-text fields or many validation errors.
async function insertBounded(c: PoolConnection, sql: string, rows: unknown[][]) {
  let batch: unknown[][] = [];
  let bytes = 0;
  for (const row of rows) {
    const n = Buffer.byteLength(JSON.stringify(row));
    if (bytes + n > 400000 && batch.length) {
      await c.query(sql, [batch]);
      batch = [];
      bytes = 0;
    }
    batch.push(row);
    bytes += n;
  }
  if (batch.length) await c.query(sql, [batch]);
}
