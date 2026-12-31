import type { PoolConnection, RowDataPacket, ResultSetHeader } from "mysql2/promise";
import { createHash, randomUUID } from "node:crypto";
import { ApiError } from "../../http/errors";
export const partSize = 524288;
export const kinds = ["items", "customers", "stock", "sales", "prices"] as const;
export type Kind = (typeof kinds)[number];
type Target = Record<string, unknown> | null;
export type OpenJob = {
  actor: string;
  kind: Kind;
  key: string;
  size: number;
  sha256: string;
  target?: Target;
  repeat?: boolean;
};
export type Lease = { id: string; version: number };
export type Job = Lease &
  Pick<OpenJob, "actor" | "kind" | "size" | "sha256"> & {
    target: Target;
    state: string;
    revision: number | null;
    previewVersion: string | null;
    bytes: number;
    missingParts: number[];
    checked: number;
    total: number;
    errorRows: number;
    errorCount: number;
    summary: Target;
    receipt: unknown;
  };
export const conflict = () => new ApiError(409, "EXCEL_CONFLICT", "Phiên nhập Excel đã thay đổi");
export async function transaction<T>(c: PoolConnection, fn: () => Promise<T>): Promise<T> {
  await c.beginTransaction();
  try {
    const result = await fn();
    await c.commit();
    return result;
  } catch (error) {
    await c.rollback();
    throw error;
  }
}
export async function getJob(
  c: PoolConnection,
  id: string,
  actor: string,
  lock = false,
): Promise<Job> {
  const [[row]] = await c.execute<RowDataPacket[]>(
    "SELECT j.*,expires_at<=UTC_TIMESTAMP(3) expired,r.payload FROM excel_jobs j LEFT JOIN excel_receipts r ON r.job_id=j.id WHERE j.id=? AND j.actor=?" +
      (lock ? " FOR UPDATE" : ""),
    [id, actor],
  );
  if (!row) throw new ApiError(404, "EXCEL_NOT_FOUND", "Không tìm thấy phiên nhập");
  if (Number(row.expired) && !row.payload)
    throw new ApiError(410, "EXCEL_EXPIRED", "Phiên nhập đã hết hạn");
  const [parts] = await c.execute<RowDataPacket[]>(
    "SELECT part_index,bytes FROM excel_parts WHERE job_id=?",
    [id],
  );
  const size = Number(row.size);
  const missingParts = row.payload
    ? []
    : Array.from({ length: Math.ceil(size / partSize) }, (_, i) => i).filter(
        (i) => !parts.some((p) => Number(p.part_index) === i),
      );
  return {
    id: row.id,
    actor: row.actor,
    kind: row.kind,
    size,
    sha256: row.sha256,
    target: JSON.parse(row.target),
    state: row.state,
    version: Number(row.version),
    revision: row.revision === null ? null : Number(row.revision),
    previewVersion: row.preview_version,
    bytes: row.payload ? size : parts.reduce((n, p) => n + Number(p.bytes), 0),
    missingParts,
    checked: Number(row.checked),
    total: Number(row.total),
    errorRows: Number(row.error_rows),
    errorCount: Number(row.error_count),
    summary: JSON.parse(row.summary),
    receipt: JSON.parse(row.payload),
  };
}
export async function listJobs(c: PoolConnection, actor: string) {
  const [rows] = await c.execute<RowDataPacket[]>(
    "SELECT id FROM excel_jobs WHERE actor=? AND expires_at>UTC_TIMESTAMP(3) AND state NOT IN ('cancelled','expired') ORDER BY expires_at DESC LIMIT 50",
    [actor],
  );
  const jobs: Job[] = [];
  for (const row of rows) {
    try {
      jobs.push(await getJob(c, row.id, actor));
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 410)) throw e;
    }
  }
  return jobs;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, v]) => [key, canonical(v)]),
    );
  return value;
}
export async function openJob(c: PoolConnection, input: OpenJob): Promise<Job> {
  const { actor, kind, key, size, sha256, target = null, repeat = false } = input;
  if (size > 20000000) throw new ApiError(413, "EXCEL_TOO_LARGE", "Tệp quá lớn");
  if (
    !kinds.includes(kind) ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    typeof sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    typeof key !== "string" ||
    !key.trim() ||
    key.trim() !== key ||
    key.length > 191 ||
    typeof repeat !== "boolean" ||
    typeof target !== "object" ||
    Array.isArray(target)
  )
    throw new ApiError(400, "EXCEL_INPUT", "Thông tin nhập Excel không hợp lệ");
  const snapshot = JSON.stringify(canonical(target));
  const hash = createHash("sha256").update(snapshot).digest("hex");
  return transaction(c, async () => {
    // Serialize quota reservations and duplicate detection across all workers.
    await c.query("SELECT version FROM excel_schema WHERE version=1 FOR UPDATE");
    const [[prior]] = await c.execute<RowDataPacket[]>(
      "SELECT j.* FROM excel_requests r JOIN excel_jobs j ON r.job_id=j.id WHERE r.actor=? AND r.request_key=?",
      [actor, key],
    );
    if (prior) {
      if (
        prior.kind !== kind ||
        prior.sha256 !== sha256 ||
        prior.target_hash !== hash ||
        Number(prior.size) !== size
      )
        throw conflict();
      return getJob(c, prior.id, actor);
    }
    const [matches] = await c.execute<RowDataPacket[]>(
      "SELECT id,target_hash,state FROM excel_jobs WHERE actor=? AND kind=? AND sha256=? AND size=? AND (state='committed' OR (state NOT IN ('cancelled','expired') AND expires_at>UTC_TIMESTAMP(3))) ORDER BY state='committed',expires_at DESC",
      [actor, kind, sha256, size],
    );
    const existing = matches.find(
      (row) => row.target_hash === hash && (!repeat || row.state !== "committed"),
    );
    const id = existing?.id ?? randomUUID();
    if (!existing) {
      if (matches.length && !repeat)
        throw new ApiError(409, "EXCEL_DIFFERENT_TARGET", "Tệp đã dùng cho biểu mẫu khác");
      const [[usage]] = await c.execute<RowDataPacket[]>(
        "SELECT SUM(size) reserved_bytes,SUM(IF(actor=?,size,0)) own_bytes,COUNT(IF(actor=?,1,NULL)) own_count FROM excel_jobs WHERE cleaned=0",
        [actor, actor],
      );
      if (
        Number(usage.reserved_bytes) + size > 1e9 ||
        Number(usage.own_bytes) + size > 1e8 ||
        Number(usage.own_count) >= 50
      )
        throw new ApiError(413, "EXCEL_QUOTA", "Đã hết dung lượng nhập Excel");
      await c.execute(
        "INSERT INTO excel_jobs(id,actor,kind,size,sha256,target,target_hash,state,expires_at) VALUES(?,?,?,?,?,?,?,'uploading',UTC_TIMESTAMP(3)+INTERVAL 1 DAY)",
        [id, actor, kind, size, sha256, snapshot, hash],
      );
    }
    await c.execute("INSERT INTO excel_requests VALUES(?,?,?)", [actor, key, id]);
    return getJob(c, id, actor);
  });
}
export async function claim(c: PoolConnection, id: string, version: number): Promise<Lease> {
  const [result] = await c.execute<ResultSetHeader>(
    "UPDATE excel_jobs SET state='validating',preview_version=NULL,version=version+1,lease_until=UTC_TIMESTAMP(3)+INTERVAL 120 SECOND,expires_at=UTC_TIMESTAMP(3)+INTERVAL 1 DAY WHERE id=? AND version=? AND state IN ('uploaded','validating','stale','ready','invalid') AND expires_at>UTC_TIMESTAMP(3) AND (lease_until IS NULL OR lease_until<=UTC_TIMESTAMP(3))",
    [id, version],
  );
  if (!result.affectedRows) throw conflict();
  return { id, version: version + 1 };
}
export async function assertLease(c: PoolConnection, lease: Lease) {
  const [[row]] = await c.execute<RowDataPacket[]>(
    "SELECT id FROM excel_jobs WHERE id=? AND version=? AND state='validating' AND lease_until>UTC_TIMESTAMP(3) AND expires_at>UTC_TIMESTAMP(3) FOR UPDATE",
    [lease.id, lease.version],
  );
  if (!row) throw conflict();
}
export async function cancelJob(c: PoolConnection, id: string, actor: string) {
  return transaction(c, async () => {
    const job = await getJob(c, id, actor, true);
    if (job.state === "cancelled") return job;
    if (job.receipt || ["committed", "writing", "committing"].includes(job.state)) throw conflict();
    await c.execute(
      "UPDATE excel_jobs SET state='cancelled',version=version+1,preview_version=NULL,lease_until=NULL WHERE id=?",
      [id],
    );
    return getJob(c, id, actor);
  });
}
