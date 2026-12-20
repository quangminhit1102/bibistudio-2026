import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { ApiError } from "../../http/errors";
import type { BusinessId } from "../contracts";
import type { IdentityManifest, MappedOrder, SourceRef } from "./contracts";
import { canonical, diffManifests, digest, identityKey } from "./identity";
import { SOURCE_SHEETS } from "./preflight";

export const IMPORT_KINDS = [
  "customer",
  "sku",
  "price",
  "order",
  "receipt",
  "order_line",
  "receipt_line",
] as const;

export function storedSource(row: Record<string, unknown>): SourceRef | null {
  const ref = row.column_ref;
  if (typeof ref !== "string" || !/^[A-Z]{0,3}$/.test(ref)) return null;
  const column = [...ref].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
  if (column > 16384) return null;
  return {
    sheet: String(row.sheet),
    row: Number(row.row_no),
    column: column || null,
    tokenOrdinal: Number(row.token_ordinal) || null,
  };
}

export function matchesMappingSource(
  mapping: RowDataPacket,
  kind: (typeof IMPORT_KINDS)[number],
  evidenceSource: unknown,
  payloadSource: unknown,
) {
  const source = storedSource({
    sheet: mapping.source_sheet,
    row_no: mapping.source_row,
    column_ref: mapping.source_column,
    token_ordinal: mapping.source_token,
  });
  return (
    source !== null &&
    canonical(evidenceSource) === canonical(source) &&
    canonical(payloadSource) === canonical(source) &&
    mapping.raw_identity === identityKey({ kind, source })
  );
}

function importEntry(
  row: RowDataPacket,
  invalid: () => ApiError,
): IdentityManifest["rows"][number] {
  const source = storedSource(row);
  if (!source) throw invalid();
  return {
    kind: IMPORT_KINDS[Number(row.kind)],
    businessId: row.business_identity,
    fingerprint: row.fingerprint,
    source,
    ...(Number(row.kind) === 3 ? { hidden: String(row.visible) === "false" } : {}),
  } as IdentityManifest["rows"][number];
}

export async function verifyStoredManifest(
  c: PoolConnection,
  checked: Set<string>,
  batchId: string,
  expectedHash: string,
  header: Omit<IdentityManifest, "rows">,
  invalid: () => ApiError,
) {
  if (!batchId || !expectedHash || !header.approvalRef?.trim()) throw invalid();
  const key = JSON.stringify([batchId, expectedHash, header]);
  if (checked.has(key)) return;
  const entries: IdentityManifest["rows"] = [];
  let cursor = "0";
  for (;;) {
    const [originRows] = await c.execute<RowDataPacket[]>(
      "SELECT id,kind,sheet,row_no,column_ref,token_ordinal,business_identity,fingerprint,JSON_UNQUOTE(JSON_EXTRACT(payload,'$.visible')) visible FROM import_rows WHERE batch_id=? AND kind<7 AND id>? ORDER BY id LIMIT 200",
      [batchId, cursor],
    );
    if (!originRows.length) break;
    for (const row of originRows) entries.push(importEntry(row, invalid));
    cursor = String(originRows.at(-1)!.id);
  }

  entries.sort((a, b) => (identityKey(a) < identityKey(b) ? -1 : 1));
  if (digest({ ...header, rows: entries }) !== expectedHash) throw invalid();
  checked.add(key);
}

