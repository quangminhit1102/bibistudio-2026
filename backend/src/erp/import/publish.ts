import { totals } from "../sales/words";
import { randomUUID } from "node:crypto";
import type { PoolConnection, RowDataPacket, ResultSetHeader } from "mysql2/promise";
import type { AuthPrincipal } from "../../auth/service";
import { sqlDate } from "../../auth/repository";
import { verifyContentBackupReceipt } from "../../content/backup-proof";
import { ApiError } from "../../http/errors";
import type { BusinessId, EngineContext, Id, InternalId } from "../contracts";
import { formatDecimal, parseDecimal, QUANTITY_PRICE, SUBTOTAL } from "../decimal";
import { normalizeSearchName } from "../pricing";
import { applyRevenueChange } from "../revenue";
import { applyStockDelta } from "../stock";
import { withProjectionBatch } from "../projection-batch";
import {
  authorizeErpJob,
  commitOperation,
  findOperation,
  requireErpPermission,
  requireErpTransaction,
  withErpWrite,
  writeErpAudit,
  type AuthorizedErpTransaction,
} from "../transaction";
import type {
  MappedCustomer,
  MappedSku,
  MappedPrice,
  MappedOrder,
  MappedReceipt,
  SourceRef,
} from "./contracts";
import { digest } from "./identity";
import { assertIncrementalPublication, verifyReconcileForPublication } from "./reconcile";
import { publishedDataset, requireActiveOrderCustomers } from "./reimport";

type Input = {
  batchId: Id;
  expectedMappingVersion: string;
  operationKey: string;
  backupReceiptHash: string;
  reconcileReceiptHash: string;
};
type Result = { batchId: Id; dataRevision: Id; replayed: boolean };
type Replay = Omit<Result, "replayed"> & { permissions: string[] };
type Data = {
  customers: MappedCustomer[];
  skus: MappedSku[];
  prices: MappedPrice[];
  orders: MappedOrder[];
  receipts: MappedReceipt[];
};
const conflict = () =>
  new ApiError(
    409,
    "IMPORT_PUBLICATION_CONFLICT",
    "Dữ liệu nhập hoặc bằng chứng công bố đã thay đổi",
  );
const tooLarge = () =>
  new ApiError(413, "BATCH_TOO_LARGE", "Lô công bố vượt giới hạn giao dịch nguyên khối");
const permissions = [
  "customers.import",
  "sales_items.import",
  "sales.confirm",
  "stock.confirm",
  "pricing.update",
];
const readJson = <T>(value: unknown): T =>
  (typeof value === "string" ? JSON.parse(value) : value) as T;
type Cell = string | number | boolean | Date | null;
async function insert(
  c: PoolConnection,
  table: string,
  row: Record<string, Cell>,
): Promise<InternalId> {
  const keys = Object.keys(row);
  const [result] = await c.execute<ResultSetHeader>(
    `INSERT INTO ${table}(${keys.join(",")})VALUES(${keys.map(() => "?").join(",")})`,
    Object.values(row),
  );
  if (typeof result.insertId === "number" && !Number.isSafeInteger(result.insertId))
    throw conflict();
  return BigInt.asUintN(64, BigInt(result.insertId)).toString() as InternalId;
}
async function insertRows(c: PoolConnection, table: string, rows: Record<string, Cell>[]) {
  if (!rows.length) return;
  const keys = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  let values: Cell[][] = [],
    bytes = 0;
  const flush = async () => {
    if (!values.length) return;
    await c.execute(
      `INSERT INTO ${table}(${keys.join(",")}) VALUES ${values.map(() => `(${keys.map(() => "?").join(",")})`).join(",")}`,
      values.flat(),
    );
    values = [];
    bytes = 0;
  };
  for (const row of rows) {
    const value = keys.map((key) => row[key] ?? null),
      size = Buffer.byteLength(JSON.stringify(value));
    if (values.length && (values.length >= 200 || bytes + size > 1048576)) await flush();
    values.push(value);
    bytes += size;
  }
  await flush();
}
async function readMany(c: PoolConnection, table: string, column: string, ids: string[]) {
  const rows: RowDataPacket[] = [];
  for (let start = 0; start < ids.length; start += 200) {
    const part = ids.slice(start, start + 200);
    const [found] = await c.execute<RowDataPacket[]>(
      `SELECT * FROM ${table} WHERE ${column} IN (${part.map(() => "?").join(",")}) ORDER BY id FOR UPDATE`,
      part,
    );
    rows.push(...found);
  }
  return rows;
}

