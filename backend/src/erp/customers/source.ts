import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { ApiError } from "../../http/errors";
import type { BusinessId } from "../contracts";
import { canonical, mappedFingerprint, uuid } from "../import/identity";
import { matchesMappingSource, storedSource, verifyStoredManifest } from "../import/reimport";
import { contactFields, originalSnapshot, readSnapshot } from "./read";

const invalid = () =>
  new ApiError(409, "CUSTOMER_SOURCE", "Không thể mở lại. Cần đối soát hồ sơ Excel.");

function checkHistory(
  customer: RowDataPacket,
  history: RowDataPacket[],
  publications: RowDataPacket[],
) {
  const first = publications[0];
  const origin = history.findIndex(
    (v) => readSnapshot(v.after_snapshot)?.code_provenance !== "legacy_internal",
  );
  const version = history[origin];
  if (
    !first ||
    !version ||
    !uuid.test(customer.id) ||
    customer.deleted_at !== null ||
    customer.code_provenance !== "excel_import"
  )
    throw invalid();
  if (
    version.actor_id !== first.actor_id ||
    version.reason !== first.reason ||
    version.created_at > first.created_at
  )
    throw invalid();
  const original = originalSnapshot(
    { id: customer.id, revision: customer.revision },
    version,
  )?.after;
  if (!original || original.deleted_at !== null || (original.active !== 0 && original.active !== 1))
    throw invalid();
  for (const publication of publications) {
    const coordinates = storedSource(publication);
    const source = readSnapshot(publication.payload);
    const evidence = readSnapshot(publication.evidence);
    const mapped = readSnapshot(publication.mapped_payload);
    const address = source?.address as { value: unknown } | undefined;
    if (
      !source ||
      !evidence ||
      evidence.kind !== "customer" ||
      evidence.businessId !== customer.id ||
      evidence.fingerprint !== publication.fingerprint ||
      !evidence.source ||
      !mapped?.source ||
      mapped.businessId !== customer.id ||
      mappedFingerprint(mapped) !== publication.fingerprint ||
      !matchesMappingSource(publication, "customer", evidence.source, mapped.source) ||
      !source.source ||
      !coordinates ||
      canonical(source.source) !== canonical(coordinates) ||
      publication.dataset_id !== first.dataset_id ||
      publication.fingerprint !== first.fingerprint ||
      mappedFingerprint(source) !== first.fingerprint ||
      source.businessId !== customer.id ||
      source.code !== original.code ||
      source.name !== original.name ||
      address?.value !== original.address ||
      source.vatEnabled !== Boolean(original.vat_enabled)
    )
      throw invalid();
  }
  let previous = original;
  let revision = Number(version.revision);
  for (const entry of history.slice(origin + 1)) {
    const after = readSnapshot(entry.after_snapshot);
    revision++;
    if (
      !after ||
      Number(entry.revision) !== revision ||
      after.revision !== revision ||
      canonical(readSnapshot(entry.before_snapshot)) !== canonical(previous) ||
      (after.active !== 0 && after.active !== 1)
    )
      throw invalid();
    const expected: Record<string, unknown> = {
      ...previous,
      revision,
      updated_at: after.updated_at,
      active: after.active,
    };
    if (after.active === previous.active) {
      for (const field of contactFields)
        if (original[field] === null && (after[field] === null || typeof after[field] === "string"))
          expected[field] = after[field];
    }
    if (canonical(after) !== canonical(expected)) throw invalid();
    previous = after;
  }
  if (revision !== customer.revision || canonical(previous) !== canonical(customer))
    throw invalid();
}

