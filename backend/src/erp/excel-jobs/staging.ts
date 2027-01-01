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
import { readJob, saleGroups, type Grid } from "./reader";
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
  const { rows: original, errors, ...meta } = grid;
  const rows = job.kind === "sales" ? Array.from(saleGroups(original)).flat() : original;
  const byRow = new Map<number, Problem[]>();
  for (const e of errors) {
    const found = byRow.get(e.row) ?? [];
    found.push(e);
    byRow.set(e.row, found);
  }
  const resume = job.total === rows.length && job.checked > 0 && job.summary?.phase === "reading";
  allow(job.kind, rows.length);
  if (!rows.length) throw new ApiError(400, "EMPTY_SHEET", "Tệp không có dòng dữ liệu.");
  if (!resume)
    // A new validation generation replaces temporary data only. A stale worker cannot publish it.
    await locked(c, lease, async () => {
      await c.execute("DELETE FROM excel_errors WHERE job_id=?", [job.id]);
      await c.execute("DELETE FROM excel_rows WHERE job_id=?", [job.id]);
      await c.execute(
        "UPDATE excel_jobs SET grid_meta=?,total=?,checked=0,error_rows=0,error_count=0,summary=?,preview_version=NULL WHERE id=?",
        [JSON.stringify(meta), rows.length, JSON.stringify({ phase: "reading" }), job.id],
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
      if (!job.total || job.summary?.phase === "reading") {
        const bytes = await buffer(await openWorkbook(job));
        if (
          bytes.length !== job.size ||
          createHash("sha256").update(bytes).digest("hex") !== job.sha256
        )
          throw invalid();
        const grid = job.kind === "stock" ? await readStock(bytes) : await readJob(job.kind, bytes);
        await stage(c, job, lease, grid);
        await locked(c, lease, async () => {
          await c.execute(
            "UPDATE excel_jobs SET checked=0,revision=NULL,summary=?,version=version+1,lease_until=NULL WHERE id=?",
            [JSON.stringify({ phase: "checking" }), job.id],
          );
        });
        return await getJob(c, job.id, job.actor);
      }
      const continuing = job.summary?.phase === "checking";
      const start = continuing ? job.checked : 0;
      if (!start)
        await locked(c, lease, async () => {
          await c.execute("DELETE FROM excel_keys WHERE job_id=?", [job.id]);
          await c.execute("DELETE FROM excel_errors WHERE job_id=?", [job.id]);
        });
      const grid = await loadBatch(c, job, start);
      const pairs: Array<[string, Row]> = [];
      if (job.kind === "stock")
        for (const r of grid.rows)
          if (r.values[0] && r.values[0].length <= 100) pairs.push([r.values[0], r]);
      c.release();
      owned = false;
      const { revision, checked } = await withErpRead(ctx, actor, secret, async (read) => {
        const permissions = rights(job);
        for (const p of permissions) readScope(read, p);
        const { principal, revision } = readScope(read, permissions[0]);
        const checked =
          job.kind === "stock"
            ? await checkStock(read, grid, validateStockTarget(job.target))
            : await checkJob(
                read,
                job.kind,
                grid,
                principal,
                { actor: principal.id, secret, company },
                (key, row) => pairs.push([key, row]),
              );
        return { revision, checked };
      });
      c = await pool.getConnection();
      owned = true;
      const end = start + grid.rows.length;
      const done = end === job.total;
      const manual = job.kind === "stock" ? validateStockTarget(job.target).lines.length : 0;
      const changed =
        job.kind === "stock"
          ? end + manual
          : checked.changed + (start ? Number(job.summary?.changed) : 0);
      const summary = {
        phase: done ? "complete" : "checking",
        headers: grid.headers,
        sheet: grid.sheet,
        changed,
        unchanged: job.kind === "prices" ? end - changed : 0,
        documents:
          job.kind === "stock"
            ? Math.ceil(changed / 1000)
            : job.kind === "sales"
              ? changed
              : undefined,
      };
      await locked(c, lease, async () => {
        const [[control]] = await c.query<RowDataPacket[]>(
          "SELECT CAST(data_revision AS CHAR) revision FROM erp_aggregate_control WHERE id=1",
        );
        if (control.revision !== revision || (start && String(job.revision) !== revision)) {
          await c.execute(
            "UPDATE excel_jobs SET state='stale',checked=0,summary=NULL,version=version+1,lease_until=NULL WHERE id=?",
            [job.id],
          );
          return;
        }
        const errors: Problem[] = [...checked.errors];
        if (pairs.length) await crossBatch(c, job, grid, pairs, errors);
        await insertBounded(
          c,
          "INSERT INTO excel_errors(job_id,sheet,row_num,column_name,cell_value,reason,related_row) VALUES ?",
          errors.map((e) => [
            job.id,
            e.sheet,
            e.row,
            e.column,
            e.value,
            e.message,
            e.relatedRow ?? null,
          ]),
        );
        const [[counts]] = await c.execute<RowDataPacket[]>(
          "SELECT COUNT(*) n, COUNT(DISTINCT row_num) bad FROM excel_errors WHERE job_id=?",
          [job.id],
        );
        const state = done ? (Number(counts.n) ? "invalid" : "ready") : "validating";
        await c.execute(
          "UPDATE excel_jobs SET state=?,checked=?,revision=?,preview_version=?,summary=?,error_rows=?,error_count=?,version=version+1,lease_until=NULL,expires_at=UTC_TIMESTAMP(3)+INTERVAL 1 DAY WHERE id=?",
          [
            state,
            end,
            revision,
            state === "ready" ? randomBytes(32).toString("hex") : null,
            JSON.stringify(summary),
            counts.bad,
            counts.n,
            job.id,
          ],
        );
      });
      return await getJob(c, job.id, job.actor);
    } catch (e) {
      await (owned ? c : pool).execute(
        "UPDATE excel_jobs SET state='stale',preview_version=NULL,version=version+1,lease_until=NULL WHERE id=? AND version=? AND state='validating'",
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

async function loadBatch(c: PoolConnection, job: Job, start: number): Promise<Grid> {
  const [[meta]] = await c.execute<RowDataPacket[]>("SELECT grid_meta FROM excel_jobs WHERE id=?", [
    job.id,
  ]);
  const [part] = await c.execute<RowDataPacket[]>(
    "SELECT payload FROM excel_rows WHERE job_id=? AND seq>=? ORDER BY seq LIMIT " +
      (job.kind === "sales" ? 1501 : 500),
    [job.id, start],
  );
  const rows: Row[] = [],
    errors: Problem[] = [];
  for (const { payload } of part) {
    const { row, values, issues } = JSON.parse(payload);
    if (rows.length >= 500 && (rows.at(-1)?.values[0] !== values[0] || rows.length >= 1500)) break;
    rows.push({ row, values });
    if (issues) errors.push(...issues);
  }
  if (!rows.length) throw invalid();
  return { ...JSON.parse(meta.grid_meta), rows, errors };
}
async function crossBatch(
  c: PoolConnection,
  job: Job,
  grid: Grid,
  pairs: Array<[string, Row]>,
  errors: Problem[],
) {
  const [known] = await c.query<RowDataPacket[]>(
    "SELECT key_value k, MIN(row_num) n FROM excel_keys WHERE job_id=? AND key_value IN (?) GROUP BY key_value",
    [job.id, pairs.map(([key]) => key)],
  );
  const prior = new Map<string, number>(known.map((r) => [r.k, r.n]));
  const values: unknown[][] = [];
  for (const [key, row] of pairs) {
    const first = prior.get(key);
    if (!first) {
      prior.set(key, row.row);
      values.push([job.id, job.kind, key, row.row]);
      continue;
    }
    if (
      job.kind === "stock" &&
      errors.some((e) => e.row === row.row && e.message === "Trùng mã SKU.")
    )
      continue;
    for (const [current, other] of [
      [first, row.row],
      [row.row, first],
    ]) {
      errors.push({
        sheet: grid.sheet,
        row: current,
        column: grid.headers[0],
        value: row.values[0],
        message:
          (job.kind === "prices" ? "Trùng sản phẩm và khách hàng" : "Trùng mã SKU") +
          " với dòng " +
          other +
          ".",
        relatedRow: other,
      });
    }
  }
  await insertBounded(
    c,
    "INSERT INTO excel_keys(job_id,key_type,key_value,row_num) VALUES ?",
    values,
  );
}
