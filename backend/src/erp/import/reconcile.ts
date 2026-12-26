import { manualJoin } from "../pricing";
import { createHash, randomUUID } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { AuthPrincipal } from "../../auth/service";
import { writeAudit } from "../../audit/repository";
import { ApiError } from "../../http/errors";
import type { BusinessId, EngineContext } from "../contracts";
import { parseDecimal, formatDecimal, QUANTITY_PRICE, SUBTOTAL } from "../decimal";
import { withErpWrite, requireErpTransaction, authorizeErpJob } from "../transaction";
import type {
  IdentityManifest,
  MappedWorkbook,
  Cell as RawCell,
  ReconcileResult,
  ReconcileScope,
  ReconcileComparison,
  MappedSku,
  MappedCustomer,
  MappedPrice,
  MappedOrder,
  MappedReceipt,
  MappedLine,
  MappedReceiptLine,
  Preflight,
} from "./contracts";
import { canonical, digest, identityKey, validateManifest, mappedFingerprint } from "./identity";
import { verifyCustomerSources } from "../customers/source";
import { legacyBarcode } from "./preflight";
import {
  verifyStoredManifest,
  matchesMappingSource,
  storedSource,
  IMPORT_KINDS as kinds,
  publishedDataset,
  requireActiveOrderCustomers,
  requireAppendOnly,
} from "./reimport";

const BASELINE = "excel-cached-v1",
  RECEIPT = "dual-baseline-v1";
const SHEETS = { orders: "Lịch Sử Đơn Hàng", stock: "Tồn Kho", receipts: "Nhập Kho" };
const quantitySpec = { precision: 38, scale: 4 };
const fail = () =>
  new ApiError(
    409,
    "RECONCILIATION_STALE",
    "Đối soát đã thay đổi hoặc bằng chứng không còn hợp lệ",
  );
const forbidden = () => new ApiError(403, "FORBIDDEN", "Bạn không sở hữu dữ liệu nhập");
function json<T = unknown>(value: unknown): T {
  try {
    return (typeof value === "string" ? JSON.parse(value) : value) as T;
  } catch {
    throw fail();
  }
}
const money = (value: string) => parseDecimal(value, SUBTOTAL),
  qty = (value: string) => parseDecimal(value, quantitySpec);
const fm = (value: bigint) => formatDecimal(value, 8),
  fq = (value: bigint) => formatDecimal(value, 4);
