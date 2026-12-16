import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { Id } from "../contracts";
import { authorizeErpJob, requireErpPermission, requireErpTransaction } from "../transaction";
import {
  badRead,
  filterDigest,
  onlyKeys,
  parseCursor,
  readScope,
  signCursor,
  staleRead,
  validId,
} from "./context";
import {
  historyFilterHash,
  historyWhere,
  normalizeHistoryFilter,
  type HistoryFilter,
} from "./history";
const json = (value: unknown): Record<string, unknown> =>
  typeof value === "string" ? JSON.parse(value) : (value as Record<string, unknown>);
export async function captureExport(
  c: PoolConnection,
  input: { jobId: Id; filterHash: string },
): Promise<Id> {
  onlyKeys(input, ["jobId", "filterHash"]);
  if (!validId(input.jobId) || !/^[0-9a-f]{64}$/.test(input.filterHash)) throw badRead();
  await requireErpTransaction(c);
  await requireErpPermission(c, "reports.view");
  await authorizeErpJob(c, input.jobId);
  const [[job]] = await c.execute<RowDataPacket[]>(
    "SELECT id,kind,state,filter_snapshot,checkpoint,CAST(publication_revision AS CHAR) revision FROM erp_jobs WHERE public_id=? FOR UPDATE",
    [input.jobId],
  );
  if (!job || Number(job.kind) !== 1) throw badRead();
  const filter = normalizeHistoryFilter(json(job.filter_snapshot) as HistoryFilter);
  if (filterDigest(filter) !== input.filterHash) throw staleRead();
  if (Number(job.state) === 2) {
    const checkpoint = json(job.checkpoint);
    if (
      checkpoint.kind !== "export-v1" ||
      checkpoint.filter !== input.filterHash ||
      checkpoint.revision !== job.revision
    )
      throw staleRead();
    return job.revision as Id;
  }
  if (Number(job.state) !== 0 || job.checkpoint !== null) throw staleRead();
  const [[control]] = await c.query<RowDataPacket[]>(
    "SELECT CAST(data_revision AS CHAR) revision,CAST(publication_id AS CHAR) publication FROM erp_aggregate_control WHERE id=1",
  );
  const variants =
    filter.status !== undefined && filter.visible === undefined
      ? [
          { ...filter, visible: false },
          { ...filter, visible: true },
        ]
      : [filter];
  for (const variant of variants) {
    const w = historyWhere(variant);
    await c.execute(
      `INSERT INTO export_order_refs(job_id,occurred_at,order_id,version_id) SELECT ?,o.occurred_at,o.order_id,o.current_version_id FROM erp_order_current o WHERE ${w.sql}`,
      [job.id, ...w.values],
    );
  }
  await c.execute(
    "UPDATE erp_jobs SET state=2,publication_revision=?,checkpoint=?,updated_at=CURRENT_TIMESTAMP(3) WHERE id=?",
    [
      control.revision,
      JSON.stringify({
        kind: "export-v1",
        filter: input.filterHash,
        revision: control.revision,
        publication: control.publication,
      }),
      job.id,
    ],
  );
  return control.revision as Id;
}
export async function readExportChunk(
  c: PoolConnection,
  jobId: Id,
  cursor: string | null,
): Promise<{ rows: Record<string, string | null>[]; nextCursor: string | null }> {
  const scope = readScope(c, "reports.view");
  if (!validId(jobId) || (cursor !== null && typeof cursor !== "string")) throw badRead();
  const [[job]] = await c.execute<RowDataPacket[]>(
    "SELECT id,owner_id,kind,state,filter_snapshot,checkpoint,CAST(publication_revision AS CHAR) revision FROM erp_jobs WHERE public_id=?",
    [jobId],
  );
  if (
    !job ||
    job.owner_id !== scope.principal.id ||
    Number(job.kind) !== 1 ||
    Number(job.state) !== 2
  )
    throw staleRead();
  const checkpoint = json(job.checkpoint),
    hash = historyFilterHash(json(job.filter_snapshot) as HistoryFilter);
  if (
    checkpoint.kind !== "export-v1" ||
    checkpoint.filter !== hash ||
    checkpoint.revision !== job.revision
  )
    throw staleRead();
  const binding = filterDigest({
      jobId: jobId.toLowerCase(),
      kind: checkpoint.kind,
      filter: checkpoint.filter,
      revision: checkpoint.revision,
      publication: checkpoint.publication,
    }),
    previous = cursor === null ? null : parseCursor(c, cursor);
  if (
    previous &&
    (previous.kind !== "export" ||
      previous.filter !== binding ||
      typeof previous.at !== "string" ||
      typeof previous.id !== "string" ||
      !/^\d{1,20}$/.test(previous.id) ||
      !Number.isInteger(previous.line) ||
      Number(previous.line) < 0)
  )
    throw badRead();
  let position = previous,
    more = true;
  const collected: RowDataPacket[] = [];
  while (collected.length <= 500 && more) {
    const parameters: (string | number)[] = [job.id];
    let boundary = "";
    if (position) {
      boundary = " AND (occurred_at<? OR (occurred_at=? AND order_id<=?))";
      parameters.push(String(position.at), String(position.at), String(position.id));
    }
    const [refs] = await c.execute<RowDataPacket[]>(
      `SELECT occurred_at occurredAt,CAST(order_id AS CHAR) orderId,CAST(version_id AS CHAR) versionId FROM export_order_refs WHERE job_id=?${boundary} ORDER BY occurred_at DESC,order_id DESC LIMIT 64`,
      parameters,
    );
    if (!refs.length) break;
    const values: (string | number)[] = [],
      branches = refs.map((ref, i) => {
        const line =
          position && ref.orderId === position.id && ref.occurredAt === position.at
            ? Number(position.line)
            : -1;
        values.push(
          i,
          ref.occurredAt,
          ref.orderId,
          ref.versionId,
          line,
          line,
          501 - collected.length,
        );
        return "(SELECT ? ordinal,? cursorAt,? cursorId,h.public_id orderId,v.public_id versionId,v.occurred_at occurredAt,v.customer_snapshot customerSnapshot,v.customer_subtotal customerSubtotal,v.vat_amount vatAmount,v.grand_total grandTotal,l.public_id lineId,COALESCE(l.line_no,0) lineNo,l.barcode_snapshot barcode,l.name_snapshot name,l.unit_snapshot unit,l.qty,l.unit_price unitPrice,l.line_total lineTotal FROM sales_order_versions v JOIN sales_orders h ON h.id=v.order_id LEFT JOIN sales_line_versions l ON l.order_version_id=v.id WHERE v.id=? AND (l.line_no>? OR (l.line_no IS NULL AND ?=-1)) ORDER BY l.line_no LIMIT ?)";
      });
    const [lines] = await c.execute<RowDataPacket[]>(
      `SELECT ordinal,cursorAt,cursorId,orderId,versionId,occurredAt,customerSnapshot,customerSubtotal,vatAmount,grandTotal,lineId,lineNo,barcode,name,unit,qty,unitPrice,lineTotal FROM (${branches.join(" UNION ALL ")}) page ORDER BY ordinal,lineNo LIMIT ?`,
      [...values, 501 - collected.length],
    );
    collected.push(...lines);
    more = refs.length === 64;
    if (collected.length > 500 || !more) break;
    const last = refs.at(-1)!;
    position = { at: last.occurredAt, id: last.orderId, line: Number.MAX_SAFE_INTEGER };
  }
  const hasNext = collected.length > 500;
  if (hasNext) collected.pop();
  const last = collected.at(-1);
  return {
    rows: collected.map((row) => {
      const output: Record<string, string | null> = {};
      for (const key of Object.keys(row)) {
        if (key === "ordinal" || key === "cursorAt" || key === "cursorId") continue;
        const value = row[key];
        output[key] =
          value === null
            ? null
            : Buffer.isBuffer(value)
              ? value.toString("utf8")
              : typeof value === "object"
                ? JSON.stringify(value)
                : String(value);
      }
      return output;
    }),
    nextCursor:
      hasNext && last
        ? signCursor(c, {
            kind: "export",
            filter: binding,
            at: last.cursorAt,
            id: last.cursorId,
            line: Number(last.lineNo),
          })
        : null,
  };
}
