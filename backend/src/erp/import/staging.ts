import { createHash, randomUUID } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { AuthPrincipal } from "../../auth/service";
import { writeAudit } from "../../audit/repository";
import { ApiError } from "../../http/errors";
import type { BusinessId, EngineContext, Id } from "../contracts";
import { authorizeErpJob, withErpWrite, requireErpTransaction } from "../transaction";
import { cellCoordinates } from "./xml-cells";
import { preflightWorkbook } from "./preflight";
import { mapWorkbook } from "./mapping";
import {
  checkCancelled,
  type IdentityManifest,
  type MappedWorkbook,
  type Preflight,
  type Workbook,
  type MappingApproval,
} from "./contracts";
import {
  canonical,
  digest,
  identityInvalid,
  identityKey,
  mappedRecords,
  sha,
  uuid,
  validateManifest,
} from "./identity";
import { publishedDataset, requireAppendOnly } from "./reimport";

type Input = {
  approval: MappingApproval;
  mapped: MappedWorkbook;
  manifest: IdentityManifest;
  preflight: Preflight;
  workbook: Workbook;
  actorId?: Id;
  jobId?: BusinessId;
};
type Options = {
  signal?: AbortSignal;
  chunkSize?: number;
  onCheckpoint?: (checkpoint: number) => void | Promise<void>;
};
type Prepared = {
  values: (string | number | null)[];
  payload: unknown;
  key: string;
  identity?: {
    businessId: string;
    fingerprint: string;
    kind: number;
    key: string;
    evidence: string;
  };
};
const kinds = {
  customer: 0,
  sku: 1,
  price: 2,
  order: 3,
  receipt: 4,
  order_line: 5,
  receipt_line: 6,
} as const;
const conflict = () =>
  new ApiError(
    409,
    "IMPORT_BATCH_CONFLICT",
    "Tệp/manifest/phiên bản đã thay đổi hoặc staging không còn nguyên vẹn",
  );
const forbidden = () => new ApiError(403, "FORBIDDEN", "Bạn không sở hữu staging/công việc này");
const packetLimit = () =>
  new ApiError(413, "IMPORT_PACKET_LIMIT", "Dữ liệu staging vượt giới hạn gói cơ sở dữ liệu");
const columnName = (n: number): string => {
  let result = "";
  for (; n > 0; n = Math.floor((n - 1) / 26))
    result = String.fromCharCode(65 + ((n - 1) % 26)) + result;
  return result;
};
export async function previewStagingRetention(c: PoolConnection, now: Date, limit: number) {
  await requireErpTransaction(c);
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > 500)
    throw new Error("Invalid retention limit");
  if (!limit) return { candidates: 0, limited: false };
  const [rows] = await c.query<RowDataPacket[]>(
    "SELECT b.id FROM import_batches b LEFT JOIN erp_jobs j ON j.id=b.job_id WHERE b.state IN (3,4) AND b.legal_hold=0 AND b.incident_closed_at<? AND (j.id IS NULL OR j.legal_hold=0) ORDER BY b.state,b.incident_closed_at,b.id LIMIT ?",
    [new Date(+now - 30 * 86400000), limit],
  );
  return { candidates: rows.length, limited: rows.length === limit };
}
function verifiedPreflight(input: Input) {
  const { workbook } = input;
  if (!workbook || !(workbook.rawParts instanceof Map) || !Array.isArray(workbook.cells))
    throw identityInvalid();
  const preflight = preflightWorkbook(workbook);
  if (!input.preflight?.ok || !preflight.ok)
    throw new ApiError(
      422,
      "IMPORT_PREFLIGHT_FAILED",
      "Preflight chưa đạt; không tạo staging kinh doanh",
    );
  return preflight;
}

function verifiedMapping(input: Input, manifest: IdentityManifest, preflight: Preflight) {
  const { workbook } = input;
  if (!input.approval) throw identityInvalid();
  const approval = structuredClone(input.approval),
    mapped = mapWorkbook(workbook, approval);
  if (
    !mapped ||
    ![preflight.sourceSha256, mapped.provenance.sourceSha256, manifest.sourceSha256].every(
      (hash) => hash === workbook.sha256,
    ) ||
    mapped.provenance.mappingVersion !== manifest.mappingVersion ||
    mapped.provenance.date1904 !== workbook.date1904 ||
    digest(input.mapped) !== digest(mapped)
  )
    throw identityInvalid();
  return { approval, mapped };
}