type Payloads = {
  0: MappedCustomer;
  1: MappedSku;
  2: MappedPrice;
  3: MappedOrder;
  4: MappedReceipt;
  5: MappedLine & { parentBusinessId: BusinessId };
  6: MappedReceiptLine & { parentBusinessId: BusinessId };
};
type Stored = {
  [K in keyof Payloads]: {
    id: string;
    kind: K;
    payload: Payloads[K];
    identity: string;
    fingerprint: string;
    source: { sheet: string; row: number; column: number | null; tokenOrdinal: number | null };
  };
}[keyof Payloads];
type Exception = {
  sourceId: string;
  kind: number;
  expected: string | null;
  actual: string | null;
  reference: string | null;
  evidence: unknown;
};
type Loaded = {
  batch: RowDataPacket;
  approval: {
    payloadDigestVersion: string;
    payloadHash: string;
    mappingProvenance: MappedWorkbook["provenance"];
    mappingApprovalHash: string;
    jobId: string | null;
  };
  preflight: Preflight;
  records: Stored[];
  stopped: Set<string>;
  cells: Map<string, RawCell>;
  revision: string;
  generation: string;
  sourceDigest: string;
  rowStateDigest: string;
  lineageDigest: string;
  publicationId: string | null;
  manifest: IdentityManifest;
};
type ScopeTotals = {
  customerIdentities: Map<string, bigint>;
  customers: Map<string, bigint>;
  products: Map<string, { qty: bigint; amount: bigint }>;
  sold: Map<string, bigint>;
  customerSubtotal: bigint;
  productSubtotal: bigint;
  revenueQty: bigint;
  stockSoldQty: bigint;
  reportOnlyQty: bigint;
  reportOnlyAmount: bigint;
};
function fresh(): ScopeTotals {
  return {
    customerIdentities: new Map(),
    customers: new Map(),
    products: new Map(),
    sold: new Map(),
    customerSubtotal: 0n,
    productSubtotal: 0n,
    revenueQty: 0n,
    stockSoldQty: 0n,
    reportOnlyQty: 0n,
    reportOnlyAmount: 0n,
  };
}
function cellKey(sheet: string, row: number, column: string) {
  return JSON.stringify([sheet, row, column]);
}
function sourceNeeded(cell: RawCell) {
  const column = cell.address.replace(/\d+$/, "");
  return (
    (cell.sheet === SHEETS.orders && /^(?:[A-E]|[G-S])$/.test(column)) ||
    (cell.sheet === SHEETS.stock && /^[B-G]$/.test(column)) ||
    (cell.sheet === SHEETS.receipts && /^[B-F]$/.test(column))
  );
}
async function load(
  c: PoolConnection,
  batchId: BusinessId,
  manifest?: IdentityManifest,
): Promise<Loaded> {
  const auth = await requireErpTransaction(c);
  if (!auth.permissions.some((p) => p === "imports.reconcile" || p === "imports.commit"))
    throw forbidden();
  const [[batch]] = await c.execute<RowDataPacket[]>(
    "SELECT * FROM import_batches WHERE file_version_id=? FOR UPDATE",
    [batchId],
  );
  if (!batch) throw fail();
  if (batch.owner_id !== auth.actorId) throw forbidden();
  const approval = json<Loaded["approval"]>(batch.approval),
    preflight = json<Preflight>(batch.preflight);
  if (Boolean(batch.job_id) !== Boolean(approval?.jobId)) throw fail();
  if (batch.job_id) {
    const [[job]] = await c.execute<RowDataPacket[]>("SELECT public_id FROM erp_jobs WHERE id=?", [
      batch.job_id,
    ]);
    if (!job || job.public_id !== approval.jobId) throw fail();
    await authorizeErpJob(c, job.public_id as BusinessId);
  }
  if (![1, 2].includes(Number(batch.state))) throw fail();
  if (
    preflight?.ok !== true ||
    !Array.isArray(preflight.issues) ||
    preflight.issues.length !== 0 ||
    preflight.sourceSha256 !== batch.file_sha256 ||
    approval?.payloadDigestVersion !== "staged-json-v3" ||
    approval.mappingProvenance?.sourceSha256 !== batch.file_sha256 ||
    approval.mappingProvenance?.mappingVersion !== batch.mapping_version ||
    !/^[a-f0-9]{64}$/.test(approval.mappingApprovalHash ?? "")
  )
    throw fail();
  if (manifest) {
    validateManifest(manifest);
    if (
      manifest.datasetId.toLowerCase() !== batch.dataset_id ||
      manifest.sourceSha256 !== batch.file_sha256 ||
      manifest.sourceVersion !== batch.source_version ||
      manifest.mappingVersion !== batch.mapping_version ||
      manifest.importerVersion !== batch.importer_version
    )
      throw fail();
    const entries = manifest.rows.map((row) => ({
      ...row,
      businessId: row.businessId?.toLowerCase() ?? null,
      source: { ...row.source },
      ...(row.kind === "order" ? { hidden: Boolean(row.hidden) } : {}),
    }));
    const normalized = {
      ...manifest,
      datasetId: manifest.datasetId.toLowerCase(),
      rows: entries.sort((a, b) => (identityKey(a) < identityKey(b) ? -1 : 1)),
    };
    if (digest(normalized) !== batch.manifest_sha256) throw fail();
  }
  const [[control]] = await c.execute<RowDataPacket[]>(
    "SELECT data_revision,active_generation_id,publication_id FROM erp_aggregate_control WHERE id=1 FOR UPDATE",
  );
  if (!control) throw fail();
  const records: Stored[] = [],
    cells = new Map<string, RawCell>(),
    hash = createHash("sha256").update("["),
    stateHash = createHash("sha256").update("[");
  let last = "0",
    count = 0;
  for (;;) {
    const [rows] = await c.execute<RowDataPacket[]>(
      "SELECT id,sheet,row_no,column_ref,kind,token_ordinal,business_identity,fingerprint,raw_part_hash,state,CAST(issues AS CHAR) issues,CAST(payload AS CHAR) payload FROM import_rows WHERE batch_id=? AND id>? ORDER BY id LIMIT 200 LOCK IN SHARE MODE",
      [batch.id, last],
    );
    if (!rows.length) break;
    for (const row of rows) {
      const payload = json(row.payload),
        kind = Number(row.kind),
        r = Number(row.row_no),
        ordinal = Number(row.token_ordinal);
      const issues = row.issues === null ? null : json(row.issues);
      if (Number(row.state) !== 0 || (issues !== null && digest(issues) !== digest([])))
        throw fail();
      if (count) stateHash.update(",");
      stateHash.update(canonical([String(row.id), Number(row.state), issues]));
      if (count++) hash.update(",");
      hash.update(
        canonical([
          row.sheet,
          r,
          row.column_ref,
          kind,
          ordinal,
          row.business_identity,
          row.fingerprint,
          row.raw_part_hash,
          payload,
        ]),
      );
      if (kind === 7) {
        const cell = payload as RawCell;
        if (
          cell.sheet !== row.sheet ||
          cell.address !== row.column_ref + r ||
          cell.rawPartHash !== row.raw_part_hash ||
          digest(cell) !== row.fingerprint
        )
          throw fail();
        if (sourceNeeded(cell)) cells.set(cellKey(row.sheet, r, row.column_ref), cell);
      } else {
        if (!kinds[kind] || !row.business_identity) throw fail();
        const source = storedSource(row);
        if (!source) throw fail();
        records.push({
          id: String(row.id),
          kind,
          payload,
          identity: row.business_identity,
          fingerprint: row.fingerprint,
          source,
        } as Stored);
      }
      last = String(row.id);
    }
  }
  const sourceDigest = hash.update("]").digest("hex");
  if (sourceDigest !== approval.payloadHash || String(count) !== String(batch.checkpoint))
    throw fail();
  if (preflight.skuCount !== records.filter((r) => r.kind === 1).length) throw fail();
  const stopped = new Set<string>();
  const customerIds = records.filter((r) => r.kind === 0).map((r) => r.identity);
  for (let start = 0; start < customerIds.length; start += 200) {
    const part = customerIds.slice(start, start + 200),
      [customers] = await c.execute<RowDataPacket[]>(
        `SELECT id,code_provenance,deleted_at,active FROM customers WHERE id IN (${part.map(() => "?").join(",")}) LOCK IN SHARE MODE`,
        part,
      );
    for (const row of customers) if (row.active !== 1) stopped.add(row.id.toLowerCase());
    if (
      customers.some(
        (customer) =>
          customer.code_provenance !== "excel_import" ||
          (Number(batch.state) === 1 && customer.deleted_at !== null),
      )
    )
      throw fail();
  }
  const lineageHash = createHash("sha256");
  const checkedManifests = new Set<string>();
  let approvalRef: string | undefined;
  for (let start = 0; start < records.length; start += 200) {
    const rows = records.slice(start, start + 200),
      ids = rows.map((r) => r.identity),
      [mappings] = await c.execute<RowDataPacket[]>(
        "SELECT m.*,s.business_identity source_identity,s.kind source_kind,s.fingerprint source_fingerprint,s.sheet source_sheet,s.row_no source_row,s.column_ref source_column,s.token_ordinal source_token,s.payload source_payload,b.id origin_batch,b.manifest_sha256 origin_manifest,b.importer_version origin_importer,b.dataset_id origin_dataset,b.source_version origin_version,b.mapping_version origin_mapping,b.owner_id origin_owner,b.file_sha256 origin_sha FROM legacy_mappings m JOIN import_rows s ON s.id=m.source_row_id JOIN import_batches b ON b.id=s.batch_id WHERE m.dataset_id=? AND m.source_version=? AND m.mapping_version=? AND m.business_id IN (" +
          ids.map(() => "?").join(",") +
          ") LOCK IN SHARE MODE",
        [batch.dataset_id, batch.source_version, batch.mapping_version, ...ids],
      );
    const byId = new Map(mappings.map((r) => [r.business_id, r]));
    for (const r of rows) {
      const mapping = byId.get(r.identity);
      if (
        !mapping ||
        mapping.fingerprint !== r.fingerprint ||
        Number(mapping.entity_type) !== (r.kind > 4 ? 5 : r.kind)
      )
        throw fail();
      if (approvalRef !== undefined && approvalRef !== mapping.reason) throw fail();
      approvalRef = mapping.reason;
      await verifyStoredManifest(
        c,
        checkedManifests,
        mapping.origin_batch,
        mapping.origin_manifest,
        {
          datasetId: mapping.origin_dataset,
          sourceSha256: mapping.origin_sha,
          sourceVersion: mapping.origin_version,
          mappingVersion: mapping.origin_mapping,
          importerVersion: mapping.origin_importer,
          approvalRef: mapping.reason,
        },
        fail,
      );
      const entry = json<{
          kind: string;
          source: Stored["source"];
          businessId: string;
          fingerprint: string;
          hidden?: boolean;
        }>(mapping.evidence),
        origin = json<Payloads[keyof Payloads]>(mapping.source_payload);
      if (
        !entry ||
        !entry.source ||
        entry.kind !== kinds[r.kind] ||
        entry.businessId !== r.identity ||
        entry.fingerprint !== r.fingerprint ||
        !matchesMappingSource(mapping, kinds[r.kind], entry.source, origin.source) ||
        !mapping.approved_by ||
        !mapping.approved_at ||
        !mapping.reason?.trim() ||
        mapping.approved_by !== mapping.origin_owner ||
        mapping.origin_dataset !== batch.dataset_id ||
        mapping.origin_version !== batch.source_version ||
        mapping.origin_mapping !== batch.mapping_version ||
        mapping.source_identity !== r.identity ||
        Number(mapping.source_kind) !== r.kind ||
        mapping.source_fingerprint !== r.fingerprint ||
        mappedFingerprint(origin) !== r.fingerprint ||
        mappedFingerprint(r.payload) !== r.fingerprint ||
        (r.kind === 3 &&
          (Boolean(entry.hidden) !== !r.payload.visible ||
            !("visible" in origin) ||
            origin.visible !== r.payload.visible))
      )
        throw fail();
      lineageHash.update(canonical({ ...mapping, evidence: entry, source_payload: origin }));
    }
  }
  const children = new Map<string, Stored[]>(),
    documents = new Set(records.filter((r) => r.kind === 3 || r.kind === 4).map((r) => r.identity));
  for (const row of records)
    if (row.kind === 5 || row.kind === 6) {
      if (!documents.has(row.payload.parentBusinessId)) throw fail();
      const group = children.get(row.payload.parentBusinessId) ?? [];
      group.push(row);
      children.set(row.payload.parentBusinessId, group);
    }
  for (const row of records)
    if (row.kind === 3 || row.kind === 4) {
      const lines = (children.get(row.identity) ?? []).sort(
          (a, b) => (a.source.tokenOrdinal ?? 0) - (b.source.tokenOrdinal ?? 0),
        ),
        digests = (row.payload as unknown as { lineDigests: unknown }).lineDigests;
      if (
        Object.hasOwn(row.payload, "lines") ||
        !Array.isArray(digests) ||
        digests.length !== lines.length ||
        !lines.length ||
        lines.some(
          (line, i) =>
            line.fingerprint !== digests[i] ||
            line.kind !== row.kind + 2 ||
            line.source.sheet !== row.source.sheet ||
            line.source.row !== row.source.row,
        )
      )
        throw fail();
      if (row.kind === 3)
        row.payload.lines = lines.map((line) => {
          if (line.kind !== 5) throw fail();
          const { parentBusinessId, ...payload } = line.payload;
          return payload;
        });
      else
        row.payload.lines = lines.map((line) => {
          if (line.kind !== 6) throw fail();
          const { parentBusinessId, ...payload } = line.payload;
          return payload;
        });
    }
  return {
    batch,
    approval,
    preflight,
    records,
    stopped,
    cells,
    revision: String(control.data_revision),
    generation: String(control.active_generation_id),
    sourceDigest,
    rowStateDigest: stateHash.update("]").digest("hex"),
    lineageDigest: lineageHash.digest("hex"),
    manifest: {
      datasetId: batch.dataset_id,
      sourceSha256: batch.file_sha256,
      sourceVersion: batch.source_version,
      importerVersion: batch.importer_version,
      mappingVersion: batch.mapping_version,
      approvalRef: approvalRef ?? "",
      rows: records.map(
        (r) =>
          ({
            kind: kinds[r.kind],
            source: r.source,
            businessId: r.identity,
            fingerprint: r.fingerprint,
            ...(r.kind === 3 ? { hidden: !r.payload.visible } : {}),
          }) as IdentityManifest["rows"][number],
      ),
    },
    publicationId: control.publication_id === null ? null : String(control.publication_id),
  };
}
function add(map: Map<string, bigint>, key: string, value: bigint) {
  map.set(key, (map.get(key) ?? 0n) + value);
}
function product(scope: ScopeTotals, key: string, q: bigint, amount: bigint) {
  const prev = scope.products.get(key) ?? { qty: 0n, amount: 0n };
  scope.products.set(key, { qty: prev.qty + q, amount: prev.amount + amount });
  scope.productSubtotal += amount;
  scope.revenueQty += q;
}
function scopeResult(s: ScopeTotals): ReconcileScope {
  return {
    customerSubtotal: fm(s.customerSubtotal),
    productSubtotal: fm(s.productSubtotal),
    revenueQty: fq(s.revenueQty),
    stockSoldQty: fq(s.stockSoldQty),
    reportOnlyQty: fq(s.reportOnlyQty),
    reportOnlyAmount: fm(s.reportOnlyAmount),
  };
}
function compute(l: Loaded) {
  const pending = new Set<string>(),
    exceptions: Exception[] = [],
    customerMonths: ReconcileComparison[] = [],
    products: ReconcileComparison[] = [],
    stock: ReconcileComparison[] = [];
  const get = (sheet: string, row: number, col: string) => l.cells.get(cellKey(sheet, row, col)),
    text = (sheet: string, row: number, col: string) =>
      String(get(sheet, row, col)?.value ?? "").trim();
  const number = (sheet: string, row: number, col: string, scale: 4 | 8) => {
    const cell = get(sheet, row, col);
    if (
      !cell ||
      cell.value === null ||
      cell.value.trim() === "" ||
      cell.type === "e" ||
      cell.type === "b"
    )
      throw fail();
    return parseDecimal(cell.value, scale === 4 ? quantitySpec : SUBTOTAL);
  };
  const checkReportGap = (start: number, end: number, lastColumn: string) => {
    if (lastColumn === "S")
      for (const cell of l.cells.values()) {
        if (cell.sheet !== SHEETS.orders || cell.value?.trim() !== "Tổng cộng") continue;
        const match = /^G(\d+)$/.exec(cell.address);
        if (match && Number(match[1]) >= start) end = Math.min(end, Number(match[1]));
      }
    for (const cell of l.cells.values()) {
      if (cell.sheet !== SHEETS.orders) continue;
      const match = /^([G-S])(\d+)$/.exec(cell.address);
      if (
        match &&
        match[1] <= lastColumn &&
        Number(match[2]) >= start &&
        Number(match[2]) < end &&
        (cell.value?.trim() || cell.formula)
      )
        pending.add(`REPORT_BASELINE_GAP:${cell.address}`);
    }
  };
  const yearMatch = /\b(\d{4})\s*$/.exec(text(SHEETS.orders, 2, "G"));
  if (!yearMatch) throw fail();
  const year = Number(yearMatch[1]);
  const sourceVisible = fresh(),
    sourceAll = fresh(),
    visible = fresh(),
    all = fresh(),
    incoming = new Map<string, bigint>(),
    skuById = new Map(
      l.records.filter((r) => r.kind === 1).map((r) => [r.identity.toLowerCase(), r.payload]),
    );
  const orders = l.records.filter((r) => r.kind === 3),
    receipts = l.records.filter((r) => r.kind === 4),
    lines = new Map<string, Stored>();
  for (const row of l.records.filter((r) => r.kind === 5 || r.kind === 6))
    lines.set(identityKey({ kind: kinds[row.kind], source: row.source }), row);
  let native = 0n;
  const prices = new Map(
    l.records
      .filter((r) => r.kind === 2)
      .map((r) => [
        `${r.payload.customerId?.toLowerCase()}:${r.payload.salesItemId?.toLowerCase()}`,
        r.payload.price,
      ]),
  );
  const compare = (
    target: ReconcileComparison[],
    code: string,
    key: string,
    expected: bigint,
    actual: bigint,
    source: bigint,
    scale: 4 | 8,
  ) => {
    target.push({
      key,
      expected: formatDecimal(expected, scale),
      actual: formatDecimal(actual, scale),
      source: formatDecimal(source, scale),
    });
    if (expected !== actual || source !== actual) pending.add(`${code}:${key}`);
  };
  const exception = (
    row: Stored,
    kind: number,
    expected: string | null,
    actual: string | null,
    reference: unknown,
    evidence: unknown,
  ) => {
    const ref =
      typeof reference === "string" && reference.trim() && reference.length <= 191
        ? reference
        : null;
    if (!ref) pending.add(`UNAPPROVED_EXCEPTION:${row.source.sheet}:${row.source.row}:${kind}`);
    exceptions.push({
      sourceId: row.id,
      kind,
      expected,
      actual,
      reference: ref,
      evidence: {
        originSourceFingerprint: row.fingerprint,
        businessIdentity: row.identity,
        decisionVersion: 1,
        approvalRef: ref,
        decision: evidence,
      },
    });
  };
  for (const row of orders) {
    if (row.payload.snapshot.vatEnabled.value === null)
      pending.add(`CUSTOMER_VAT_REQUIRED:${row.id}`);
    const o = row.payload,
      r = row.source.row,
      rawDate = get(SHEETS.orders, r, "A"),
      rawName = text(SHEETS.orders, r, "B"),
      rawInfo = String(get(SHEETS.orders, r, "D")?.value ?? ""),
      rawVisible = text(SHEETS.orders, r, "E");
    if (!rawDate || !["1", "0", "True", "False"].includes(rawVisible)) throw fail();
    let occurred: string;
    try {
      if (rawDate.type === "n") {
        const match = /^(\d{1,7})(?:\.(\d{1,20}))?$/.exec(rawDate.value ?? "");
        if (!match) throw fail();
        const days = BigInt(match[1]),
          fraction = match[2] ?? "",
          den = 10n ** BigInt(fraction.length),
          ms = (BigInt(fraction || "0") * 86400000n + den / 2n) / den;
        if (!l.approval.mappingProvenance.date1904 && days === 60n) throw fail();
        const epoch = l.approval.mappingProvenance.date1904
          ? Date.UTC(1904, 0, 1)
          : Date.UTC(1899, 11, days < 60n ? 31 : 30);
        occurred = new Date(epoch + Number(days * 86400000n + ms) - 7 * 3600000).toISOString();
      } else {
        let v = rawDate.value!;
        if (/^\d{4}-\d\d-\d\d$/.test(v)) v += "T00:00:00";
        if (!/(?:Z|[+-]\d\d:\d\d)$/.test(v)) v += "+07:00";
        occurred = new Date(v).toISOString();
      }
    } catch {
      throw fail();
    }
    if (
      occurred !== o.occurredAt ||
      !rawInfo.endsWith("|") ||
      !Array.isArray(o.lines) ||
      Boolean(o.visible) !== ["1", "True"].includes(rawVisible)
    )
      throw fail();
    const local = new Date(Date.parse(occurred) + 7 * 3600000).toISOString(),
      selected = Number(local.slice(0, 4)) === year,
      month = local.slice(5, 7),
      customerKey = `${rawName}:${month}`;
    const customer = l.records.find(
      (r) => r.kind === 0 && r.identity.toLowerCase() === o.customerId?.toLowerCase(),
    );
    if (!customer || customer.kind !== 0) throw fail();
    const known = l.records.filter((r) => r.kind === 0 && r.payload.name.trim() === rawName);
    if (
      known.length &&
      !known.some((r) => r.identity.toLowerCase() === o.customerId?.toLowerCase())
    )
      pending.add(`CUSTOMER_IDENTITY:${row.id}`);
    const c = number(SHEETS.orders, r, "C", 8),
      mappedC = money(o.customerSubtotal),
      tokens = rawInfo.split("|").filter((t) => t.trim());
    if (tokens.length !== o.lines.length) throw fail();
    let sum = 0n;
    for (const [index, token] of tokens.entries()) {
      const [key, q, p, ...extra] = token.split(",");
      if (extra.length || q === undefined || p === undefined) throw fail();
      const rawQ = qty(q.trim()),
        rawP = parseDecimal(p.trim(), QUANTITY_PRICE),
        rawAmount = rawQ * rawP;
      if (rawQ <= 0n || rawP < 0n) throw fail();
      const line = o.lines[index],
        lineRow = lines.get(identityKey({ kind: "order_line", source: line.source }));
      if (
        !lineRow ||
        digest({ ...line, parentBusinessId: o.businessId }) !== digest(lineRow.payload) ||
        line.rawKey !== key ||
        qty(line.qty) !== rawQ ||
        parseDecimal(line.unitPrice, QUANTITY_PRICE) !== rawP
      )
        throw fail();
      const reportOnly = line.stockPolicy === "approved_report_only",
        id = line.salesItemId?.toLowerCase();
      if ((reportOnly && id) || (!reportOnly && (!id || !skuById.has(id)))) throw fail();
      for (const scope of [all, ...(o.visible ? [visible] : [])]) {
        if (!reportOnly) {
          if (!id) throw fail();
          add(scope.sold, id, rawQ);
          scope.stockSoldQty += rawQ;
        }
        if (selected) {
          product(
            scope,
            line.rawKey,
            qty(line.qty),
            qty(line.qty) * parseDecimal(line.unitPrice, QUANTITY_PRICE),
          );
          if (reportOnly) {
            scope.reportOnlyQty += rawQ;
            scope.reportOnlyAmount += rawAmount;
          }
        }
      }
      for (const scope of [sourceAll, ...(o.visible ? [sourceVisible] : [])])
        if (selected) product(scope, key, rawQ, rawAmount);
      if (selected && o.visible && !reportOnly) {
        if (!id) throw fail();
        const sku = skuById.get(id),
          override = prices.get(`${o.customerId?.toLowerCase()}:${id}`),
          price = override ?? sku?.defaultPrice;
        if (!price) throw fail();
        native += rawQ * parseDecimal(price, QUANTITY_PRICE);
      }
      if (reportOnly)
        exception(lineRow, 1, null, fm(rawAmount), o.exceptionRefs[0], {
          origin: "excel",
          rawKey: line.rawKey,
          qty: line.qty,
          amount: fm(rawAmount),
          approval: o.exceptionRefs,
        });
      sum += rawAmount;
    }
    if (sum !== money(o.lineSubtotal)) throw fail();
    if (selected) {
      for (const scope of [all, ...(o.visible ? [visible] : [])]) {
        add(scope.customerIdentities, `${o.customerId!.toLowerCase()}:${month}`, mappedC);
        add(scope.customers, customerKey, mappedC);
        scope.customerSubtotal += mappedC;
      }
      for (const scope of [sourceAll, ...(o.visible ? [sourceVisible] : [])]) {
        add(scope.customers, customerKey, c);
        add(scope.customerIdentities, `${o.customerId!.toLowerCase()}:${month}`, c);
        scope.customerSubtotal += c;
      }
    }
    if (c !== sum)
      exception(
        row,
        0,
        fm(c),
        fm(sum),
        o.legacyResolution === "accepted_excel_origin" ? o.exceptionRefs[0] : null,
        {
          origin: "excel",
          storedSubtotal: fm(c),
          lineSubtotal: fm(sum),
          discrepancy: fm(c - sum),
          approval: o.exceptionRefs,
        },
      );
  }
  for (const row of receipts) {
    const r = row.payload,
      s = row.source.row,
      q = number(SHEETS.receipts, s, "F", 4);
    if (q < 0n || r.lines.length !== 1) throw fail();
    const line = r.lines[0],
      stored = lines.get(identityKey({ kind: "receipt_line", source: line.source }));
    if (
      !stored ||
      digest({ ...line, parentBusinessId: r.businessId }) !== digest(stored.payload) ||
      qty(line.qty) !== q ||
      !line.salesItemId ||
      !skuById.has(line.salesItemId.toLowerCase())
    )
      throw fail();
    if (q === 0n) {
      if (line.stockPolicy !== "non_posting") throw fail();
      exception(row, 2, "0", "0", r.exceptionRefs[0], {
        origin: "excel",
        nonPosting: true,
        qty: "0",
        approval: r.exceptionRefs,
      });
      continue;
    }
    if (line.stockPolicy !== "mapped") throw fail();
    add(incoming, line.salesItemId.toLowerCase(), q);
  }
  let expectedCustomer = 0n;
  for (const [label, actual, source] of [
    ["ALL", all, sourceAll],
    ["VISIBLE", visible, sourceVisible],
  ] as const) {
    for (const key of new Set([
      ...actual.customerIdentities.keys(),
      ...source.customerIdentities.keys(),
    ]))
      if ((actual.customerIdentities.get(key) ?? 0n) !== (source.customerIdentities.get(key) ?? 0n))
        pending.add(`${label}_CUSTOMER_UUID:${key}`);
    for (const key of new Set([...actual.customers.keys(), ...source.customers.keys()]))
      if ((actual.customers.get(key) ?? 0n) !== (source.customers.get(key) ?? 0n))
        pending.add(`${label}_CUSTOMER_SOURCE:${key}`);
    for (const key of new Set([...actual.products.keys(), ...source.products.keys()])) {
      const a = actual.products.get(key) ?? { qty: 0n, amount: 0n },
        s = source.products.get(key) ?? { qty: 0n, amount: 0n };
      if (a.qty !== s.qty || a.amount !== s.amount) pending.add(`${label}_PRODUCT_SOURCE:${key}`);
    }
  }
  const customerKeys = new Set<string>();
  let customerEnd = 4;
  for (
    ;
    text(SHEETS.orders, customerEnd, "G") && text(SHEETS.orders, customerEnd, "G") !== "Tổng cộng";
    customerEnd++
  ) {
    const row = customerEnd;
    const name = text(SHEETS.orders, row, "G");
    for (let m = 1; m <= 12; m++) {
      const key = `${name}:${String(m).padStart(2, "0")}`;
      if (customerKeys.has(key)) throw fail();
      customerKeys.add(key);
      const value = number(SHEETS.orders, row, String.fromCharCode(71 + m), 8);
      expectedCustomer += value;
      compare(
        customerMonths,
        "CUSTOMER_BASELINE",
        key,
        value,
        visible.customers.get(key) ?? 0n,
        sourceVisible.customers.get(key) ?? 0n,
        8,
      );
    }
  }
  if (text(SHEETS.orders, customerEnd, "G") !== "Tổng cộng") checkReportGap(customerEnd, 35, "S");
  for (const key of visible.customers.keys())
    if (!customerKeys.has(key)) pending.add(`CUSTOMER_BASELINE_MISSING:${key}`);
  let expectedProduct = 0n;
  const productKeys = new Set<string>();
  let productEnd = 36;
  for (; text(SHEETS.orders, productEnd, "G"); productEnd++) {
    const row = productEnd;
    const key = String(get(SHEETS.orders, row, "G")?.value ?? "");
    if (productKeys.has(key)) throw fail();
    productKeys.add(key);
    const q = number(SHEETS.orders, row, "I", 4),
      amount = number(SHEETS.orders, row, "J", 8),
      actual = visible.products.get(key) ?? { qty: 0n, amount: 0n },
      source = sourceVisible.products.get(key) ?? { qty: 0n, amount: 0n };
    expectedProduct += amount;
    compare(products, "PRODUCT_BASELINE", `${key}:qty`, q, actual.qty, source.qty, 4);
    compare(products, "PRODUCT_BASELINE", `${key}:amount`, amount, actual.amount, source.amount, 8);
  }
  checkReportGap(productEnd, Infinity, "J");
  for (const [key, value] of visible.products)
    if (!productKeys.has(key) && (value.qty !== 0n || value.amount !== 0n))
      pending.add(`PRODUCT_BASELINE_MISSING:${key}`);
  const stockMismatches: BusinessId[] = [],
    seenStock = new Set<string>();
  for (let row = 4; text(SHEETS.stock, row, "C"); row++) {
    const barcode = get(SHEETS.stock, row, "B"),
      code = legacyBarcode(barcode);
    if (
      code === null &&
      !((barcode?.type !== "e" && !barcode?.value) || /^#?n\/a$/i.test(barcode?.value ?? ""))
    ) {
      pending.add(`STOCK_IDENTITY:${row}`);
      continue;
    }
    const name = text(SHEETS.stock, row, "C"),
      candidates = [...skuById].filter(
        ([, sku]) => sku.name.trim() === name && (code ? sku.barcode === code : !sku.barcode),
      );
    if (candidates.length !== 1) {
      pending.add(`STOCK_IDENTITY:${row}`);
      continue;
    }
    const [id] = candidates[0];
    if (seenStock.has(id)) throw fail();
    seenStock.add(id);
    const received = incoming.get(id) ?? 0n,
      sold = visible.sold.get(id) ?? 0n,
      ending = received - sold,
      values = [
        ["received", number(SHEETS.stock, row, "E", 4), received],
        ["sold", number(SHEETS.stock, row, "F", 4), sold],
        ["ending", number(SHEETS.stock, row, "G", 4), ending],
      ] as const;
    let bad = false;
    for (const [field, expected, actual] of values) {
      stock.push({
        key: `${id}:${field}`,
        expected: fq(expected),
        actual: fq(actual),
        source: fq(actual),
      });
      if (expected !== actual) bad = true;
    }
    if (bad) stockMismatches.push(id as BusinessId);
  }
  for (const id of skuById.keys())
    if (!seenStock.has(id)) {
      pending.add(`STOCK_BASELINE_MISSING:${id}`);
      stockMismatches.push(id as BusinessId);
    }
  const result: Omit<ReconcileResult, "receiptHash"> = {
    ...scopeResult(visible),
    ok: pending.size === 0 && stockMismatches.length === 0,
    discrepancy: fm(visible.customerSubtotal - visible.productSubtotal),
    stockMismatches: stockMismatches.sort(),
    pending: [...pending].sort(),
    endingOnly: true,
    dataRevision: l.revision,
    customerMonthCellsCompared: customerMonths.length,
    productKeysCompared: productKeys.size,
    skuRowsCompared: seenStock.size,
    scopes: { visible: scopeResult(visible), all: scopeResult(all) },
    nativeSimulation: {
      subtotal: fm(native),
      excludedReportOnlyQty: fq(visible.reportOnlyQty),
      policy: "q2-positive-v1",
    },
    comparisons: { customerMonths, products, stock },
  };
  return {
    result,
    exceptions,
    expectedCustomer: fm(expectedCustomer),
    expectedProduct: fm(expectedProduct),
    customerIdentityMonths: {
      visible: [...visible.customerIdentities].map(([key, value]) => [key, fm(value)]),
      all: [...all.customerIdentities].map(([key, value]) => [key, fm(value)]),
    },
    customerAliases: orders.flatMap((r) => {
      const sourceName = text(SHEETS.orders, r.source.row, "B"),
        customer = l.records.find(
          (c) => c.kind === 0 && c.identity.toLowerCase() === r.payload.customerId?.toLowerCase(),
        );
      return customer?.kind === 0 && sourceName !== customer.payload.name.trim()
        ? [
            [
              r.id,
              sourceName,
              customer.identity,
              customer.payload.name,
              l.approval.mappingApprovalHash,
            ],
          ]
        : [];
    }),
  };
}

// The utf8mb4_bin report-key index pads trailing ASCII spaces on both engines.
const reportKeyIndexIdentity = (key: string) => key.replace(/ +$/u, "");

async function assessReportKeys(c: PoolConnection, stagedKeys: Set<string>, pending: Set<string>) {
  const indexed = new Set<string>();
  for (const key of stagedKeys) {
    const identity = reportKeyIndexIdentity(key);
    if (indexed.has(identity)) pending.add(`REPORT_KEY_COLLISION:${identity}`);
    indexed.add(identity);
  }
  const keys = [...stagedKeys],
    existing: RowDataPacket[] = [];
  for (let start = 0; start < keys.length; start += 200) {
    const part = keys.slice(start, start + 200),
      [rows] = await c.execute<RowDataPacket[]>(
        `SELECT id,raw_identity,sales_item_id FROM erp_report_keys WHERE raw_identity IN (${part.map(() => "?").join(",")}) LOCK IN SHARE MODE`,
        part,
      );
    for (const row of rows) {
      if (!stagedKeys.has(row.raw_identity))
        pending.add(`REPORT_KEY_COLLISION:${reportKeyIndexIdentity(row.raw_identity)}`);
      else existing.push(row);
    }
  }
  return existing;
}

type RetainedPrice = { identity: string; generation: string; price: string | null };
const priceText = (price: string | null) =>
  price === null ? null : formatDecimal(parseDecimal(price, QUANTITY_PRICE), 4);

// Only a contiguous, audited chain from the imported or retained price can explain a live difference.
async function importedPrice(
  c: PoolConnection,
  row: RowDataPacket,
  custom: boolean,
  pending: Set<string>,
  proof: unknown[],
  retained?: RetainedPrice,
) {
  const live = custom ? row.price : row.default_price;
  if (!retained && String(row.price_revision) === "1") return live;
  const [versions] = await c.execute<RowDataPacket[]>(
    custom
      ? `SELECT v.generation revision,v.before_price oldPrice,v.after_price newPrice,o.public_id operation
     FROM customer_price_versions v JOIN sales_items s ON s.id=v.sales_item_id
     LEFT JOIN erp_operations o ON o.id=v.operation_id AND (o.action='pricing.customer' OR (o.action='pricing.manual' AND v.after_price IS NULL))
       AND o.target_identity=s.public_id AND o.actor_id=v.actor_id AND o.reason=v.reason
       AND o.from_revision=v.generation-1 AND o.to_revision=v.generation AND o.state=1
     WHERE v.customer_id=? AND v.sales_item_id=? ORDER BY v.generation`
      : `SELECT COALESCE(JSON_UNQUOTE(JSON_EXTRACT(v.after_snapshot,'$.defaultRevision')),v.revision) revision,
       JSON_UNQUOTE(JSON_EXTRACT(v.before_snapshot,'$.defaultPrice')) oldPrice,
       JSON_UNQUOTE(JSON_EXTRACT(v.after_snapshot,'$.defaultPrice')) newPrice,o.public_id operation
     FROM erp_master_versions v LEFT JOIN erp_operations o ON o.target_identity=v.entity_identity
       AND o.action='pricing.default' AND o.actor_id=v.actor_id AND o.reason=v.reason
       AND o.from_revision=JSON_UNQUOTE(JSON_EXTRACT(v.before_snapshot,'$.defaultRevision'))
       AND o.to_revision=JSON_UNQUOTE(JSON_EXTRACT(v.after_snapshot,'$.defaultRevision')) AND o.state=1
     WHERE v.sales_item_id=? AND JSON_EXTRACT(v.after_snapshot,'$.defaultPrice') IS NOT NULL ORDER BY v.revision`,
    custom ? [row.customer_id, row.sales_item_id] : [row.sales_item_id],
  );
  const units = (value: string | null) =>
    value === null ? null : parseDecimal(value, QUANTITY_PRICE);
  proof.push([
    "price_versions",
    row.business_id,
    versions.map((v) => [String(v.revision), v.oldPrice, v.newPrice, v.operation]),
    live,
  ]);
  if (
    !versions.length ||
    (retained &&
      (!versions[0].operation ||
        versions[0].oldPrice !== null ||
        !versions.some(
          (v) =>
            String(v.revision) === retained.generation && priceText(v.newPrice) === retained.price,
        ))) ||
    String(versions.length) !== String(row.price_revision) ||
    versions.some(
      (v, i) =>
        String(v.revision) !== String(i + 1) ||
        (i > 0 && (!v.operation || units(v.oldPrice) !== units(versions[i - 1].newPrice))),
    ) ||
    units(versions.at(-1)!.newPrice) !== units(live)
  ) {
    pending.add("PRICE_HISTORY_CHANGED:" + row.business_id);
    return live;
  }
  return retained ? retained.price : versions[0].newPrice;
}

async function assess(c: PoolConnection, l: Loaded, asPrior = false) {
  const retainedPrices: RetainedPrice[] = [];
  const computed = compute(l),
    pending = new Set(computed.result.pending),
    proof: unknown[] = [];
  const stagedReportKeys = new Set<string>();
  for (const row of l.records) if (row.kind === 5) stagedReportKeys.add(row.payload.rawKey);
  const existingReportKeys = await assessReportKeys(c, stagedReportKeys, pending);
  const compare = (code: string, key: string, expected: string[], actual: string[]) => {
    proof.push([code, key, expected, actual]);
    if (canonical(expected) !== canonical(actual)) pending.add(`${code}:${key}`);
  };
  const prior =
    Number(l.batch.state) === 1 ? await publishedDataset(c, l.manifest.datasetId) : null;
  if (prior) requireAppendOnly(prior, l.manifest);
  if (Number(l.batch.state) === 1) {
    const additions = l.records.filter(
      (row) => row.kind === 3 && !prior?.mappings.has(row.identity),
    );
    requireActiveOrderCustomers(
      additions.map((row) => row.payload as MappedOrder),
      l.stopped,
    );
  }
  if (prior) {
    const baseline = await load(c, prior.batchId);
    const { computed: checked } = await assess(c, baseline, true);
    if (!checked.result.ok) pending.add("REIMPORT_PUBLISHED_BASELINE_CHANGED");
    for (const saved of checked.retainedPrices ?? []) retainedPrices.push(saved);
    const [cells] = await c.execute<RowDataPacket[]>(
      `SELECT r.business_identity business_id,pc.customer_id,CAST(pc.sales_item_id AS CHAR) sales_item_id,
        pc.generation price_revision,p.price,manual.id manualId FROM import_rows r
       JOIN sales_items s ON s.public_id=LOWER(JSON_UNQUOTE(JSON_EXTRACT(r.payload,'$.salesItemId')))
       JOIN price_cells pc ON pc.sales_item_id=s.id AND pc.customer_id=LOWER(JSON_UNQUOTE(JSON_EXTRACT(r.payload,'$.customerId')))
       ${manualJoin} LEFT JOIN customer_prices p ON p.sales_item_id=s.id AND p.customer_id=pc.customer_id
       WHERE r.batch_id=? AND r.kind=2 ORDER BY r.id`,
      [l.batch.id],
    );
    const prices = new Map(
      l.records.filter((r) => r.kind === 2).map((r) => [r.identity, r.payload as MappedPrice]),
    );
    for (const cell of cells) {
      if (prior.mappings.has(cell.business_id)) continue;
      const incoming = prices.get(cell.business_id);
      if (!incoming) throw fail();
      const saved = {
        identity: cell.business_id,
        generation: String(cell.price_revision),
        price: priceText(cell.price),
      };
      await importedPrice(c, cell, true, pending, proof, saved);
      retainedPrices.push(saved);
      const excel = priceText(incoming.price);
      if (cell.manualId || excel !== saved.price) {
        (computed.result.priceDifferences ??= []).push({
          row: incoming.source.row,
          column: incoming.source.column,
          excel,
          erp: cell.manualId ? "X" : saved.price,
        });
      }
    }
    proof.push(["reimport", prior.id, checked.canonicalDigest]);
  }
  const totals = new Map<
    string,
    { amount: bigint; operation: string; revision: bigint; movement: string }
  >();
  let cursor = "0";
  for (;;) {
    const [movements] = await c.execute<RowDataPacket[]>(
      "SELECT m.id,m.sales_item_id,m.delta,m.operation_id,o.data_revision FROM stock_movements m LEFT JOIN erp_operations o ON o.id=m.operation_id WHERE m.sales_item_id IS NOT NULL AND m.id>? ORDER BY m.id LIMIT 500",
      [cursor],
    );
    if (!movements.length) break;
    for (const m of movements) {
      cursor = String(m.id);
      if (m.data_revision === null || BigInt(m.data_revision) > BigInt(l.revision)) {
        pending.add(`LIVE_STOCK_REVISION:${m.sales_item_id}`);
        continue;
      }
      const key = String(m.sales_item_id),
        old = totals.get(key);
      const revision = BigInt(m.data_revision),
        newest =
          !old ||
          revision > old.revision ||
          (revision === old.revision && String(m.id) > old.movement);
      totals.set(key, {
        amount: (old?.amount ?? 0n) + qty(m.delta),
        operation: newest ? String(m.operation_id) : old.operation,
        revision: newest ? revision : old.revision,
        movement: newest ? String(m.id) : old.movement,
      });
    }
  }
  const [balances] = await c.execute<RowDataPacket[]>(
      "SELECT sales_item_id,on_hand,last_operation_id,data_revision FROM erp_stock_balances WHERE generation_id=? ORDER BY sales_item_id",
      [l.generation],
    ),
    actualStock = new Map(balances.map((r) => [String(r.sales_item_id), r]));
  for (const key of [...new Set([...totals.keys(), ...actualStock.keys()])].sort()) {
    const expected = totals.get(key),
      actual = actualStock.get(key);
    if (expected || qty(actual?.on_hand ?? "0") !== 0n || actual?.last_operation_id !== null)
      compare(
        "LIVE_STOCK",
        key,
        [fq(expected?.amount ?? 0n), expected?.operation ?? ""],
        [fq(qty(actual?.on_hand ?? "0")), String(actual?.last_operation_id ?? "")],
      );
    if (
      (expected && !actual) ||
      (actual && BigInt(actual.data_revision) > BigInt(l.revision)) ||
      (expected && actual && BigInt(actual.data_revision) < expected.revision)
    )
      pending.add(`LIVE_STOCK_REVISION:${key}`);
  }
  const [expectedCustomer] = await c.execute<RowDataPacket[]>(
    "SELECT LOWER(v.customer_id) identity,DATE_FORMAT(DATE_ADD(v.occurred_at,INTERVAL 7 HOUR),'%Y-%m-01') month,SUM(v.customer_subtotal) amount,COUNT(*) n FROM sales_orders o JOIN sales_order_versions v ON v.id=o.current_version_id WHERE v.status=1 AND v.visible=1 AND v.customer_id IS NOT NULL GROUP BY LOWER(v.customer_id),month",
  );
  const [expectedProduct] = await c.execute<RowDataPacket[]>(
    "SELECT l.report_key_id identity,DATE_FORMAT(DATE_ADD(v.occurred_at,INTERVAL 7 HOUR),'%Y-%m-01') month,SUM(l.line_total) amount,SUM(l.qty) qty,COUNT(DISTINCT v.order_id) n FROM sales_orders o JOIN sales_order_versions v ON v.id=o.current_version_id JOIN sales_line_versions l ON l.order_version_id=v.id WHERE v.status=1 AND v.visible=1 GROUP BY l.report_key_id,month",
  );
  const [liveCustomer] = await c.execute<RowDataPacket[]>(
    "SELECT LOWER(customer_id) identity,CAST(month_start AS CHAR) month,customer_subtotal amount,order_count n,data_revision FROM erp_customer_month WHERE generation_id=?",
    [l.generation],
  );
  const [liveProduct] = await c.execute<RowDataPacket[]>(
    "SELECT report_key_id identity,CAST(month_start AS CHAR) month,line_subtotal amount,qty,order_count n,data_revision FROM erp_product_month WHERE generation_id=?",
    [l.generation],
  );
  for (const [code, expected, actual, product] of [
    ["LIVE_CUSTOMER", expectedCustomer, liveCustomer, false],
    ["LIVE_PRODUCT", expectedProduct, liveProduct, true],
  ] as const) {
    const key = (r: RowDataPacket) => `${r.identity}:${r.month}`,
      em = new Map(expected.map((r) => [key(r), r])),
      am = new Map(actual.map((r) => [key(r), r]));
    for (const k of [...new Set([...em.keys(), ...am.keys()])].sort()) {
      const e = em.get(k),
        a = am.get(k),
        values = (r: RowDataPacket | undefined) => [
          fm(money(r?.amount ?? "0")),
          String(r?.n ?? "0"),
          ...(product ? [fq(qty(r?.qty ?? "0"))] : []),
        ];
      if (e || values(a).some((v) => v !== "0")) compare(code, k, values(e), values(a));
      if (a && BigInt(a.data_revision) > BigInt(l.revision)) pending.add(`${code}_REVISION:${k}`);
    }
  }
  const [pointers] = await c.execute<RowDataPacket[]>(
    "SELECT o.id FROM sales_orders o LEFT JOIN sales_order_versions v ON v.id=o.current_version_id LEFT JOIN erp_order_current x ON x.order_id=o.id WHERE (v.id IS NOT NULL AND (x.order_id IS NULL OR x.current_version_id<>v.id OR x.revision<>v.revision OR x.customer_subtotal<>v.customer_subtotal OR x.line_subtotal<>v.line_subtotal OR x.status<>v.status OR x.visible<>v.visible OR NOT(x.customer_id<=>v.customer_id) OR x.occurred_at<>v.occurred_at OR x.data_revision>?)) OR (v.id IS NULL AND x.order_id IS NOT NULL)",
    [l.revision],
  );
  for (const r of pointers) pending.add(`LIVE_ORDER_POINTER:${r.id}`);
  const [receiptPointers] = await c.execute<RowDataPacket[]>(
    "SELECT r.id FROM stock_receipts r LEFT JOIN receipt_versions v ON v.id=r.current_version_id LEFT JOIN erp_receipt_current x ON x.receipt_id=r.id WHERE (v.id IS NOT NULL AND (x.receipt_id IS NULL OR x.current_version_id<>v.id OR x.revision<>v.revision OR x.status<>v.status OR x.occurred_at<>v.occurred_at OR x.data_revision>?)) OR (v.id IS NULL AND x.receipt_id IS NOT NULL)",
    [l.revision],
  );
  for (const r of receiptPointers) pending.add(`LIVE_RECEIPT_POINTER:${r.id}`);
  const [invalidTotals] = await c.execute<RowDataPacket[]>(
    "SELECT o.id FROM sales_orders o JOIN sales_order_versions v ON v.id=o.current_version_id WHERE (v.vat_amount<>IF(v.vat_enabled=1,v.line_subtotal*COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(v.field_provenance,'$.orderVatPercent')) AS DECIMAL(3,0))*0.01,v.vat_rate),0) OR v.grand_total<>v.line_subtotal+v.vat_amount) AND NOT (v.legacy_stored_subtotal IS NOT NULL AND v.words_rule_version IS NULL AND v.vat_amount=IF(v.vat_enabled=1,v.customer_subtotal*v.vat_rate,0) AND v.grand_total=v.customer_subtotal+v.vat_amount)",
  );
  for (const r of invalidTotals) pending.add(`LIVE_ORDER_TOTALS:${r.id}`);
  const [[publication]] = await c.execute<RowDataPacket[]>(
    "SELECT p.id,p.public_id,p.data_revision,p.mapping_version,p.source_sha256,p.approval,p.reconciliation_run_id,r.receipt_hash original_receipt,r.evidence original_evidence,r.batch_id original_batch,r.data_revision original_revision,r.ok original_ok FROM erp_publications p JOIN reconciliation_runs r ON r.id=p.reconciliation_run_id WHERE p.batch_id=?",
    [l.batch.id],
  );
  if (Number(l.batch.state) === 2 && !publication) pending.add("PUBLICATION_BOUNDARY");
  if (publication) {
    const original = json<ReturnType<typeof evidence>>(publication.original_evidence),
      approval = json<{ reconcileReceiptHash?: string }>(publication.approval);
    if (
      !original ||
      digest(original) !== publication.original_receipt ||
      approval?.reconcileReceiptHash !== publication.original_receipt ||
      String(publication.original_batch) !== String(l.batch.id) ||
      String(publication.original_ok) !== "1" ||
      BigInt(publication.original_revision) >= BigInt(publication.data_revision) ||
      original.batchId !== l.batch.file_version_id ||
      original.manifestHash !== l.batch.manifest_sha256 ||
      original.sourceDigest !== l.sourceDigest ||
      original.rowStateDigest !== l.rowStateDigest ||
      original.approvalHash !== digest(l.approval) ||
      original.result?.ok !== true
    )
      pending.add("PUBLICATION_ORIGINAL_RECEIPT");
    try {
      await checkSaved(
        c,
        { ...l, revision: String(publication.original_revision) },
        publication.original_receipt,
        original,
        true,
      );
    } catch {
      pending.add("PUBLICATION_ORIGINAL_RECEIPT");
    }
    if (Number(l.batch.state) !== 2 || (!asPrior && l.publicationId !== String(publication.id)))
      pending.add("PUBLICATION_BOUNDARY");
    proof.push([
      "publication",
      publication.public_id,
      publication.data_revision,
      publication.mapping_version,
      publication.source_sha256,
      publication.reconciliation_run_id,
      publication.original_receipt,
      digest(approval),
    ]);
    if (!asPrior && String(publication.data_revision) !== l.revision) {
      const [changes] = await c.execute<RowDataPacket[]>(
        `SELECT COUNT(DISTINCT o.data_revision) n FROM erp_operations o
         WHERE o.data_revision>? AND o.data_revision<=? AND o.state=1 AND (
           o.action IN ('pricing.customer','pricing.manual','pricing.default','customers.update','customers.deactivate','customers.activate')
           OR (o.action IN ('sales_items.create','sales_items.update','sales_items.activate','sales_items.deactivate','sales_items.delete')
             AND o.to_revision=o.from_revision+1 AND EXISTS (
               SELECT 1 FROM erp_master_versions h
               JOIN sales_items s ON s.id=h.sales_item_id AND s.public_id=h.entity_identity
               JOIN audit_logs a ON a.actor_id=h.actor_id AND a.target_type='erp' AND a.target_id=s.public_id
               WHERE a.action=CONCAT('erp.',o.action)
                 AND JSON_UNQUOTE(JSON_EXTRACT(a.metadata,'$.operationId'))=o.public_id
                 AND h.entity_type=1 AND h.revision=o.to_revision
                 AND h.actor_id=o.actor_identity AND h.entity_identity=o.target_identity
                 AND JSON_UNQUOTE(JSON_EXTRACT(h.after_snapshot,'$.public_id'))=s.public_id
             ))
           OR (o.action IN ('customers.create','customers.delete','customers.restore')
             AND o.to_revision=o.from_revision+1 AND EXISTS (
               SELECT 1 FROM erp_master_versions h
               JOIN customers c ON c.id=h.customer_id AND c.code_provenance='erp_native'
               JOIN audit_logs a ON a.actor_id=h.actor_id AND a.target_type='erp' AND a.target_id=h.customer_id
               WHERE a.action=CONCAT('erp.',o.action)
                 AND JSON_UNQUOTE(JSON_EXTRACT(a.metadata,'$.operationId'))=o.public_id
                 AND h.entity_type=0 AND h.customer_id=o.target_identity AND h.revision=o.to_revision
                 AND h.actor_id=o.actor_identity AND h.entity_identity=o.target_identity
                 AND JSON_UNQUOTE(JSON_EXTRACT(h.after_snapshot,'$.code_provenance'))='erp_native'
             ))
         )`,
        [publication.data_revision, l.revision],
      );
      if (BigInt(changes[0].n) !== BigInt(l.revision) - BigInt(publication.data_revision))
        pending.add("PUBLICATION_REVISION");
    }
    if (
      publication.mapping_version !== l.batch.mapping_version ||
      publication.source_sha256 !== l.batch.file_sha256
    )
      pending.add("PUBLICATION_REVISION");
    const [mappings] = await c.execute<RowDataPacket[]>(
        "SELECT m.*,p.dataset_id published_dataset,p.business_id published_identity,p.source_version published_source,p.mapping_version published_mapping FROM erp_publication_entities p JOIN legacy_mappings m ON m.id=p.mapping_id WHERE p.publication_id=? ORDER BY m.business_id",
        [publication.id],
      ),
      byId = new Map(mappings.map((m) => [m.business_id, m]));
    if (mappings.length !== l.records.length) pending.add("PUBLICATION_ENTITIES");
    for (const m of mappings) {
      if (
        m.published_dataset !== m.dataset_id ||
        m.dataset_id !== l.batch.dataset_id ||
        m.published_identity !== m.business_id ||
        m.published_source !== m.source_version ||
        m.source_version !== l.batch.source_version ||
        m.published_mapping !== m.mapping_version ||
        m.mapping_version !== l.batch.mapping_version
      )
        pending.add(`PUBLICATION_ENTITY:${m.id}`);
      proof.push(["publication_entity", m]);
    }
    for (const record of l.records)
      if (!byId.has(record.identity)) pending.add(`PUBLISHED_MAPPING_MISSING:${record.identity}`);
    const [skuRows] = await c.execute<RowDataPacket[]>(
        "SELECT m.business_id,CAST(s.id AS CHAR) sales_item_id,s.default_revision price_revision,s.public_id,s.barcode,s.name,s.unit,s.default_price,s.active FROM erp_publication_entities p JOIN legacy_mappings m ON m.id=p.mapping_id JOIN sales_items s ON s.id=m.sales_item_id WHERE p.publication_id=? AND m.entity_type=1",
        [publication.id],
      ),
      skuMap = new Map(skuRows.map((r) => [r.business_id, r]));
    for (const record of l.records.filter((r) => r.kind === 1)) {
      const s = record.payload,
        a = skuMap.get(record.identity);
      compare(
        "PUBLISHED_SKU",
        record.identity,
        [
          s.businessId.toLowerCase(),
          s.barcode ?? "",
          s.name,
          s.unit ?? "",
          formatDecimal(parseDecimal(s.defaultPrice, QUANTITY_PRICE), 4),
          s.active ? "1" : "0",
        ],
        a
          ? [
              a.public_id.toLowerCase(),
              a.barcode ?? "",
              a.name,
              a.unit ?? "",
              formatDecimal(
                parseDecimal(await importedPrice(c, a, false, pending, proof), QUANTITY_PRICE),
                4,
              ),
              String(a.active),
            ]
          : [],
      );
    }
    const [customerRows] = await c.execute<RowDataPacket[]>(
        "SELECT m.business_id,c.id,c.code,c.name,c.address,c.vat_enabled,c.deleted_at FROM erp_publication_entities p JOIN legacy_mappings m ON m.id=p.mapping_id JOIN customers c ON c.id=m.customer_id WHERE p.publication_id=? AND m.entity_type=0",
        [publication.id],
      ),
      customerMap = new Map(customerRows.map((r) => [r.business_id, r]));
    // Archived records remain readable in old receipts but cannot form an append baseline.
    await verifyCustomerSources(
      c,
      customerRows.filter((row) => asPrior || row.deleted_at === null).map((row) => row.id),
    );
    for (const record of l.records.filter((r) => r.kind === 0)) {
      const s = record.payload,
        a = customerMap.get(record.identity);
      compare(
        "PUBLISHED_CUSTOMER",
        record.identity,
        [
          s.businessId.toLowerCase(),
          s.code,
          s.name,
          s.address.value ?? "",
          s.vatEnabled ? "1" : "0",
        ],
        a ? [a.id.toLowerCase(), a.code, a.name, a.address ?? "", String(a.vat_enabled)] : [],
      );
    }
    const [priceRows] = await c.execute<RowDataPacket[]>(
        "SELECT m.business_id,m.customer_id,CAST(m.sales_item_id AS CHAR) sales_item_id,pc.generation price_revision,p.price FROM erp_publication_entities e JOIN legacy_mappings m ON m.id=e.mapping_id LEFT JOIN price_cells pc ON pc.customer_id=m.customer_id AND pc.sales_item_id=m.sales_item_id LEFT JOIN customer_prices p ON p.customer_id=m.customer_id AND p.sales_item_id=m.sales_item_id WHERE e.publication_id=? AND m.entity_type=2",
        [publication.id],
      ),
      priceMap = new Map(priceRows.map((r) => [r.business_id, r]));
    const retained = new Map((original.retainedPrices ?? []).map((p) => [p.identity, p]));
    for (const record of l.records.filter((r) => r.kind === 2)) {
      const price = record.payload.price,
        a = priceMap.get(record.identity);
      const saved = retained.get(record.identity);
      if (saved) retainedPrices.push(saved);
      if (!a) pending.add("PUBLISHED_PRICE:" + record.identity);
      const baseline = a ? await importedPrice(c, a, true, pending, proof, saved) : null;
      compare(
        "PUBLISHED_PRICE",
        record.identity,
        [(saved ? saved.price : priceText(price)) ?? "null"],
        [priceText(baseline) ?? "null"],
      );
    }
    const [orderRows] = await c.execute<RowDataPacket[]>(
      "SELECT m.business_id,o.id,v.customer_id,v.vat_enabled,v.customer_subtotal,v.line_subtotal,v.visible,v.status,v.id version_id,DATE_FORMAT(v.occurred_at,'%Y-%m-%dT%H:%i:%s.%fZ') occurred FROM erp_publication_entities p JOIN legacy_mappings m ON m.id=p.mapping_id JOIN sales_orders o ON o.id=m.order_id JOIN sales_order_versions v ON v.id=o.current_version_id WHERE p.publication_id=? AND m.entity_type=3",
      [publication.id],
    );
    const orderMap = new Map(orderRows.map((r) => [r.business_id, r]));
    const [orderLines] = await c.execute<RowDataPacket[]>(
      "SELECT m.business_id,l.line_no,l.raw_key,l.qty,l.unit_price,l.line_total,l.stock_policy,l.sales_item_id,k.raw_identity report_raw_key,k.sales_item_id report_sales_item_id FROM erp_publication_entities p JOIN legacy_mappings m ON m.id=p.mapping_id JOIN sales_orders o ON o.id=m.order_id JOIN sales_line_versions l ON l.order_version_id=o.current_version_id LEFT JOIN erp_report_keys k ON k.id=l.report_key_id WHERE p.publication_id=? AND m.entity_type=3 ORDER BY m.business_id,l.line_no",
      [publication.id],
    );
    for (const record of l.records.filter((r) => r.kind === 3)) {
      const o = record.payload,
        actual = orderMap.get(record.identity);
      if (!actual) {
        pending.add(`PUBLISHED_ORDER_MISSING:${record.identity}`);
        continue;
      }
      compare(
        "PUBLISHED_ORDER",
        record.identity,
        [
          fm(money(o.customerSubtotal)),
          fm(money(o.lineSubtotal)),
          o.visible ? "1" : "0",
          "1",
          o.occurredAt,
          ...(o.snapshot.vatEnabled.value === null
            ? []
            : [o.snapshot.vatEnabled.value ? "1" : "0"]),
          String(o.customerId ? (byId.get(o.customerId)?.customer_id ?? "") : "").toLowerCase(),
        ],
        [
          fm(money(actual.customer_subtotal)),
          fm(money(actual.line_subtotal)),
          String(actual.visible),
          String(actual.status),
          new Date(actual.occurred).toISOString(),
          ...(o.snapshot.vatEnabled.value === null ? [] : [String(actual.vat_enabled)]),
          String(actual.customer_id ?? "").toLowerCase(),
        ],
      );
      const lines = orderLines.filter((r) => r.business_id === record.identity);
      if (lines.length !== o.lines.length) pending.add(`PUBLISHED_LINES:${record.identity}`);
      for (const [index, line] of o.lines.entries()) {
        const a = lines[index],
          sku = line.salesItemId ? byId.get(line.salesItemId)?.sales_item_id : null;
        compare(
          "PUBLISHED_LINE",
          `${record.identity}:${index + 1}`,
          [
            line.rawKey,
            fq(qty(line.qty)),
            formatDecimal(parseDecimal(line.unitPrice, QUANTITY_PRICE), 4),
            line.stockPolicy === "mapped" ? "0" : "1",
            String(sku ?? ""),
            line.rawKey,
            String(sku ?? ""),
          ],
          a
            ? [
                a.raw_key,
                fq(qty(a.qty)),
                formatDecimal(parseDecimal(a.unit_price, QUANTITY_PRICE), 4),
                String(a.stock_policy),
                String(a.sales_item_id ?? ""),
                a.report_raw_key ?? "",
                String(a.report_sales_item_id ?? ""),
              ]
            : [],
        );
      }
    }
    const [receiptRows] = await c.execute<RowDataPacket[]>(
      "SELECT m.business_id,v.status,v.non_posting,DATE_FORMAT(v.occurred_at,'%Y-%m-%dT%H:%i:%s.%fZ') occurred,v.id version_id,x.current_version_id pointer_id,x.revision pointer_revision,v.revision,x.data_revision FROM erp_publication_entities p JOIN legacy_mappings m ON m.id=p.mapping_id JOIN stock_receipts r ON r.id=m.receipt_id JOIN receipt_versions v ON v.id=r.current_version_id LEFT JOIN erp_receipt_current x ON x.receipt_id=r.id WHERE p.publication_id=? AND m.entity_type=4",
      [publication.id],
    );
    const receiptMap = new Map(receiptRows.map((r) => [r.business_id, r]));
    const [receiptLines] = await c.execute<RowDataPacket[]>(
      "SELECT m.business_id,l.line_no,l.qty,l.non_posting,l.sales_item_id FROM erp_publication_entities p JOIN legacy_mappings m ON m.id=p.mapping_id JOIN stock_receipts r ON r.id=m.receipt_id JOIN receipt_line_versions l ON l.version_id=r.current_version_id WHERE p.publication_id=? AND m.entity_type=4",
      [publication.id],
    );
    for (const record of l.records.filter((r) => r.kind === 4)) {
      const a = receiptMap.get(record.identity),
        line = record.payload.lines[0],
        nonPosting = line.stockPolicy === "non_posting",
        rows = receiptLines.filter((r) => r.business_id === record.identity);
      if (!a) {
        pending.add(`PUBLISHED_RECEIPT_MISSING:${record.identity}`);
        continue;
      }
      compare(
        "PUBLISHED_RECEIPT",
        record.identity,
        [
          "1",
          nonPosting ? "1" : "0",
          String(a.version_id),
          String(a.revision),
          record.payload.occurredAt,
        ],
        [
          String(a.status),
          String(a.non_posting),
          String(a.pointer_id),
          String(a.pointer_revision),
          new Date(a.occurred).toISOString(),
        ],
      );
      if (BigInt(a.data_revision ?? "0") > BigInt(l.revision))
        pending.add(`PUBLISHED_RECEIPT_REVISION:${record.identity}`);
      compare(
        "PUBLISHED_RECEIPT_LINE",
        record.identity,
        [
          "1",
          fq(qty(line.qty)),
          String(line.salesItemId ? (byId.get(line.salesItemId)?.sales_item_id ?? "") : ""),
          nonPosting ? "1" : "0",
        ],
        rows.length === 1
          ? [
              String(rows[0].line_no),
              fq(qty(rows[0].qty)),
              String(rows[0].sales_item_id),
              String(rows[0].non_posting),
            ]
          : [],
      );
    }
    for (const record of l.records.filter((r) => r.kind === 1)) {
      const mapping = byId.get(record.identity),
        balance = mapping?.sales_item_id ? actualStock.get(String(mapping.sales_item_id)) : null,
        expected = computed.result.comparisons.stock.find(
          (r) => r.key === `${record.identity.toLowerCase()}:ending`,
        );
      if (
        !mapping?.sales_item_id ||
        !expected ||
        qty(balance?.on_hand ?? "0") !== qty(expected.actual)
      )
        pending.add(`PUBLISHED_STOCK:${record.identity}`);
    }
  }
  computed.result.pending = [...pending].sort();
  computed.result.ok =
    computed.result.pending.length === 0 && computed.result.stockMismatches.length === 0;
  return {
    computed: {
      ...computed,
      canonicalDigest: digest(proof),
      ...(retainedPrices.length ? { retainedPrices } : {}),
    },
    existingReportKeys,
    prior,
  };
}
type Assessment = ReturnType<typeof compute> & {
  canonicalDigest: string;
  retainedPrices?: RetainedPrice[];
};
function evidence(l: Loaded, computed: Assessment) {
  return {
    receiptVersion: RECEIPT,
    baselineVersion: BASELINE,
    batchId: l.batch.file_version_id,
    datasetId: l.batch.dataset_id,
    sourceSha256: l.batch.file_sha256,
    sourceVersion: l.batch.source_version,
    importerVersion: l.batch.importer_version,
    mappingVersion: l.batch.mapping_version,
    manifestHash: l.batch.manifest_sha256,
    approvalHash: digest(l.approval),
    preflightHash: digest(l.preflight),
    sourceDigest: l.sourceDigest,
    rowStateDigest: l.rowStateDigest,
    lineageDigest: l.lineageDigest,
    dataRevision: l.revision,
    ...computed,
  };
}
async function checkSaved(
  c: PoolConnection,
  l: Loaded,
  receiptHash: string,
  computed: Assessment,
  requireOk: boolean,
) {
  const e = evidence(l, computed);
  if (digest(e) !== receiptHash || (requireOk && !computed.result.ok)) throw fail();
  const [[row]] = await c.execute<RowDataPacket[]>(
    "SELECT * FROM reconciliation_runs WHERE receipt_hash=? AND batch_id=? LOCK IN SHARE MODE",
    [receiptHash, l.batch.id],
  );
  if (
    !row ||
    digest(json(row.evidence)) !== receiptHash ||
    row.owner_id !== l.batch.owner_id ||
    row.baseline_version !== BASELINE ||
    row.mapping_version !== l.batch.mapping_version ||
    row.source_sha256 !== l.batch.file_sha256 ||
    String(row.data_revision) !== l.revision
  )
    throw fail();
  const r = computed.result,
    expected: [unknown, unknown][] = [
      [money(row.expected_customer_subtotal), money(computed.expectedCustomer)],
      [money(row.expected_product_subtotal), money(computed.expectedProduct)],
      [money(row.customer_subtotal), money(r.customerSubtotal)],
      [money(row.product_subtotal), money(r.productSubtotal)],
      [money(row.discrepancy), money(r.discrepancy)],
      [qty(row.report_only_qty), qty(r.reportOnlyQty)],
      [money(row.report_only_amount), money(r.reportOnlyAmount)],
      [String(row.stock_mismatches), String(r.stockMismatches.length)],
      [String(row.pending_count), String(r.pending.length)],
      [String(row.ok), r.ok ? "1" : "0"],
      [String(row.ending_only), "1"],
    ];
  if (expected.some(([a, b]) => a !== b)) throw fail();
  const [rows] = await c.execute<RowDataPacket[]>(
    "SELECT source_row_id,sales_item_id,report_key_id,kind,resolution,decision_version,expected_value,actual_value,reason,approval_ref,approved_by,approved_at,evidence FROM reconciliation_exceptions WHERE run_id=? ORDER BY id LOCK IN SHARE MODE",
    [row.id],
  );
  if (rows.length !== computed.exceptions.length) throw fail();
  for (const [index, x] of rows.entries()) {
    const ex = computed.exceptions[index];
    if (
      String(x.source_row_id) !== ex.sourceId ||
      Number(x.kind) !== ex.kind ||
      x.sales_item_id !== null ||
      x.report_key_id !== null ||
      String(x.resolution) !== (ex.reference ? "1" : "0") ||
      String(x.decision_version) !== "1" ||
      x.approval_ref !== ex.reference ||
      x.approved_by !== null ||
      x.approved_at !== null ||
      x.reason !== "excel_origin_approved" ||
      digest(json(x.evidence)) !== digest(ex.evidence) ||
      normalizeNullable(x.expected_value) !== normalizeNullable(ex.expected) ||
      normalizeNullable(x.actual_value) !== normalizeNullable(ex.actual)
    )
      throw fail();
  }
  return { ...r, receiptHash };
}
function normalizeNullable(value: unknown) {
  return value === null
    ? null
    : formatDecimal(parseDecimal(String(value), { precision: 46, scale: 10 }), 10);
}
export async function reconcileBatch(
  ctx: EngineContext,
  actor: AuthPrincipal,
  input: { batchId: BusinessId; manifest: IdentityManifest },
): Promise<ReconcileResult> {
  if (!input?.manifest) throw fail();
  const frozen = structuredClone(input);
  return withErpWrite(ctx, actor, "imports.reconcile", async (c) => {
    const l = await load(c, frozen.batchId, frozen.manifest),
      { computed } = await assess(c, l),
      e = evidence(l, computed),
      receiptHash = digest(e);
    const [[prior]] = await c.execute<RowDataPacket[]>(
      "SELECT id FROM reconciliation_runs WHERE receipt_hash=?",
      [receiptHash],
    );
    if (prior) return checkSaved(c, l, receiptHash, computed, false);
    const r = computed.result;
    await c.execute(
      "INSERT INTO reconciliation_runs(public_id,batch_id,baseline_version,mapping_version,source_sha256,receipt_hash,data_revision,expected_customer_subtotal,customer_subtotal,expected_product_subtotal,product_subtotal,discrepancy,report_only_qty,report_only_amount,stock_mismatches,pending_count,ending_only,ok,evidence,owner_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?)",
      [
        randomUUID(),
        l.batch.id,
        BASELINE,
        l.batch.mapping_version,
        l.batch.file_sha256,
        receiptHash,
        l.revision,
        computed.expectedCustomer,
        r.customerSubtotal,
        computed.expectedProduct,
        r.productSubtotal,
        r.discrepancy,
        r.reportOnlyQty,
        r.reportOnlyAmount,
        String(r.stockMismatches.length),
        String(r.pending.length),
        r.ok ? 1 : 0,
        JSON.stringify(e),
        l.batch.owner_id,
      ],
    );
    const [[run]] = await c.execute<RowDataPacket[]>(
      "SELECT id FROM reconciliation_runs WHERE receipt_hash=?",
      [receiptHash],
    );
    const [[packet]] = await c.query<RowDataPacket[]>("SELECT @@max_allowed_packet packet"),
      budget = Math.floor(Number(packet.packet) / 4);
    let values: (string | number | null)[][] = [],
      bytes = 1024;
    const sql =
      "INSERT INTO reconciliation_exceptions(public_id,run_id,source_row_id,kind,resolution,decision_version,expected_value,actual_value,reason,approval_ref,approved_by,approved_at,evidence) VALUES";
    const flush = async () => {
      if (values.length) {
        await c.execute(
          sql + values.map(() => "(?,?,?,?,?,1,?,?,?,?,NULL,NULL,?)").join(","),
          values.flat(),
        );
        values = [];
        bytes = 1024;
      }
    };
    for (const ex of computed.exceptions) {
      const row = [
        randomUUID(),
        run.id,
        ex.sourceId,
        ex.kind,
        ex.reference ? 1 : 0,
        ex.expected,
        ex.actual,
        "excel_origin_approved",
        ex.reference,
        JSON.stringify(ex.evidence),
      ];
      const size = Buffer.byteLength(JSON.stringify(row)) * 2 + 256;
      if (size + 1024 > budget)
        throw new ApiError(
          413,
          "IMPORT_PACKET_LIMIT",
          "Bằng chứng vượt giới hạn gói cơ sở dữ liệu",
        );
      if (bytes + size > budget || values.length >= 200) await flush();
      values.push(row);
      bytes += size;
    }
    await flush();
    await writeAudit(c, {
      actorId: l.batch.owner_id,
      action: "imports.reconcile",
      targetType: "import_batch",
      targetId: l.batch.file_version_id,
      metadata: { updated: 1, reason: r.ok ? "reconciled" : "mismatch" },
    });
    return { ...r, receiptHash };
  });
}
export async function verifyReconcileForPublication(
  c: PoolConnection,
  batchId: BusinessId,
  receiptHash: string,
) {
  const l = await load(c, batchId),
    { computed, existingReportKeys, prior } = await assess(c, l);
  return {
    reconciliation: await checkSaved(c, l, receiptHash, computed, true),
    retained: new Set(computed.retainedPrices?.map((p) => p.identity)),
    existingReportKeys,
    prior,
  };
}

export async function assertIncrementalPublication(c: PoolConnection, batchId: BusinessId) {
  const result = await assess(c, await load(c, batchId));
  if (!result.computed.result.ok) throw fail();
}
export async function verifyReconcileReceiptInTransaction(
  c: PoolConnection,
  batchId: BusinessId,
  receiptHash: string,
): Promise<ReconcileResult> {
  return (await verifyReconcileForPublication(c, batchId, receiptHash)).reconciliation;
}
export async function verifyReconcileReceipt(
  ctx: EngineContext,
  actor: AuthPrincipal,
  batchId: BusinessId,
  receiptHash: string,
): Promise<ReconcileResult> {
  return withErpWrite(ctx, actor, "imports.reconcile", (c) =>
    verifyReconcileReceiptInTransaction(c, batchId, receiptHash),
  );
}

// Inspection never creates a run. A prior receipt can attest its archived source
// and decisions, not the current ledger or eligibility for a new publication.
export async function inspectReceipt(c: PoolConnection, batchId: BusinessId, hash: string) {
  const l = await load(c, batchId);
  const [[row]] = await c.execute<RowDataPacket[]>(
    `SELECT r.evidence,r.data_revision,p.data_revision published,p.approval,p.source_sha256,p.mapping_version,o.data_revision operation_revision
 FROM reconciliation_runs r LEFT JOIN erp_publications p ON p.reconciliation_run_id=r.id AND p.batch_id=r.batch_id LEFT JOIN erp_operations o ON o.id=p.operation_id
 WHERE r.batch_id=? AND r.receipt_hash=? LOCK IN SHARE MODE`,
    [l.batch.id, hash],
  );
  if (!row) throw fail();
  const saved = json<ReturnType<typeof evidence>>(row.evidence);
  if (
    saved.receiptVersion !== RECEIPT ||
    saved.baselineVersion !== BASELINE ||
    saved.datasetId !== l.batch.dataset_id ||
    saved.importerVersion !== l.batch.importer_version ||
    digest(saved) !== hash ||
    saved.batchId !== batchId ||
    saved.dataRevision !== String(row.data_revision) ||
    saved.sourceSha256 !== l.batch.file_sha256 ||
    saved.sourceVersion !== l.batch.source_version ||
    saved.mappingVersion !== l.batch.mapping_version ||
    saved.manifestHash !== l.batch.manifest_sha256 ||
    saved.sourceDigest !== l.sourceDigest ||
    saved.rowStateDigest !== l.rowStateDigest ||
    saved.approvalHash !== digest(l.approval) ||
    saved.preflightHash !== digest(l.preflight)
  )
    throw fail();
  if (
    row.published !== null &&
    (Number(l.batch.state) !== 2 ||
      row.source_sha256 !== saved.sourceSha256 ||
      String(row.published) !== String(row.operation_revision) ||
      BigInt(row.published) > BigInt(l.revision) ||
      json<{ endingOnly: boolean }>(row.approval)?.endingOnly !== true ||
      row.mapping_version !== saved.mappingVersion ||
      BigInt(row.published) <= BigInt(saved.dataRevision) ||
      json<{ reconcileReceiptHash: string }>(row.approval)?.reconcileReceiptHash !== hash)
  )
    throw fail();
  const live = saved.dataRevision === l.revision;
  const assessment = live ? (await assess(c, l)).computed : saved;
  const verified = await checkSaved(
    c,
    { ...l, revision: saved.dataRevision },
    hash,
    assessment,
    row.published !== null,
  );
  const sources = new Map(l.records.map((r) => [r.id, r]));
  const skus = new Map(
    l.records
      .filter((r) => r.kind === 1)
      .map((r) => [r.identity.toLowerCase(), "SP!B" + r.source.row + " · " + r.payload.name]),
  );
  const exceptions = assessment.exceptions.map((x) => {
    const record = sources.get(x.sourceId);
    if (!record) throw fail();
    const { sheet, row, tokenOrdinal } = record.source;
    return {
      sheet,
      row,
      tokenOrdinal,
      kind: x.kind,
      expected: x.expected,
      actual: x.actual,
      reference: x.reference,
      key: record.kind === 5 ? record.payload.rawKey : null,
      qty: record.kind === 5 ? record.payload.qty : null,
    };
  });
  const stock = verified.comparisons.stock.map((item) => {
    const [id, field] = item.key.split(":");
    return { ...item, key: (skus.get(id.toLowerCase()) ?? "SKU chưa xác định") + ":" + field };
  });
  return {
    live,
    revision: l.revision,
    published: row.published === null ? null : String(row.published),
    exceptions,
    year: l.cells.get(cellKey(SHEETS.orders, 2, "G"))?.value?.match(/(\d{4})\s*$/)?.[1],
    result: {
      ...verified,
      stockMismatches: verified.stockMismatches.map(
        (id) => skus.get(id.toLowerCase()) ?? "SKU chưa xác định",
      ),
      pending: verified.pending.map((p) => p.split(":")[0]),
      comparisons: { ...verified.comparisons, stock },
    },
  };
}