export async function verifyCustomerSources(c: PoolConnection, ids: string[]): Promise<void> {
  const checkedManifests = new Set<string>();
  for (let start = 0; start < ids.length; start += 200) {
    const part = ids.slice(start, start + 200);
    const marks = part.map(() => "?").join(",");
    const [customers] = await c.execute<RowDataPacket[]>(
      `SELECT * FROM customers WHERE id IN (${marks})`,
      part,
    );
    const [versions] = await c.execute<RowDataPacket[]>(
      `SELECT * FROM erp_master_versions WHERE entity_type=0 AND customer_id IN (${marks})
       ORDER BY customer_id,revision`,
      part,
    );
    // A reordered workbook may reuse an approved source row from an earlier staged batch.
    // Keep broken links visible so a later publication cannot substitute for missing evidence.
    const [broken] = await c.execute<RowDataPacket[]>(
      `SELECT e.publication_id FROM erp_publication_entities e
       JOIN erp_publications p ON p.id=e.publication_id
       LEFT JOIN import_rows r ON r.batch_id=p.batch_id AND r.kind=0 AND r.business_identity=e.business_id
       WHERE e.business_id IN (${marks})
       GROUP BY e.publication_id,e.business_id HAVING COUNT(r.id)<>1 LIMIT 1`,
      part,
    );
    if (broken.length) throw invalid();
    const [published] = await c.execute<RowDataPacket[]>(
      `SELECT r.business_identity,r.payload,r.fingerprint,r.sheet,r.row_no,r.column_ref,r.token_ordinal,
              b.id batch_id,b.dataset_id,b.file_sha256,b.source_version,b.mapping_version,b.importer_version,b.manifest_sha256,
              origin.id origin_batch,origin.file_sha256 origin_sha,origin.importer_version origin_importer,origin.manifest_sha256 origin_manifest,
              m.reason approval_ref,m.evidence,m.raw_identity,s.payload mapped_payload,s.sheet source_sheet,
              s.row_no source_row,s.column_ref source_column,s.token_ordinal source_token,p.actor_id,o.reason,o.created_at
       FROM import_rows r JOIN import_batches b ON b.id=r.batch_id
       JOIN erp_publications p ON p.batch_id=b.id
       LEFT JOIN reconciliation_runs run ON run.id=p.reconciliation_run_id AND run.batch_id=b.id
         AND JSON_UNQUOTE(JSON_EXTRACT(run.evidence,'$.manifestHash'))=b.manifest_sha256
       LEFT JOIN erp_operations o ON o.id=p.operation_id AND o.action='imports.publish' AND o.state=1
         AND o.target_identity=b.file_version_id AND o.actor_id=p.actor_id
       LEFT JOIN erp_publication_entities e ON e.publication_id=p.id AND e.business_id=r.business_identity
         AND e.dataset_id=b.dataset_id AND e.source_version=b.source_version AND e.mapping_version=b.mapping_version
       LEFT JOIN legacy_mappings m ON m.id=e.mapping_id AND m.entity_type=0 AND m.business_id=e.business_id
         AND m.dataset_id=e.dataset_id AND m.source_version=e.source_version AND m.mapping_version=e.mapping_version
         AND m.customer_id=r.business_identity AND m.fingerprint=r.fingerprint
         AND m.approved_at IS NOT NULL AND r.state=0
         AND b.state=2 AND p.source_sha256=b.file_sha256 AND p.mapping_version=b.mapping_version
         AND o.id IS NOT NULL AND run.id IS NOT NULL
       LEFT JOIN import_rows s ON s.id=m.source_row_id AND s.kind=0 AND s.business_identity=m.business_id
         AND s.fingerprint=m.fingerprint
       LEFT JOIN import_batches origin ON origin.id=s.batch_id AND origin.dataset_id=m.dataset_id
         AND origin.mapping_version=m.mapping_version AND origin.source_version=m.source_version
         AND origin.owner_id=m.approved_by
       WHERE r.kind=0 AND r.business_identity IN (${marks}) ORDER BY p.data_revision`,
      part,
    );
    if (
      customers.length !== part.length ||
      versions.some((v) => v.customer_id !== v.entity_identity)
    )
      throw invalid();
    for (const row of published) {
      const header = {
        datasetId: row.dataset_id,
        sourceVersion: row.source_version,
        mappingVersion: row.mapping_version,
        approvalRef: row.approval_ref,
      };
      await verifyStoredManifest(
        c,
        checkedManifests,
        row.batch_id,
        row.manifest_sha256,
        {
          ...header,
          sourceSha256: row.file_sha256,
          importerVersion: row.importer_version,
        },
        invalid,
      );
      await verifyStoredManifest(
        c,
        checkedManifests,
        row.origin_batch,
        row.origin_manifest,
        {
          ...header,
          sourceSha256: row.origin_sha,
          importerVersion: row.origin_importer,
        },
        invalid,
      );
    }
    for (const customer of customers)
      checkHistory(
        customer,
        versions.filter((v) => v.customer_id === customer.id),
        published.filter((p) => p.business_identity === customer.id),
      );
  }
}

export async function verifyCustomerSource(c: PoolConnection, id: BusinessId): Promise<void> {
  await verifyCustomerSources(c, [id]);
}