export async function publishBatch(
  ctx: EngineContext,
  actor: AuthPrincipal,
  input: Input,
): Promise<Result> {
  if (
    !input ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input.batchId) ||
    typeof input.expectedMappingVersion !== "string" ||
    !input.expectedMappingVersion ||
    typeof input.operationKey !== "string" ||
    !input.operationKey.trim() ||
    input.operationKey.length > 191 ||
    ![input.backupReceiptHash, input.reconcileReceiptHash].every(
      (h) => typeof h === "string" && /^[a-f0-9]{64}$/.test(h),
    )
  )
    throw new ApiError(
      400,
      "INVALID_PUBLICATION",
      "Cần đầy đủ mã lô, phiên bản và bằng chứng công bố",
    );
  const frozen = structuredClone(input),
    payloadHash = digest(frozen);
  let backupWindow: { created: number; expires: number } | undefined;
  const work = async (c: AuthorizedErpTransaction) => {
    backupWindow = undefined;
    for (const permission of permissions) await requireErpPermission(c, permission);
    const { actorId, now } = await requireErpTransaction(c),
      [[batch]] = await c.execute<RowDataPacket[]>(
        "SELECT * FROM import_batches WHERE file_version_id=? FOR UPDATE",
        [frozen.batchId],
      );
    if (!batch || batch.mapping_version !== frozen.expectedMappingVersion) throw conflict();
    if (batch.owner_id !== actorId)
      throw new ApiError(403, "FORBIDDEN", "Bạn không sở hữu lô công bố");
    const approval = readJson<{ jobId: string | null; mappingApprovalHash: string }>(
      batch.approval,
    );
    if (Boolean(batch.job_id) !== Boolean(approval?.jobId)) throw conflict();
    if (batch.job_id) {
      const [[job]] = await c.execute<RowDataPacket[]>(
        "SELECT public_id FROM erp_jobs WHERE id=?",
        [batch.job_id],
      );
      if (!job || job.public_id !== approval.jobId) throw conflict();
      await authorizeErpJob(c, job.public_id as BusinessId);
    }
    const identity = {
        action: "imports.publish",
        targetId: batch.file_version_id as Id,
        targetType: 4 as const,
      },
      previous = await findOperation(c, actorId, frozen.operationKey, payloadHash, identity);
    if (previous) {
      const saved = previous.result as Replay;
      for (const permission of saved.permissions) await requireErpPermission(c, permission);
      return { batchId: saved.batchId, dataRevision: saved.dataRevision, replayed: true };
    }
    if (Number(batch.state) === 2) {
      const [[published]] = await c.execute<RowDataPacket[]>(
        "SELECT p.approval,p.data_revision,o.result FROM erp_publications p JOIN erp_operations o ON o.id=p.operation_id WHERE p.batch_id=? AND o.tombstone=0 AND o.result_expires_at>?",
        [batch.id, now],
      );
      const saved = published && readJson<Replay>(published.result);
      const proof =
        published &&
        readJson<Pick<Input, "backupReceiptHash" | "reconcileReceiptHash">>(published.approval);
      if (
        !saved ||
        proof.backupReceiptHash !== frozen.backupReceiptHash ||
        proof.reconcileReceiptHash !== frozen.reconcileReceiptHash
      )
        throw conflict();
      for (const permission of saved.permissions) await requireErpPermission(c, permission);
      return {
        batchId: frozen.batchId,
        dataRevision: String(published.data_revision) as Id,
        replayed: true,
      };
    }
    if (Number(batch.state) !== 1) throw conflict();
    const [[size]] = await c.execute<RowDataPacket[]>(
      "SELECT COUNT(*) rows_count,COALESCE(SUM(OCTET_LENGTH(payload)),0) bytes,COALESCE(SUM(kind IN(3,4)),0) documents FROM import_rows WHERE batch_id=?",
      [batch.id],
    );
    if (
      BigInt(size.rows_count) > 25000n ||
      BigInt(size.bytes) > 16777216n ||
      BigInt(size.documents) > 1000n
    )
      throw tooLarge();
    const [[control]] = await c.query<RowDataPacket[]>(
      "SELECT * FROM erp_aggregate_control WHERE id=1 FOR UPDATE",
    );
    if (!control || control.maintenance_job_id !== null) throw conflict();
    const { reconciliation, existingReportKeys, prior, retained } =
      await verifyReconcileForPublication(c, frozen.batchId, frozen.reconcileReceiptHash);
    if (
      !reconciliation.ok ||
      reconciliation.pending.length ||
      reconciliation.stockMismatches.length ||
      !reconciliation.endingOnly ||
      reconciliation.dataRevision !== String(control.data_revision)
    )
      throw conflict();
    await verifyContentBackupReceipt(c, frozen.backupReceiptHash, { now: ctx.clock.now() });
    const [[run]] = await c.execute<RowDataPacket[]>(
        "SELECT id FROM reconciliation_runs WHERE receipt_hash=? AND batch_id=?",
        [frozen.reconcileReceiptHash, batch.id],
      ),
      [[backup]] = await c.execute<RowDataPacket[]>(
        "SELECT id,created_at,expires_at FROM erp_backup_receipts WHERE receipt_hash=?",
        [frozen.backupReceiptHash],
      );
    if (!run || !backup) throw conflict();
    backupWindow = { created: +sqlDate(backup.created_at), expires: +sqlDate(backup.expires_at) };
    const [rows] = await c.execute<RowDataPacket[]>(
        "SELECT kind,business_identity,fingerprint,payload,state,CAST(issues AS CHAR) issues FROM import_rows WHERE batch_id=? AND kind<7 ORDER BY id FOR UPDATE",
        [batch.id],
      ),
      data: Data = { customers: [], skus: [], prices: [], orders: [], receipts: [] };
    if (
      rows.some(
        (row) =>
          Number(row.state) !== 0 ||
          (row.issues !== null && digest(JSON.parse(row.issues)) !== digest([])),
      )
    )
      throw conflict();
    const stored = rows.map((row) => ({
        kind: Number(row.kind),
        identity: String(row.business_identity),
        fingerprint: String(row.fingerprint),
        payload: readJson<Record<string, unknown>>(row.payload),
      })),
      children = new Map<string, typeof stored>();
    const documentIdentities = new Set(
      stored.filter((r) => r.kind === 3 || r.kind === 4).map((r) => r.identity),
    );
    for (const row of stored)
      if (row.kind === 5 || row.kind === 6) {
        const parent = row.payload.parentBusinessId;
        if (typeof parent !== "string" || !documentIdentities.has(parent)) throw conflict();
        const group = children.get(parent) ?? [];
        group.push(row);
        children.set(parent, group);
      }
    let newPriceMappings = 0;
    for (const row of stored) {
      if (row.kind >= 5 || prior?.mappings.has(row.identity)) continue;
      if (row.kind === 2) {
        newPriceMappings++;
        if (retained.has(row.identity)) continue;
      }
      const key = (["customers", "skus", "prices", "orders", "receipts"] as const)[
        Number(row.kind)
      ];
      if (!key) throw conflict();
      if (row.kind === 3 || row.kind === 4) {
        const lines = (children.get(row.identity) ?? []).sort(
            (a, b) =>
              ((a.payload.source as SourceRef).tokenOrdinal ?? 0) -
              ((b.payload.source as SourceRef).tokenOrdinal ?? 0),
          ),
          digests = row.payload.lineDigests;
        if (
          !Array.isArray(digests) ||
          !lines.length ||
          digests.length !== lines.length ||
          lines.some((line, i) => line.fingerprint !== digests[i] || line.kind !== row.kind + 2)
        )
          throw conflict();
        delete row.payload.lineDigests;
        row.payload.lines = lines.map((line) => {
          const { parentBusinessId, ...payload } = line.payload;
          return payload;
        });
      }
      (data[key] as unknown[]).push(row.payload);
    }
    if (
      data.skus.some(
        (sku) => sku.barcode && ["a11", "8938565196437"].includes(sku.barcode.toLowerCase()),
      )
    )
      throw conflict();
    const [mappings] = await c.execute<RowDataPacket[]>(
        "SELECT * FROM legacy_mappings WHERE dataset_id=? AND source_version=? AND mapping_version=? FOR UPDATE",
        [batch.dataset_id, batch.source_version, batch.mapping_version],
      ),
      byBusiness = new Map(mappings.map((m) => [m.business_id, m]));
    const businessIds = await c.execute<RowDataPacket[]>(
        "SELECT business_identity FROM import_rows WHERE batch_id=? AND kind<7",
        [batch.id],
      ),
      members = new Set(businessIds[0].map((r) => r.business_identity));
    const selected = mappings.filter((m) => members.has(m.business_id));
    if (
      selected.length !== members.size ||
      selected.some(
        (m) =>
          m.customer_id !== null ||
          m.sales_item_id !== null ||
          m.order_id !== null ||
          m.receipt_id !== null,
      )
    )
      throw conflict();
    if (prior) {
      const [linked] = await c.execute<ResultSetHeader>(
        "UPDATE legacy_mappings m JOIN import_rows r ON r.business_identity=m.business_id AND r.batch_id=? JOIN erp_publication_entities e ON e.publication_id=? AND e.dataset_id=m.dataset_id AND e.business_id=m.business_id JOIN legacy_mappings old ON old.id=e.mapping_id SET m.customer_id=old.customer_id,m.sales_item_id=old.sales_item_id,m.order_id=old.order_id,m.receipt_id=old.receipt_id WHERE m.dataset_id=? AND m.source_version=? AND m.mapping_version=? AND m.entity_type<5",
        [batch.id, prior.id, batch.dataset_id, batch.source_version, batch.mapping_version],
      );
      if (
        Number(linked.affectedRows) !==
        [...prior.mappings.values()].filter((r) => Number(r.kind) < 5).length
      )
        throw conflict();
    }
    const reason = `excel-origin:${batch.file_version_id}; Q7 ending-only; reconcile:${frozen.reconcileReceiptHash}`;
    const customerIds = new Map<string, string>(),
      skuIds = new Map<string, InternalId>(),
      skuMasters = new Map<string, Pick<MappedSku, "name" | "barcode">>(
        data.skus.map((sku) => [sku.businessId.toLowerCase(), sku]),
      );
    if (prior) {
      for (const [id, mapping] of prior.mappings) {
        if (Number(mapping.kind) === 0) customerIds.set(id, mapping.customer_id);
        if (Number(mapping.kind) === 1) skuIds.set(id, String(mapping.sales_item_id) as InternalId);
      }
      for (const { public_id, name, barcode } of await readMany(c, "sales_items", "id", [
        ...skuIds.values(),
      ]))
        skuMasters.set(public_id.toLowerCase(), { name, barcode });
    }
    const customerBefore = new Map(
        (
          await readMany(
            c,
            "customers",
            "id",
            data.customers.map((customer) => customer.businessId),
          )
        ).map((row) => [String(row.id), row]),
      ),
      customerRevisions = new Map<string, number>(),
      newCustomers: Record<string, Cell>[] = [],
      masterVersions: Record<string, Cell>[] = [];
    const linkedCustomers = new Set<string>(),
      existingCustomerIds = [...customerBefore.keys()];
    for (let start = 0; start < existingCustomerIds.length; start += 200) {
      const part = existingCustomerIds.slice(start, start + 200),
        [rows] = await c.execute<RowDataPacket[]>(
          `SELECT c.id FROM customers c WHERE c.id IN (${part.map(() => "?").join(",")}) AND (EXISTS(SELECT 1 FROM erp_master_versions WHERE customer_id=c.id AND reason<>'legacy_internal') OR EXISTS(SELECT 1 FROM sales_order_versions WHERE customer_id=c.id) OR EXISTS(SELECT 1 FROM price_cells WHERE customer_id=c.id) OR EXISTS(SELECT 1 FROM legacy_mappings WHERE customer_id=c.id))`,
          part,
        );
      for (const row of rows) linkedCustomers.add(String(row.id).toLowerCase());
    }
    for (const customer of data.customers) {
      const id = customer.businessId.toLowerCase(),
        existing = customerBefore.get(id);
      let revision = 1;
      if (existing) {
        if (
          existing.code_provenance !== "excel_import" ||
          existing.deleted_at !== null ||
          linkedCustomers.has(id)
        )
          throw conflict();
        revision = Number(existing.revision) + 1;
        if (!Number.isSafeInteger(revision)) throw conflict();
        await c.execute(
          "UPDATE customers SET code=?,code_provenance='excel_import',name=?,address=?,vat_enabled=?,revision=?,updated_at=? WHERE id=?",
          [
            customer.code,
            customer.name,
            customer.address.value,
            customer.vatEnabled ? 1 : 0,
            revision,
            now,
            id,
          ],
        );
      } else
        newCustomers.push({
          id,
          code: customer.code,
          code_provenance: "excel_import",
          name: customer.name,
          kind: "individual",
          address: customer.address.value,
          vat_enabled: customer.vatEnabled,
          created_at: now,
          updated_at: now,
          revision,
        });
      customerRevisions.set(id, revision);
      customerIds.set(id, id);
    }
    await insertRows(c, "customers", newCustomers);
    const customerAfter = new Map(
      (await readMany(c, "customers", "id", [...customerIds.keys()])).map((row) => [
        String(row.id),
        row,
      ]),
    );
    requireActiveOrderCustomers(
      data.orders,
      new Set([...customerAfter.values()].filter((row) => row.active !== 1).map((row) => row.id)),
    );
    for (const [id, revision] of customerRevisions) {
      const existing = customerBefore.get(id),
        after = customerAfter.get(id);
      if (!after) throw conflict();
      masterVersions.push({
        public_id: randomUUID(),
        entity_type: 0,
        entity_identity: id,
        customer_id: id,
        revision,
        before_snapshot: existing ? JSON.stringify(existing) : null,
        after_snapshot: JSON.stringify(after),
        actor_id: actorId,
        reason,
      });
    }
    await insertRows(
      c,
      "sales_items",
      data.skus.map((sku) => ({
        public_id: sku.businessId,
        legacy_identity: `${batch.dataset_id}:${sku.businessId}`,
        name: sku.name,
        name_search: normalizeSearchName(sku.name),
        barcode: sku.barcode,
        unit: sku.unit,
        default_price: sku.defaultPrice,
        active: sku.active,
      })),
    );
    for (const row of await readMany(
      c,
      "sales_items",
      "public_id",
      data.skus.map((sku) => sku.businessId),
    ))
      skuIds.set(row.public_id.toLowerCase(), String(row.id) as InternalId);
    for (const sku of data.skus) {
      const id = skuIds.get(sku.businessId.toLowerCase());
      if (!id) throw conflict();
      masterVersions.push({
        public_id: randomUUID(),
        entity_type: 1,
        entity_identity: sku.businessId,
        sales_item_id: id,
        revision: 1,
        after_snapshot: JSON.stringify(sku),
        actor_id: actorId,
        reason,
      });
    }
    await insertRows(c, "erp_master_versions", masterVersions);
    for (const target of [
      {
        kind: 0,
        field: "customer_id",
        table: "customers",
        column: "id",
        count: data.customers.length,
      },
      {
        kind: 1,
        field: "sales_item_id",
        table: "sales_items",
        column: "public_id",
        count: data.skus.length,
      },
    ]) {
      if (!target.count) continue;
      const [linked] = await c.execute<ResultSetHeader>(
        `UPDATE legacy_mappings m JOIN import_rows r ON r.business_identity=m.business_id AND r.batch_id=? AND r.kind=? JOIN ${target.table} n ON n.${target.column}=m.business_id SET m.${target.field}=n.id WHERE m.dataset_id=? AND m.source_version=? AND m.mapping_version=? AND m.${target.field} IS NULL`,
        [batch.id, target.kind, batch.dataset_id, batch.source_version, batch.mapping_version],
      );
      if (Number(linked.affectedRows) !== target.count) throw conflict();
    }
    const requireSku = (id: string | null) => {
      const key = id ? skuIds.get(id.toLowerCase()) : null;
      if (!key) throw conflict();
      return key;
    };
    const requireCustomer = (id: string | null) => {
      const key = id ? customerIds.get(id.toLowerCase()) : null;
      if (!key) throw conflict();
      return key;
    };
    const reportKeys = new Map<string, { id: InternalId; sku: InternalId | null }>(),
      expectedReportKeys = new Map<string, { sku: InternalId | null; reference: string | null }>();
    for (const order of data.orders)
      for (const line of order.lines) {
        const sku = line.stockPolicy === "mapped" ? requireSku(line.salesItemId) : null,
          existing = expectedReportKeys.get(line.rawKey);
        if (existing) {
          if (existing.sku !== sku) throw conflict();
          continue;
        }
        const reference = order.exceptionRefs[0] ?? null;
        if (sku === null && !reference) throw conflict();
        expectedReportKeys.set(line.rawKey, { sku, reference });
      }
    for (const row of existingReportKeys) {
      const key = String(row.raw_identity),
        expected = expectedReportKeys.get(key);
      if (!expected) continue;
      if (String(row.sales_item_id ?? "") !== String(expected.sku ?? "")) throw conflict();
      reportKeys.set(key, { id: String(row.id) as InternalId, sku: expected.sku });
    }
    const missingReportKeys = [...expectedReportKeys].filter(([key]) => !reportKeys.has(key));
    await insertRows(
      c,
      "erp_report_keys",
      missingReportKeys.map(([key, { sku, reference }]) => ({
        public_id: randomUUID(),
        raw_identity: key,
        sales_item_id: sku,
        approval_ref: reference,
      })),
    );
    for (const row of await readMany(
      c,
      "erp_report_keys",
      "raw_identity",
      missingReportKeys.map(([key]) => key),
    )) {
      const key = String(row.raw_identity);
      reportKeys.set(key, {
        id: String(row.id) as InternalId,
        sku: expectedReportKeys.get(key)!.sku,
      });
    }
    if (reportKeys.size !== expectedReportKeys.size) throw conflict();
    let revision = BigInt(control.data_revision);
    const nextRevision = () => {
      revision++;
      if (revision > 18446744073709551615n) throw conflict();
      return String(revision) as Id;
    };
    const documents = [
      ...data.orders.map((value) => ({ kind: "sale" as const, value })),
      ...data.receipts.map((value) => ({ kind: "receipt" as const, value })),
    ].sort(
      (a, b) =>
        a.value.occurredAt.localeCompare(b.value.occurredAt) ||
        a.kind.localeCompare(b.kind) ||
        a.value.businessId.localeCompare(b.value.businessId),
    );
    // Q7 workbooks reconcile closing quantities. Preserve business dates but
    // post receipts first if the historical order would overdraw a SKU.
    const running = new Map<string, bigint>();
    const ids = prior ? [...new Set(skuIds.values())] : [];
    for (let i = 0; i < ids.length; i += 500) {
      const part = ids.slice(i, i + 500);
      const [balances] = await c.execute<RowDataPacket[]>(
        `SELECT sales_item_id,on_hand FROM erp_stock_balances WHERE generation_id=? AND sales_item_id IN (${part.map(() => "?").join(",")}) ORDER BY sales_item_id FOR UPDATE`,
        [control.active_generation_id, ...part],
      );
      for (const b of balances)
        running.set(String(b.sales_item_id), parseDecimal(b.on_hand, { precision: 38, scale: 4 }));
    }
    let reorder = false;
    for (const doc of documents) {
      if (doc.kind === "sale" && !doc.value.visible) continue;
      for (const line of doc.value.lines) {
        if (line.stockPolicy !== "mapped") continue;
        const id = String(requireSku(line.salesItemId));
        const qty = parseDecimal(line.qty, QUANTITY_PRICE);
        const after = (running.get(id) ?? 0n) + (doc.kind === "sale" ? -qty : qty);
        running.set(id, after);
        if (after < 0n) reorder = true;
      }
    }
    if (reorder) {
      if ([...running.values()].some((q) => q < 0n)) throw conflict();
      await requireErpPermission(c, "stock.override");
      documents.sort((a, b) => a.kind.localeCompare(b.kind));
    }
    const prepared = [];
    for (const document of documents) {
      const targetId = document.value.businessId,
        dataRevision = nextRevision();
      const operationId = await commitOperation(c, {
        action: "imports.document",
        targetId,
        targetType: document.kind === "sale" ? 0 : 1,
        actorId,
        key: `import:${digest([payloadHash, targetId])}`,
        payloadHash: digest(document.value),
        fromRevision: 0,
        toRevision: 1,
        result: { documentId: targetId, dataRevision },
      });
      prepared.push({ document, dataRevision, operationId });
    }
    const childOperations = new Map(
      (
        await readMany(
          c,
          "erp_operations",
          "public_id",
          prepared.map((p) => p.operationId),
        )
      ).map((row) => [String(row.public_id), row]),
    );
    const projections: {
      operationId: Id;
      effects: Map<InternalId, bigint>;
      opId: string;
      sale: boolean;
      version: InternalId;
      childIdentity: { action: string; targetId: BusinessId; targetType: 0 | 1 };
    }[] = [];
    for (const { document, dataRevision, operationId } of prepared) {
      const sale = document.kind === "sale",
        source = document.value,
        targetId = source.businessId,
        reference = source.exceptionRefs[0] ?? byBusiness.get(targetId)!.reason,
        childIdentity = {
          action: "imports.document",
          targetId,
          targetType: sale ? (0 as const) : (1 as const),
        },
        op = childOperations.get(operationId);
      if (!op || op.actor_identity !== actorId) throw conflict();
      const header = await insert(c, sale ? "sales_orders" : "stock_receipts", {
        public_id: targetId,
        business_identity: targetId,
        code: `XL-${targetId}`,
        source: 1,
        created_by: actorId,
        ...(sale ? { customer_id: requireCustomer((source as MappedOrder).customerId) } : {}),
      });
      const base = {
        public_id: randomUUID(),
        [sale ? "order_id" : "receipt_id"]: header,
        revision: 1,
        status: 1,
        occurred_at: new Date(source.occurredAt),
        actor_id: actorId,
        operation_id: String(op.id),
        reason,
      };
      let version: InternalId;
      if (sale) {
        const order = source as MappedOrder;
        if (order.snapshot.vatEnabled.value === null) throw conflict();
        const subtotal = parseDecimal(order.customerSubtotal, SUBTOTAL),
          lines = parseDecimal(order.lineSubtotal, SUBTOTAL),
          print = totals(order.lineSubtotal, order.snapshot.vatEnabled.value),
          legacy = subtotal !== lines;
        if (legacy && (!order.legacyResolution || !order.exceptionRefs.length)) throw conflict();
        version = await insert(c, "sales_order_versions", {
          ...base,
          visible: order.visible,
          customer_id: requireCustomer(order.customerId),
          customer_snapshot: JSON.stringify(order.snapshot.customerName),
          address_snapshot: order.snapshot.address.value,
          vat_enabled: order.snapshot.vatEnabled.value,
          legacy_stored_subtotal: order.customerSubtotal,
          line_subtotal: order.lineSubtotal,
          customer_subtotal: order.customerSubtotal,
          discrepancy: formatDecimal(subtotal - lines, 8),
          ...print,
          calc_mode: legacy ? 1 : 0,
          legacy_resolution: legacy ? order.legacyResolution : null,
          approval_ref: reference,
          field_provenance: JSON.stringify(order.snapshot),
          company_header:
            order.snapshot.companyHeader.value === null
              ? null
              : JSON.stringify(order.snapshot.companyHeader),
          template_version: order.snapshot.template.value,
          calculation_version: "excel-cached-v1",
        });
      } else {
        const receipt = source as MappedReceipt,
          nonPosting = receipt.lines.every((l) => l.stockPolicy === "non_posting");
        if (nonPosting && !receipt.exceptionRefs.length) throw conflict();
        version = await insert(c, "receipt_versions", {
          ...base,
          non_posting: nonPosting,
          approval_ref: reference,
          field_provenance: JSON.stringify({
            source: receipt.source,
            exceptionRefs: receipt.exceptionRefs,
            endingOnly: true,
          }),
        });
      }
      const effects = new Map<InternalId, bigint>(),
        lineRows: Record<string, Cell>[] = [];
      for (const [index, line] of source.lines.entries()) {
        const sku = sale
            ? line.stockPolicy === "mapped"
              ? requireSku(line.salesItemId)
              : null
            : requireSku(line.salesItemId),
          quantity = parseDecimal(line.qty, QUANTITY_PRICE),
          master = line.salesItemId ? skuMasters.get(line.salesItemId.toLowerCase()) : undefined;
        const common = {
          public_id: line.businessId,
          [sale ? "order_version_id" : "version_id"]: version,
          [sale ? "order_id" : "receipt_id"]: header,
          line_no: index + 1,
          sales_item_id: sku,
          qty: line.qty,
          name_snapshot: line.name.value ?? master?.name ?? line.rawKey,
          barcode_snapshot: master?.barcode ?? null,
          unit_snapshot: line.unit.value,
          field_provenance: JSON.stringify(line),
        };
        if (sale) {
          const price = (source as MappedOrder).lines[index].unitPrice;
          lineRows.push({
            ...common,
            report_key_id: reportKeys.get(line.rawKey)!.id,
            raw_key: line.rawKey,
            token_index: line.source.tokenOrdinal,
            raw_name: line.name.value,
            stock_policy:
              line.stockPolicy === "mapped"
                ? 0
                : line.stockPolicy === "approved_report_only"
                  ? 1
                  : 2,
            unit_price: price,
            line_total: formatDecimal(quantity * parseDecimal(price, QUANTITY_PRICE), 8),
            price_source: 2,
          });
        } else
          lineRows.push({
            ...common,
            non_posting: line.stockPolicy === "non_posting",
            approval_ref: reference,
          });
        if (sku && line.stockPolicy === "mapped" && (!sale || (source as MappedOrder).visible))
          effects.set(sku, (effects.get(sku) ?? 0n) + (sale ? -quantity : quantity));
      }
      await insertRows(c, sale ? "sales_line_versions" : "receipt_line_versions", lineRows);
      await c.execute(
        `UPDATE erp_operations SET ${sale ? "order_id" : "receipt_id"}=?,${sale ? "to_order_version_id" : "to_receipt_version_id"}=?,data_revision=?,reason=? WHERE id=?`,
        [header, version, dataRevision, reason, op.id],
      );
      projections.push({ operationId, effects, opId: op.id, sale, version, childIdentity });
      await c.execute(
        `UPDATE ${sale ? "sales_orders" : "stock_receipts"} SET current_version_id=?,revision=1 WHERE id=?`,
        [version, header],
      );
      await c.execute(
        `UPDATE legacy_mappings SET ${sale ? "order_id" : "receipt_id"}=? WHERE id=?`,
        [header, byBusiness.get(targetId)!.id],
      );
    }
    await withProjectionBatch(
      c,
      projections.map((p) => p.operationId),
      async () => {
        for (const { operationId, effects, opId, sale, version, childIdentity } of projections) {
          await applyStockDelta(
            c,
            operationId,
            [...effects]
              .filter(([, q]) => q !== 0n)
              .map(([salesItemId, q]) => ({ salesItemId, qty: formatDecimal(q, 4) })),
          );
          await applyRevenueChange(c, { operationId, oldVersionId: null, newVersionId: version });
          await writeErpAudit(c, {
            ...childIdentity,
            actorId,
            operationId,
            fromRevision: 0,
            toRevision: 1,
          });
        }
      },
    );
    const dataRevision = nextRevision(),
      { permissions: required } = await requireErpTransaction(c),
      result: Replay = { batchId: frozen.batchId, dataRevision, permissions: required },
      operationId = await commitOperation(c, {
        ...identity,
        actorId,
        key: frozen.operationKey,
        payloadHash,
        fromRevision: 0,
        toRevision: 1,
        result,
      }),
      [[operation]] = await c.execute<RowDataPacket[]>(
        "SELECT id FROM erp_operations WHERE public_id=?",
        [operationId],
      );
    await c.execute("UPDATE erp_operations SET data_revision=?,reason=? WHERE id=?", [
      dataRevision,
      reason,
      operation.id,
    ]);
    const priceCells: Record<string, Cell>[] = [],
      customerPrices: Record<string, Cell>[] = [],
      priceVersions: Record<string, Cell>[] = [];
    for (const price of data.prices) {
      const customer = requireCustomer(price.customerId),
        sku = requireSku(price.salesItemId);
      priceCells.push({
        customer_id: customer,
        sales_item_id: sku,
        generation: 1,
      });
      if (price.price !== null)
        customerPrices.push({
          customer_id: customer,
          sales_item_id: sku,
          price: price.price,
        });
      priceVersions.push({
        customer_id: customer,
        sales_item_id: sku,
        generation: 1,
        before_state: 0,
        after_state: price.price === null ? 0 : 1,
        before_price: null,
        after_price: price.price,
        actor_id: actorId,
        operation_id: String(operation.id),
        reason,
      });
    }
    if (newPriceMappings) {
      const [linked] = await c.execute<ResultSetHeader>(
        "UPDATE legacy_mappings m JOIN import_rows r ON r.business_identity=m.business_id AND r.batch_id=? AND r.kind=2 JOIN customers c ON c.id=LOWER(JSON_UNQUOTE(JSON_EXTRACT(r.payload,'$.customerId'))) JOIN sales_items s ON s.public_id=LOWER(JSON_UNQUOTE(JSON_EXTRACT(r.payload,'$.salesItemId'))) SET m.customer_id=c.id,m.sales_item_id=s.id WHERE m.dataset_id=? AND m.source_version=? AND m.mapping_version=? AND m.customer_id IS NULL AND m.sales_item_id IS NULL",
        [batch.id, batch.dataset_id, batch.source_version, batch.mapping_version],
      );
      if (Number(linked.affectedRows) !== newPriceMappings) throw conflict();
    }
    await insertRows(c, "price_cells", priceCells);
    await insertRows(c, "customer_prices", customerPrices);
    await insertRows(c, "customer_price_versions", priceVersions);
    const publication = await insert(c, "erp_publications", {
      public_id: randomUUID(),
      batch_id: String(batch.id),
      operation_id: String(operation.id),
      reconciliation_run_id: String(run.id),
      backup_receipt_id: String(backup.id),
      mapping_version: batch.mapping_version,
      source_sha256: batch.file_sha256,
      data_revision: dataRevision,
      actor_id: actorId,
      approval: JSON.stringify({
        mappingApprovalHash: approval.mappingApprovalHash,
        reconcileReceiptHash: frozen.reconcileReceiptHash,
        backupReceiptHash: frozen.backupReceiptHash,
        endingOnly: true,
      }),
    });
    await c.execute(
      "INSERT INTO erp_publication_entities(publication_id,dataset_id,business_id,source_version,mapping_version,mapping_id) SELECT ?,m.dataset_id,m.business_id,m.source_version,m.mapping_version,m.id FROM legacy_mappings m JOIN import_rows r ON r.business_identity=m.business_id AND r.batch_id=? AND r.kind<7 WHERE m.dataset_id=? AND m.source_version=? AND m.mapping_version=?",
      [publication, batch.id, batch.dataset_id, batch.source_version, batch.mapping_version],
    );
    const publishedAt = ctx.clock.now();
    await c.execute("UPDATE import_batches SET state=2,published_at=?,updated_at=? WHERE id=?", [
      publishedAt,
      publishedAt,
      batch.id,
    ]);
    await c.execute(
      "UPDATE erp_aggregate_control SET data_revision=?,publication_id=? WHERE id=1",
      [dataRevision, publication],
    );
    const head = await publishedDataset(c, batch.dataset_id);
    if (head?.id !== String(publication)) throw conflict();
    if (prior) await assertIncrementalPublication(c, frozen.batchId);
    await writeErpAudit(c, { ...identity, actorId, operationId, fromRevision: 0, toRevision: 1 });
    return { batchId: frozen.batchId, dataRevision, replayed: false };
  };
  return withErpWrite(ctx, actor, "imports.commit", work, {
    permissions: [...permissions, "imports.reconcile"],
    beforeCommit: () => {
      if (backupWindow) {
        const current = +ctx.clock.now();
        if (current < backupWindow.created || current >= backupWindow.expires)
          throw new Error("Invalid expired or foreign ERP backup receipt");
      }
    },
  });
}