export async function publishedDataset(c: PoolConnection, datasetId: BusinessId) {
  const [[head]] = await c.execute<RowDataPacket[]>(
    "SELECT b.id batch_id,b.file_version_id,b.dataset_id,b.file_sha256,b.source_version,b.mapping_version,b.importer_version,b.manifest_sha256,p.id publication_id,b.state FROM erp_publications p JOIN import_batches b ON b.id=p.batch_id WHERE b.dataset_id=? ORDER BY p.data_revision DESC LIMIT 1",
    [datasetId],
  );
  if (!head) return null;
  const [rows] = await c.execute<RowDataPacket[]>(
    "SELECT r.kind,r.sheet,r.row_no,r.column_ref,r.token_ordinal,r.business_identity,r.fingerprint,JSON_UNQUOTE(JSON_EXTRACT(r.payload,'$.visible')) visible,m.business_id,m.fingerprint mapped_fingerprint,m.reason,m.customer_id,m.sales_item_id,m.order_id,m.receipt_id FROM import_rows r LEFT JOIN erp_publication_entities e ON e.dataset_id=? AND e.source_version=? AND e.mapping_version=? AND e.business_id=r.business_identity AND e.publication_id=? LEFT JOIN legacy_mappings m ON m.id=e.mapping_id WHERE r.batch_id=? AND r.kind<7",
    [datasetId, head.source_version, head.mapping_version, head.publication_id, head.batch_id],
  );
  const stale = () =>
    new ApiError(
      409,
      "REIMPORT_PUBLISHED_BASELINE_STALE",
      "Bằng chứng của workbook đã công bố không còn nguyên vẹn",
    );
  const manifest: IdentityManifest = {
    datasetId: head.dataset_id,
    sourceSha256: head.file_sha256,
    sourceVersion: head.source_version,
    mappingVersion: head.mapping_version,
    importerVersion: head.importer_version,
    approvalRef: rows[0]?.reason,
    rows: rows
      .map((row) => importEntry(row, stale))
      .sort((a, b) => (identityKey(a) < identityKey(b) ? -1 : 1)),
  };
  if (
    Number(head.state) !== 2 ||
    digest(manifest) !== head.manifest_sha256 ||
    rows.some(
      (r) =>
        r.business_id !== r.business_identity ||
        r.mapped_fingerprint !== r.fingerprint ||
        r.reason !== manifest.approvalRef ||
        (Number(r.kind) === 0 && r.customer_id?.toLowerCase() !== r.business_id) ||
        (Number(r.kind) === 1 && r.sales_item_id === null) ||
        (Number(r.kind) === 2 && (r.sales_item_id === null || r.customer_id === null)) ||
        (Number(r.kind) === 3 && r.order_id === null) ||
        (Number(r.kind) === 4 && r.receipt_id === null),
    )
  )
    throw stale();
  return {
    id: String(head.publication_id),
    batchId: head.file_version_id as BusinessId,
    manifest,
    mappings: new Map(rows.map((r) => [String(r.business_id), r])),
  };
}

export const REIMPORT_REVIEW = "ERP_REIMPORT_REVIEW_REQUIRED";
const reviewCategories = ["edited", "missing", "hidden", "unhidden", "ambiguous"] as const;
const sourceSheets: ReadonlySet<string> = new Set(Object.values(SOURCE_SHEETS));

export function requireAppendOnly(
  prior: NonNullable<Awaited<ReturnType<typeof publishedDataset>>>,
  next: IdentityManifest,
  mappingIssues: SourceRef[] = [],
) {
  const diff = diffManifests(prior.manifest, next);
  diff.ambiguous.push(...mappingIssues);
  if (reviewCategories.some((category) => diff[category].length))
    throw new ApiError(
      409,
      REIMPORT_REVIEW,
      "Tệp Excel cần được rà soát trước khi nhập lại",
      Object.fromEntries(
        reviewCategories.map((category) => [
          category,
          diff[category].map((source) => ({
            sheet: sourceSheets.has(source.sheet) ? source.sheet : null,
            row: source.row,
            column: source.column,
            tokenOrdinal: source.tokenOrdinal,
          })),
        ]),
      ),
    );
}

export function requireActiveOrderCustomers(orders: MappedOrder[], stopped: Set<string>) {
  const stoppedCustomers = orders
    .filter((order) => order.customerId && stopped.has(order.customerId.toLowerCase()))
    .map(({ source }) => ({
      sheet: sourceSheets.has(source.sheet) ? source.sheet : null,
      row: source.row,
    }));
  if (stoppedCustomers.length)
    throw new ApiError(
      409,
      REIMPORT_REVIEW,
      "Phiếu mới có khách hàng đã ngừng. Cần đối soát trước khi nhập.",
      { stoppedCustomers },
    );
}