function prepare(
  input: Input,
  manifest: IdentityManifest,
  preflight: Preflight,
  { approval, mapped }: ReturnType<typeof verifiedMapping>,
) {
  const { workbook } = input;
  const entries = new Map<string, IdentityManifest["rows"][number]>(),
    ids = new Set<string>();
  for (const entry of manifest.rows) {
    const key = identityKey(entry),
      id = entry.businessId?.toLowerCase();
    if (!id || entries.has(key) || ids.has(id)) throw identityInvalid();
    ids.add(id);
    entries.set(key, {
      ...entry,
      source: { ...entry.source },
      businessId: id,
      ...(entry.kind === "order" ? { hidden: Boolean(entry.hidden) } : {}),
    } as IdentityManifest["rows"][number]);
  }
  const sheetHashes = new Map<string, string>(),
    cells = new Set<string>(),
    rows: Prepared[] = [];
  for (const cell of workbook.cells) {
    const { row, column } = cellCoordinates(cell.address),
      key = JSON.stringify([cell.sheet, row, column]);
    if (
      cells.has(key) ||
      !sha.test(cell.rawPartHash) ||
      (sheetHashes.has(cell.sheet) && sheetHashes.get(cell.sheet) !== cell.rawPartHash)
    )
      throw identityInvalid();
    cells.add(key);
    sheetHashes.set(cell.sheet, cell.rawPartHash);
    rows.push({
      key: JSON.stringify([cell.sheet, row, columnName(column), 7, 0]),
      payload: { ...cell },
      values: [cell.sheet, row, columnName(column), 7, 0, null, digest(cell), cell.rawPartHash],
    });
  }
  const business = mappedRecords(mapped);
  if (business.length !== entries.size) throw identityInvalid();
  for (const record of business) {
    const entry = record.entry;
    const key = identityKey(entry),
      approved = entries.get(key),
      partHash = sheetHashes.get(entry.source.sheet);
    if (
      !approved ||
      approved.fingerprint !== entry.fingerprint ||
      Boolean(approved.hidden) !== Boolean(entry.hidden) ||
      (entry.businessId && approved.businessId !== entry.businessId.toLowerCase()) ||
      !partHash
    )
      throw identityInvalid();
    const kind = kinds[entry.kind],
      s = entry.source;
    rows.push({
      key: JSON.stringify([
        s.sheet,
        s.row,
        s.column ? columnName(s.column) : "",
        kind,
        s.tokenOrdinal ?? 0,
      ]),
      get payload() {
        return record.payload;
      },
      values: [
        s.sheet,
        s.row,
        s.column ? columnName(s.column) : "",
        kind,
        s.tokenOrdinal ?? 0,
        approved.businessId,
        entry.fingerprint,
        partHash,
      ],
      identity: {
        businessId: approved.businessId!,
        fingerprint: entry.fingerprint,
        kind: kind > 4 ? 5 : kind,
        key,
        evidence: canonical(approved),
      },
    });
  }
  rows.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const payloadHash = createHash("sha256").update("[");
  for (const [index, row] of rows.entries()) {
    if (index) payloadHash.update(",");
    payloadHash.update(canonical([...row.values, row.payload]));
  }
  payloadHash.update("]");
  const normalized = {
    ...manifest,
    datasetId: manifest.datasetId.toLowerCase(),
    rows: [...entries.values()].sort((a, b) => (identityKey(a) < identityKey(b) ? -1 : 1)),
  };
  const metadata = {
    ...normalized,
    manifestHash: digest(normalized),
    preflight: JSON.stringify(preflight),
    approval: JSON.stringify({
      payloadDigestVersion: "staged-json-v3",
      payloadHash: payloadHash.digest("hex"),
      mappingProvenance: mapped.provenance,
      mappingApprovalHash: digest(approval),
      jobId: input.jobId ?? null,
    }),
    jobId: input.jobId ?? null,
  };
  return { rows, metadata };
}

