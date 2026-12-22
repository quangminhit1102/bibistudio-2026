import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { badRead, onlyKeys, readScope } from "../read/context";
export async function batches(c: PoolConnection, input: Record<string, unknown>) {
  const { principal, revision } = readScope(c, "imports.reconcile");
  onlyKeys(input, ["page"]);
  const page = input.page ?? "1";
  if (typeof page !== "string" || !/^[1-9]\d{0,4}$/.test(page)) throw badRead();
  const [rows] = await c.query<RowDataPacket[]>(
    `
 SELECT b.file_version_id,b.source_version,b.mapping_version,b.state,b.file_sha256,b.created_at,
 r.data_revision,r.receipt_hash,r.created_at receipt_date,p.data_revision publication_revision
 FROM import_batches b LEFT JOIN erp_jobs j ON j.id=b.job_id
 LEFT JOIN reconciliation_runs r ON r.batch_id=b.id AND r.owner_id=b.owner_id
 LEFT JOIN erp_publications p ON p.batch_id=b.id AND p.reconciliation_run_id=r.id
 WHERE b.owner_id=? AND (b.job_id IS NULL OR j.owner_id=b.owner_id)
 ORDER BY b.id DESC,r.id DESC LIMIT 26 OFFSET ?`,
    [principal.id, (Number(page) - 1) * 25],
  );
  return {
    revision,
    more: rows.length > 25,
    rows: rows.slice(0, 25).map((r) => ({
      batchId: String(r.file_version_id),
      source: String(r.source_version),
      mapping: String(r.mapping_version),
      state: Number(r.state),
      file: String(r.file_sha256),
      date: String(r.receipt_date ?? r.created_at),
      revision: r.data_revision === null ? null : String(r.data_revision),
      hash: r.receipt_hash === null ? null : String(r.receipt_hash),
      publication: r.publication_revision === null ? null : String(r.publication_revision),
    })),
  };
}