export async function stageWorkbook(
  ctx: EngineContext,
  actor: AuthPrincipal,
  input: Input,
  options: Options = {},
): Promise<{ batchId: Id; resumed: boolean; rows: number }> {
  if (!actor?.sid || !Number.isSafeInteger(actor.authVersion) || !uuid.test(actor.principal?.id))
    throw new ApiError(401, "UNAUTHENTICATED", "Yêu cầu phiên đăng nhập hiện tại");
  if (input.actorId !== undefined && input.actorId !== actor.principal.id) throw forbidden();
  if (input.jobId !== undefined && !uuid.test(input.jobId)) throw identityInvalid();
  const target = options.chunkSize ?? 250;
  if (!Number.isSafeInteger(target) || target < 200 || target > 500) throw identityInvalid();
  checkCancelled(options.signal);
  const currentActor = structuredClone(actor),
    preflight = verifiedPreflight(input);
  validateManifest(input.manifest);
  const manifest = structuredClone(input.manifest);
  manifest.datasetId = manifest.datasetId.toLowerCase() as BusinessId;
  const mapping = verifiedMapping(input, manifest, preflight);
  if (
    mapping.mapped.issues.length ||
    new Set(manifest.rows.map(identityKey)).size !== manifest.rows.length ||
    new Set(manifest.rows.map((row) => row.businessId?.toLowerCase())).size !==
      manifest.rows.length ||
    manifest.rows.some((row) => !row.businessId)
  ) {
    await withErpWrite(ctx, currentActor, "imports.map", async (c) => {
      const [[owner]] = await c.execute<RowDataPacket[]>(
        "SELECT owner_id FROM import_batches WHERE dataset_id=? LIMIT 1 LOCK IN SHARE MODE",
        [manifest.datasetId],
      );
      if (owner && owner.owner_id !== currentActor.principal.id) throw forbidden();
      if (input.jobId) await authorizeErpJob(c, input.jobId);
      const prior = await publishedDataset(c, manifest.datasetId);
      if (
        prior &&
        !mapping.mapped.issues.some((issue) => issue.code === "MAPPING_APPROVAL_REQUIRED")
      )
        requireAppendOnly(
          prior,
          manifest,
          mapping.mapped.issues.map(({ sheet, cell, tokenOrdinal }) => ({
            sheet,
            ...cellCoordinates(cell),
            tokenOrdinal: tokenOrdinal ?? null,
          })),
        );
    });
    throw identityInvalid();
  }
  const { rows, metadata: m } = prepare(input, manifest, preflight, mapping);
  let first = true,
    resumed = false;
  for (;;) {
    checkCancelled(options.signal);
    const step = await withErpWrite(
      ctx,
      currentActor,
      "imports.map",
      async (c) => {
        checkCancelled(options.signal);
        const [[setting]] = await c.execute<RowDataPacket[]>("SELECT @@max_allowed_packet packet");
        const packet = BigInt(String(setting.packet)),
          budget = Number(packet / 4n < 1048576n ? packet / 4n : 1048576n);
        const bounded = (sql: string, values: unknown[]) => {
          if (
            Buffer.byteLength(sql) + Buffer.byteLength(JSON.stringify(values)) * 2 + 1024 >
            budget
          )
            throw packetLimit();
        };
        let jobId: string | null = null;
        if (m.jobId) {
          await authorizeErpJob(c, m.jobId);
          const [[job]] = await c.execute<RowDataPacket[]>(
            "SELECT id FROM erp_jobs WHERE public_id=? FOR UPDATE",
            [m.jobId],
          );
          jobId = String(job.id);
        }
        const [[owner]] = await c.execute<RowDataPacket[]>(
          "SELECT owner_id FROM import_batches WHERE dataset_id=? LIMIT 1 LOCK IN SHARE MODE",
          [m.datasetId],
        );
        if (owner && owner.owner_id !== currentActor.principal.id) throw forbidden();
        let [[batch]] = await c.execute<RowDataPacket[]>(
          "SELECT * FROM import_batches WHERE dataset_id=? AND file_sha256=? FOR UPDATE",
          [m.datasetId, m.sourceSha256],
        );
        const existed = Boolean(batch);
        if (first && Number(batch?.state) !== 2) {
          const prior = await publishedDataset(c, manifest.datasetId);
          if (prior) {
            requireAppendOnly(prior, manifest);
            const [[version]] = await c.execute<RowDataPacket[]>(
              "SELECT id FROM import_batches WHERE dataset_id=? AND source_version=? AND mapping_version=? AND file_sha256<>? LIMIT 1",
              [m.datasetId, m.sourceVersion, m.mappingVersion, m.sourceSha256],
            );
            if (version) throw conflict();
          }
        }
        if (!batch) {
          const sql =
            "INSERT INTO import_batches(file_version_id,dataset_id,file_sha256,source_version,importer_version,mapping_version,manifest_sha256,owner_id,job_id,preflight,approval) VALUES(?,?,?,?,?,?,?,?,?,?,?)";
          const values = [
            randomUUID(),
            m.datasetId,
            m.sourceSha256,
            m.sourceVersion,
            m.importerVersion,
            m.mappingVersion,
            m.manifestHash,
            currentActor.principal.id,
            jobId,
            m.preflight,
            m.approval,
          ];
          bounded(sql, values);
          await c.execute(sql, values);
          [[batch]] = await c.execute<RowDataPacket[]>(
            "SELECT * FROM import_batches WHERE dataset_id=? AND file_sha256=? FOR UPDATE",
            [m.datasetId, m.sourceSha256],
          );
        }
        if (batch.owner_id !== currentActor.principal.id) throw forbidden();
        let approval: unknown;
        try {
          approval =
            typeof batch.approval === "string" ? JSON.parse(batch.approval) : batch.approval;
        } catch {
          throw conflict();
        }
        if (
          batch.source_version !== m.sourceVersion ||
          batch.importer_version !== m.importerVersion ||
          batch.mapping_version !== m.mappingVersion ||
          batch.manifest_sha256 !== m.manifestHash ||
          canonical(approval) !== canonical(JSON.parse(m.approval)) ||
          String(batch.job_id ?? "") !== String(jobId ?? "")
        )
          throw conflict();
        const checkpoint = BigInt(String(batch.checkpoint));
        if (checkpoint < 0n || checkpoint > BigInt(rows.length)) throw conflict();
        const offset = Number(checkpoint),
          state = Number(batch.state);
        const checkCount = async (expected: number) => {
          const [[count]] = await c.execute<RowDataPacket[]>(
            "SELECT COUNT(*) n FROM import_rows WHERE batch_id=?",
            [batch.id],
          );
          if (String(count.n) !== String(expected)) throw conflict();
        };
        if (first && existed) await checkCount(offset);
        if (state !== 0) {
          if (offset !== rows.length) throw conflict();
          return { batchId: batch.file_version_id as Id, offset, done: true, existed };
        }
        const chunk: (Prepared & { serialized: (string | number | null)[] })[] = [];
        let end = offset,
          bytes = 2048;
        while (end < rows.length && end - offset < target) {
          const serialized = [...rows[end].values, JSON.stringify(rows[end].payload)],
            size = Buffer.byteLength(JSON.stringify(serialized)) * 2 + 512;
          if (bytes + size > budget) break;
          chunk.push({ ...rows[end], serialized });
          bytes += size;
          end++;
        }
        if (end === offset && offset !== rows.length) throw packetLimit();
        const publicIds = chunk.map(() => randomUUID());
        if (chunk.length) {
          const sql =
            "INSERT INTO import_rows(public_id,batch_id,sheet,row_no,column_ref,kind,token_ordinal,business_identity,fingerprint,raw_part_hash,payload) VALUES" +
            chunk.map(() => "(?,?,?,?,?,?,?,?,?,?,?)").join(",");
          const values = chunk.flatMap((r, index) => [
            publicIds[index],
            String(batch.id),
            ...r.serialized,
          ]);
          bounded(sql, values);
          await c.execute(sql, values);
          const [inserted] = await c.execute<RowDataPacket[]>(
              "SELECT public_id,id FROM import_rows WHERE public_id IN (" +
                publicIds.map(() => "?").join(",") +
                ")",
              publicIds,
            ),
            sourceIds = new Map(inserted.map((r) => [r.public_id, String(r.id)]));
          const identities = chunk.flatMap((row) =>
              row.identity ? [row.identity.businessId] : [],
            ),
            priorMappings = new Map<string, RowDataPacket>();
          const lookupSize = Math.max(1, Math.floor((budget - 2048) / 96));
          for (let start = 0; start < identities.length; start += lookupSize) {
            const ids = identities.slice(start, start + lookupSize),
              lookup =
                "SELECT business_id,fingerprint,entity_type,evidence,reason FROM legacy_mappings WHERE dataset_id=? AND source_version=? AND mapping_version=? AND business_id IN (" +
                ids.map(() => "?").join(",") +
                ") FOR UPDATE",
              params = [m.datasetId, m.sourceVersion, m.mappingVersion, ...ids];
            bounded(lookup, params);
            const [prior] = await c.execute<RowDataPacket[]>(lookup, params);
            for (const row of prior) priorMappings.set(row.business_id, row);
          }
          const mappingSql =
            "INSERT INTO legacy_mappings(public_id,dataset_id,business_id,source_version,mapping_version,source_row_id,entity_type,raw_identity,fingerprint,approved_by,approved_at,reason,evidence) VALUES";
          let pending: (string | number | Date)[][] = [],
            pendingBytes = Buffer.byteLength(mappingSql) + 1026;
          const flush = async () => {
            if (!pending.length) return;
            const sql = mappingSql + pending.map(() => "(?,?,?,?,?,?,?,?,?,?,?,?,?)").join(","),
              params = pending.flat();
            bounded(sql, params);
            await c.execute(sql, params);
            pending = [];
            pendingBytes = Buffer.byteLength(mappingSql) + 1026;
          };
          for (const [index, row] of chunk.entries())
            if (row.identity) {
              const identity = row.identity;
              const sourceId = sourceIds.get(publicIds[index]);
              if (!sourceId) throw conflict();
              const prior = priorMappings.get(identity.businessId);
              if (prior) {
                const previous =
                    typeof prior.evidence === "string"
                      ? JSON.parse(prior.evidence)
                      : prior.evidence,
                  current = JSON.parse(identity.evidence);
                if (
                  prior.fingerprint !== identity.fingerprint ||
                  prior.reason !== m.approvalRef ||
                  Number(prior.entity_type) !== identity.kind ||
                  !previous ||
                  Boolean(previous.hidden) !== Boolean(current.hidden)
                )
                  throw conflict();
                continue;
              }
              const mappingValues = [
                randomUUID(),
                m.datasetId,
                identity.businessId,
                m.sourceVersion,
                m.mappingVersion,
                sourceId,
                identity.kind,
                identity.key,
                identity.fingerprint,
                currentActor.principal.id,
                ctx.clock.now(),
                m.approvalRef,
                identity.evidence,
              ];
              const size = Buffer.byteLength(JSON.stringify(mappingValues)) * 2 + 32;
              if (pendingBytes + size > budget) await flush();
              pending.push(mappingValues);
              pendingBytes += size;
            }
          await flush();
        }
        const done = end === rows.length;
        if (done) await checkCount(end);
        await c.execute("UPDATE import_batches SET checkpoint=?,state=?,updated_at=? WHERE id=?", [
          String(end),
          done ? 1 : 0,
          ctx.clock.now(),
          batch.id,
        ]);
        await writeAudit(c, {
          actorId: currentActor.principal.id,
          action: "imports.stage",
          targetType: "import_batch",
          targetId: batch.file_version_id,
          metadata: { updated: chunk.length, reason: done ? "staged" : "checkpoint" },
        });
        return { batchId: batch.file_version_id as Id, offset: end, done, existed };
      },
      { beforeCommit: () => checkCancelled(options.signal) },
    );
    if (first) {
      resumed = step.existed;
      first = false;
    }
    await options.onCheckpoint?.(step.offset);
    if (step.done) return { batchId: step.batchId, resumed, rows: step.offset };
  }
}
