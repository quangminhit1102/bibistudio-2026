import { withProjectionBatch } from "./projection-batch";
import { businessCode } from "./business-code";
import { inStockHistory } from "./inventory/history";
import { createHash, randomUUID } from "node:crypto";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import type { AuthPrincipal } from "../auth/service";
import { hasPermission } from "../authorization/permissions";
import { ApiError } from "../http/errors";
import type { BusinessId, Decimal, Effect, EngineContext, InternalId } from "./contracts";
import {
  calculateMoney,
  formatDecimal,
  multiplyDecimal,
  parseDecimal,
  QUANTITY_PRICE,
  LINE_AMOUNT,
} from "./decimal";
import { findOperation, commitOperation } from "./operations";
import { writeErpAudit } from "./audit";
import { requireErpPermission, requireErpTransaction, withErpWrite } from "./transaction";
import type { AuthorizedErpTransaction } from "./transaction";
import { applyStockDelta, type ExpectedNegative } from "./stock";
import { applyRevenueChange } from "./revenue";
import { resolvePrices, type ResolvedPrice } from "./pricing";
import { erpCustomerScope, isSelectableCustomer } from "./customers/scope";

type BaseRequest = {
  key: string;
  documentId: BusinessId;
  expectedRevision: number;
  payloadHash: string;
  reason: string;
};
export type OperationRequest = BaseRequest &
  (
    | { kind: "sale"; action: "confirm" | "edit" | "hide" | "unhide" | "void" }
    | {
        kind: "receipt";
        action: "receipt_create" | "receipt_edit" | "receipt_confirm" | "receipt_void";
      }
    | { kind: "adjustment"; action: "adjust" | "void" }
  );
type Line = {
  sourceLineId?: BusinessId;
  priceIntent?: "use_quote";
  salesItemId: InternalId;
  qty: Decimal;
  unitPrice: Decimal;
  stockPolicy: "mapped";
  reportKeyId: InternalId;
};
type AdjustmentLine = { salesItemId: InternalId; delta: Decimal };
export type NextDocument = {
  customerId: BusinessId | null;
  expectedCustomerRevision?: number;
  occurredAt: string;
  visible: boolean;
  status: "draft" | "confirmed" | "void";
  lines: (Line | AdjustmentLine | Pick<Line, "salesItemId" | "qty" | "stockPolicy">)[];
  notes?: string;
  allowNegative?: boolean;
  expectedNegatives?: readonly ExpectedNegative[];
};
export type TransitionResult = {
  operationId: BusinessId;
  revision: number;
  movements: Effect[];
  dataRevision: InternalId;
  replayed: boolean;
};
const invalid = () =>
  new ApiError(400, "INVALID_TRANSITION", "Nội dung chuyển trạng thái không hợp lệ");
const conflict = () =>
  new ApiError(409, "REVISION_CONFLICT", "Phiếu đã thay đổi hoặc trạng thái không hợp lệ");
const missing = () =>
  new ApiError(404, "MASTER_NOT_FOUND", "Không tìm thấy khách hàng, SKU hoặc khóa báo cáo");
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const configs = {
  sale: {
    header: "sales_orders",
    version: "sales_order_versions",
    line: "sales_line_versions",
    doc: "order_id",
    parent: "order_version_id",
    from: "from_order_version_id",
    to: "to_order_version_id",
    type: 0,
    prefix: "PMH",
  },
  receipt: {
    header: "stock_receipts",
    version: "receipt_versions",
    line: "receipt_line_versions",
    doc: "receipt_id",
    parent: "version_id",
    from: "from_receipt_version_id",
    to: "to_receipt_version_id",
    type: 1,
    prefix: "PNK",
  },
  adjustment: {
    header: "stock_adjustments",
    version: "adjustment_versions",
    line: "adjustment_line_versions",
    doc: "adjustment_id",
    parent: "version_id",
    from: "from_adjustment_version_id",
    to: "to_adjustment_version_id",
    type: 2,
    prefix: "DC",
  },
} as const;
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, canonical(v)]),
    );
  return value;
}
export function transitionPayloadHash(
  request: Omit<OperationRequest, "payloadHash">,
  next: NextDocument,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify(
        canonical({
          kind: request.kind,
          action: request.action,
          documentId: request.documentId,
          expectedRevision: request.expectedRevision,
          reason: request.reason,
          next,
        }),
      ),
    )
    .digest("hex");
}
function internal(value: unknown): asserts value is InternalId {
  if (
    typeof value !== "string" ||
    !/^[1-9]\d{0,19}$/.test(value) ||
    BigInt(value) > 18446744073709551615n
  )
    throw invalid();
}
async function insert(
  c: PoolConnection,
  table: string,
  data: Record<string, unknown>,
): Promise<InternalId> {
  await insertBatch(c, table, [data]);
  const [[row]] = await c.query<RowDataPacket[]>("SELECT CAST(LAST_INSERT_ID() AS CHAR) id");
  return row.id as InternalId;
}
export async function insertBatch(
  c: PoolConnection,
  table: string,
  rows: Record<string, unknown>[],
) {
  if (!rows.length) return;
  const keys = Object.keys(rows[0]);
  const json = new Set([
    "customer_snapshot",
    "field_provenance",
    "company_header",
    "quote_snapshot",
  ]);
  const group = `(${keys.map(() => "?").join(",")})`;
  for (let offset = 0; offset < rows.length; offset += 50) {
    const part = rows.slice(offset, offset + 50);
    await c.execute(
      `INSERT INTO ${table}(${keys.join(",")}) VALUES ${part.map(() => group).join(",")}`,
      part.flatMap((data) =>
        keys.map((k) => {
          const value = data[k];
          if (value !== null && json.has(k) && typeof value === "object")
            return JSON.stringify(value);
          if (
            value === null ||
            typeof value === "string" ||
            typeof value === "number" ||
            typeof value === "boolean" ||
            value instanceof Date
          )
            return value;
          throw invalid();
        }),
      ),
    );
  }
}
async function documentSequence(c: PoolConnection, kind: keyof typeof configs, date: Date) {
  const t = configs[kind];
  const period = new Date(+date + 7 * 3600000).toISOString().slice(0, 7).replace("-", "");
  await c.execute(
    "INSERT IGNORE INTO erp_sequences(document_type,period,next_value) VALUES(?,?,1)",
    [t.type, period],
  );
  const [[row]] = await c.execute<RowDataPacket[]>(
    "SELECT CAST(next_value AS CHAR) n FROM erp_sequences WHERE document_type=? AND period=? FOR UPDATE",
    [t.type, period],
  );
  const value = BigInt(row.n);
  if (value >= 18446744073709551615n) throw invalid();
  return {
    code: `${t.prefix}-${period}-${String(value).padStart(4, "0")}`,
    advance: () =>
      c.execute("UPDATE erp_sequences SET next_value=? WHERE document_type=? AND period=?", [
        String(value + 1n),
        t.type,
        period,
      ]),
  };
}
function effect(
  kind: keyof typeof configs,
  version: RowDataPacket | Record<string, unknown> | undefined,
  lines: (RowDataPacket | Record<string, unknown>)[],
): Map<string, bigint> {
  const result = new Map<string, bigint>();
  if (
    !version ||
    String(version.status) !== "1" ||
    (kind === "sale" && String(version.visible) !== "1") ||
    String(version.non_posting) === "1"
  )
    return result;
  const sign =
    kind === "sale" || (kind === "adjustment" && String(version.direction) === "0") ? -1n : 1n;
  for (const line of lines)
    if (line.sales_item_id != null && String(line.non_posting) !== "1") {
      const sku = String(line.sales_item_id);
      result.set(
        sku,
        (result.get(sku) ?? 0n) + parseDecimal(String(line.qty), QUANTITY_PRICE) * sign,
      );
    }
  return result;
}

export async function applyTransition(
  ctx: EngineContext,
  actor: AuthPrincipal,
  request: OperationRequest,
  next: NextDocument,
  deletionTransaction?: AuthorizedErpTransaction,
): Promise<TransitionResult> {
  actor = structuredClone(actor);
  request = structuredClone(request);
  const { permission, permissions, work } = prepareTransition(request, next, !!deletionTransaction);
  // A deletion posts compensating entries and removes the record in the same transaction.
  if (deletionTransaction) {
    const tx = await requireErpTransaction(deletionTransaction, actor.principal.id);
    if (
      !tx.principal?.fullAccess ||
      !(
        (request.kind === "sale" && request.action === "void") ||
        (request.kind === "adjustment" &&
          request.action === "adjust" &&
          request.expectedRevision === 0)
      )
    )
      throw invalid();
    for (const grant of [permission, ...permissions])
      await requireErpPermission(deletionTransaction, grant);
    return work(deletionTransaction);
  }
  return withErpWrite(ctx, actor, permission, work, { shared: true, permissions });
}

export async function applyReceiptInTransaction(
  c: AuthorizedErpTransaction,
  request: OperationRequest,
  next: NextDocument,
) {
  if (request.kind !== "receipt" || !["receipt_create", "receipt_edit"].includes(request.action))
    throw invalid();
  const { permission, permissions, work } = prepareTransition(
    structuredClone(request),
    next,
    false,
  );
  for (const grant of [permission, ...permissions]) await requireErpPermission(c, grant);
  return work(c);
}

function prepareTransition(request: OperationRequest, next: NextDocument, deleting: boolean) {
  next = structuredClone(next);
  if (
    !request ||
    !Object.hasOwn(configs, request.kind) ||
    !uuid.test(request.documentId) ||
    !Number.isSafeInteger(request.expectedRevision) ||
    request.expectedRevision < 0 ||
    request.expectedRevision >= Number.MAX_SAFE_INTEGER ||
    typeof request.reason !== "string" ||
    !request.reason.trim() ||
    request.reason.length > 500 ||
    !next ||
    !Array.isArray(next.lines) ||
    next.lines.some(
      (line) =>
        !line ||
        typeof line !== "object" ||
        Array.isArray(line) ||
        ("priceIntent" in line &&
          (line.priceIntent !== "use_quote" ||
            request.kind !== "sale" ||
            !["edit", "confirm"].includes(request.action))),
    ) ||
    next.lines.length > 1000 ||
    !["draft", "confirmed", "void"].includes(next.status) ||
    typeof next.visible !== "boolean" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?(?:Z|[+-]\d\d:\d\d)$/.test(next.occurredAt)
  )
    throw invalid();
  const date = new Date(next.occurredAt);
  if (
    !Number.isFinite(+date) ||
    date.getUTCFullYear() < 1000 ||
    date.getUTCFullYear() > 9999 ||
    request.payloadHash !== transitionPayloadHash(request, next)
  )
    throw invalid();
  const zone = /([+-])(\d\d):(\d\d)$/.exec(next.occurredAt);
  const offset = zone ? (Number(zone[2]) * 60 + Number(zone[3])) * (zone[1] === "+" ? 1 : -1) : 0;
  if (new Date(+date + offset * 60000).toISOString().slice(0, 19) !== next.occurredAt.slice(0, 19))
    throw invalid();
  const t = configs[request.kind];
  const allowed =
    request.kind === "sale"
      ? ["confirm", "edit", "hide", "unhide", "void"]
      : request.kind === "receipt"
        ? ["receipt_create", "receipt_edit", "receipt_confirm", "receipt_void"]
        : ["adjust", "void"];
  if (!allowed.includes(request.action)) throw invalid();
  const permission =
    request.kind === "sale"
      ? `sales.${request.action}`
      : {
          receipt_create: "stock.receive",
          receipt_edit: "stock.update_receipt",
          receipt_confirm: "stock.confirm",
          receipt_void: "stock.void",
          adjust: "stock.adjust",
          void: "stock.void",
        }[request.action];
  const permissions: string[] = [];
  if (request.kind !== "sale") {
    permissions.push("stock.view");
    if (request.action === "receipt_create" && next.status === "confirmed")
      permissions.push("stock.confirm");
    if (next.allowNegative) permissions.push("stock.override");
    if (request.kind === "adjustment" && request.action === "void")
      permissions.push("stock.adjust");
  }
  const work = async (c: PoolConnection) => {
    const { actorId, principal } = await requireErpTransaction(c);
    const identity = { action: request.action, targetId: request.documentId, targetType: t.type };
    const replay = transitionReplay(c, actorId, request, identity);
    const previous = await replay();
    if (previous) return previous;
    const [[found]] = await c.execute<RowDataPacket[]>(
      `SELECT * FROM ${t.header} h WHERE h.public_id=? ${request.kind === "sale" ? "" : "AND " + inStockHistory("h.public_id")} FOR UPDATE`,
      [request.documentId],
    );
    const header = found;
    if (header) {
      const committed = await replay();
      if (committed) return committed;
    }
    if (String(header?.revision ?? 0) !== String(request.expectedRevision)) throw conflict();
    let old: RowDataPacket | undefined;
    let oldLines: RowDataPacket[] = [];
    if (header?.current_version_id) {
      const versionJson =
        request.kind === "sale"
          ? ["customer_snapshot", "field_provenance", "company_header"]
          : ["field_provenance"];
      const lineJson =
        request.kind === "sale" ? ["field_provenance", "quote_snapshot"] : ["field_provenance"];
      [[old]] = await c.execute<RowDataPacket[]>(
        `SELECT *,${versionJson.map((k) => `CAST(${k} AS CHAR) ${k}`).join(",")} FROM ${t.version} WHERE id=?`,
        [header.current_version_id],
      );
      [oldLines] = await c.execute<RowDataPacket[]>(
        `SELECT *,${lineJson.map((k) => `CAST(${k} AS CHAR) ${k}`).join(",")} FROM ${t.line} WHERE ${t.parent}=? ORDER BY line_no`,
        [header.current_version_id],
      );
    }
    const stateOnly =
      ["hide", "unhide", "void", "receipt_void"].includes(request.action) ||
      (request.action === "receipt_confirm" && !!old);
    if (stateOnly && !old) throw conflict();
    const status = next.status === "confirmed" ? 1 : next.status === "void" ? 2 : 0;
    if (request.kind !== "sale" && old && Number(old.status) === 2) throw conflict();
    if (request.action === "receipt_create" && (header || status === 2)) throw conflict();
    if (
      request.action === "receipt_edit" &&
      (!old || Number(old.status) !== 0 || Number(header.source) !== 0 || status !== 0)
    )
      throw conflict();
    if (request.action === "confirm" && (status !== 1 || (old && String(old.status) !== "0")))
      throw conflict();
    if (
      request.action === "edit" &&
      ((old && (String(old.status) === "2" || Number(old.status) !== status)) ||
        (!old && status !== 0) ||
        (old && String(old.visible) !== String(Number(next.visible))))
    )
      throw conflict();
    if (
      request.action === "hide" &&
      (String(old!.status) !== "1" || String(old!.visible) !== "1" || next.visible || status !== 1)
    )
      throw conflict();
    if (
      request.action === "unhide" &&
      (String(old!.status) !== "1" || String(old!.visible) !== "0" || !next.visible || status !== 1)
    )
      throw conflict();
    if (["void", "receipt_void"].includes(request.action) && status !== 2) throw conflict();
    if (
      request.action === "receipt_confirm" &&
      (status !== 1 || (old && String(old.status) !== "0"))
    )
      throw conflict();
    if (
      request.action === "adjust" &&
      (status === 2 ||
        (old && (String(old.status) === "2" || (String(old.status) === "1" && status !== 1))))
    )
      throw conflict();
    if (!stateOnly && next.lines.length === 0) throw invalid();
    const newSkuIds = stateOnly
      ? oldLines.map((l) => l.sales_item_id).filter(Boolean)
      : next.lines.map((l) => l.salesItemId);
    for (const id of newSkuIds) internal(id);
    const union = [
      ...new Set([...oldLines.map((l) => l.sales_item_id).filter(Boolean), ...newSkuIds]),
    ]
      .map(String)
      .sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
    const masters = new Map<string, RowDataPacket>();
    for (let offset = 0; offset < union.length; offset += 100) {
      const ids = union.slice(offset, offset + 100);
      const [rows] = await c.execute<RowDataPacket[]>(
        `SELECT * FROM sales_items WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY id FOR UPDATE`,
        ids,
      );
      if (rows.length !== ids.length) throw missing();
      for (const row of rows) masters.set(String(row.id), row);
    }
    if (
      request.action === "receipt_confirm" &&
      old &&
      oldLines.some((line) => {
        const master = masters.get(String(line.sales_item_id));
        return !master || !Number(master.active) || master.deleted_at || master.archived_at;
      })
    )
      throw missing();
    let customer: RowDataPacket | undefined;
    const quotes = new Map<string, ResolvedPrice>();
    const reportKeys = new Map<string, string>();
    if (!stateOnly && request.kind === "sale") {
      if (typeof next.customerId !== "string" || !uuid.test(next.customerId)) throw invalid();
      [[customer]] = await c.execute<RowDataPacket[]>(
        `SELECT * FROM customers WHERE id=? AND ${erpCustomerScope("customers", false)} LOCK IN SHARE MODE`,
        [next.customerId],
      );
      if (!customer || !isSelectableCustomer(customer)) throw missing();
      if (next.expectedCustomerRevision !== customer.revision)
        throw new ApiError(
          409,
          "CUSTOMER_REVISION",
          "Khách đã được cập nhật. Tải lại và xác nhận số tiền.",
        );
      if (!next.visible) await requireErpPermission(c, "sales.hide");
      const skuIds = [...new Set(newSkuIds)];
      for (let i = 0; i < skuIds.length; i += 100) {
        for (const quote of await resolvePrices(c, next.customerId, skuIds.slice(i, i + 100)))
          quotes.set(quote.salesItemId, quote);
      }
      const keys = new Set<InternalId>();
      for (const input of next.lines) {
        if (!("reportKeyId" in input)) throw invalid();
        internal(input.reportKeyId);
        keys.add(input.reportKeyId);
      }
      const ids = [...keys];
      for (let offset = 0; offset < ids.length; offset += 100) {
        const part = ids.slice(offset, offset + 100);
        const [rows] = await c.execute<RowDataPacket[]>(
          `SELECT id,sales_item_id FROM erp_report_keys WHERE id IN (${part.map(() => "?").join(",")}) ORDER BY id LOCK IN SHARE MODE`,
          part,
        );
        for (const row of rows) reportKeys.set(String(row.id), String(row.sales_item_id));
      }
    }
    let version: Record<string, unknown>, lines: Record<string, unknown>[];
    if (stateOnly) {
      await checkLineage(c, request.kind, header, old!, oldLines);
      version = { ...old };
      delete version.id;
      lines = oldLines.map((l) => {
        const copy = { ...l };
        delete copy.id;
        return copy;
      });
      version.status = status;
      if (request.kind === "sale") version.visible = Number(next.visible);
    } else {
      lines = [];
      const oldByPublicId = new Map(
          oldLines.map((line) => [String(line.public_id).toLowerCase(), line]),
        ),
        usedSourceLines = new Set<string>();
      let direction: number | undefined;
      for (const [i, input] of next.lines.entries()) {
        const master = masters.get(input.salesItemId)!;
        if (!deleting && (String(master.active) !== "1" || master.deleted_at || master.archived_at))
          throw missing();
        let qty: string;
        if (request.kind === "adjustment") {
          if (!("delta" in input)) throw invalid();
          const delta = parseDecimal(input.delta, QUANTITY_PRICE);
          if (delta === 0n || delta > 10000000000000n || delta < -10000000000000n) throw invalid();
          const sign = delta < 0n ? 0 : 1;
          if (direction !== undefined && direction !== sign) throw invalid();
          direction = sign;
          qty = formatDecimal(delta < 0n ? -delta : delta, 4);
        } else {
          if (
            !("qty" in input) ||
            parseDecimal(input.qty, QUANTITY_PRICE) <= 0n ||
            parseDecimal(input.qty, QUANTITY_PRICE) > 10000000000000n ||
            input.stockPolicy !== "mapped"
          )
            throw invalid();
          qty = input.qty;
        }
        const line: Record<string, unknown> = {
          public_id: randomUUID(),
          line_no: i + 1,
          sales_item_id: input.salesItemId,
          qty,
          name_snapshot: master.name,
          barcode_snapshot: master.barcode,
          unit_snapshot: master.unit,
          field_provenance: { source: "native", masterRevision: String(master.revision) },
        };
        if (request.kind === "sale") {
          if (!("reportKeyId" in input)) throw invalid();
          internal(input.reportKeyId);
          if (reportKeys.get(input.reportKeyId) !== input.salesItemId) throw missing();
          let sourceLine: RowDataPacket | undefined;
          if (input.sourceLineId !== undefined) {
            if (typeof input.sourceLineId !== "string" || !uuid.test(input.sourceLineId))
              throw invalid();
            const sourceId = input.sourceLineId.toLowerCase();
            sourceLine = oldByPublicId.get(sourceId);
            if (
              !sourceLine ||
              sourceLine.sales_item_id !== input.salesItemId ||
              usedSourceLines.has(sourceId)
            )
              throw invalid();
            usedSourceLines.add(sourceId);
          }
          const quote = quotes.get(input.salesItemId)!;
          const quotedUnits =
            quote.price === null ? null : parseDecimal(quote.price, QUANTITY_PRICE);
          const switched =
            old && String(old.customer_id).toLowerCase() !== next.customerId!.toLowerCase();
          const useQuote = input.priceIntent === "use_quote";
          if (useQuote) {
            if (!sourceLine || switched || Number(old?.status) !== 0) throw invalid();
            if (parseDecimal(input.unitPrice, QUANTITY_PRICE) !== quotedUnits)
              throw new ApiError(409, "PRICE_CONFLICT", "Giá đã thay đổi; vui lòng tải lại");
          }
          const refreshedDraftQuote =
            !useQuote &&
            sourceLine &&
            Number(old?.status) === 0 &&
            (Number(sourceLine.default_revision) !== quote.defaultRevision ||
              Number(sourceLine.cell_generation) !== quote.cellGeneration) &&
            parseDecimal(input.unitPrice, QUANTITY_PRICE) === quotedUnits;
          const price =
            sourceLine && (switched || refreshedDraftQuote)
              ? sourceLine.unit_price
              : input.unitPrice;
          const units = parseDecimal(price, QUANTITY_PRICE);
          const stored =
            !useQuote && sourceLine && parseDecimal(sourceLine.unit_price, QUANTITY_PRICE) === units
              ? sourceLine
              : undefined;
          const matchesQuote = units === quotedUnits;
          if (quote.source === "manual")
            throw new ApiError(
              409,
              "ITEM_NOT_FOR_SALE",
              "Không bán sản phẩm này cho khách đã chọn.",
            );
          if (!stored && !matchesQuote) {
            if (!principal || !hasPermission(principal, "sales.price_override"))
              throw new ApiError(
                403,
                "PRICE_OVERRIDE_REQUIRED",
                "Giá cần báo giá hiện tại hoặc quyền sửa giá",
              );
            await requireErpPermission(c, "sales.price_override");
          }
          Object.assign(line, {
            report_key_id: input.reportKeyId,
            stock_policy: 0,
            unit_price: price,
            line_total: multiplyDecimal(qty, price, QUANTITY_PRICE, LINE_AMOUNT),
            price_source: stored
              ? stored.price_source
              : matchesQuote
                ? quote.source === "default"
                  ? 0
                  : 1
                : 3,
            default_revision: stored ? stored.default_revision : quote.defaultRevision,
            cell_generation: stored ? stored.cell_generation : quote.cellGeneration,
            price_customer_id: stored ? stored.price_customer_id : next.customerId,
            quote_snapshot: stored ? stored.quote_snapshot : quote,
          });
        }
        lines.push(line);
      }
      version = { status, occurred_at: date, field_provenance: { source: "native" } };
      if (request.kind === "sale") {
        const money = calculateMoney(
          lines.map((l) => ({ qty: String(l.qty), unitPrice: String(l.unit_price) })),
          Boolean(customer!.vat_enabled),
        );
        Object.assign(version, {
          customer_id: next.customerId,
          customer_snapshot: {
            id: customer!.id,
            name: customer!.name,
            address: customer!.address,
          },
          address_snapshot: customer!.address,
          visible: Number(next.visible),
          vat_enabled: Number(Boolean(customer!.vat_enabled)),
          line_subtotal: money.subtotal,
          customer_subtotal: money.subtotal,
          discrepancy: "0",
          vat_amount: money.vatAmount,
          grand_total: money.total,
          calc_mode: 0,
          calculation_version: "exact-v1",
        });
      }
      if (request.kind !== "sale") version.notes = next.notes ?? null;
      if (request.kind === "adjustment") version.direction = direction;
    }
    return persistTransition(
      c,
      request,
      {
        header,
        old,
        oldLines,
        version,
        lines,
        date,
        deleteSale: deleting && request.kind === "sale",
        expectedNegatives:
          request.kind === "sale" ? next.expectedNegatives : (next.expectedNegatives ?? []),
        allowNegative:
          next.allowNegative ?? (request.kind === "sale" && next.expectedNegatives === undefined),
      },
      replay,
    );
  };
  return { permission, permissions, work };
}

type Posting = {
  deleteSale?: boolean;
  header?: RowDataPacket;
  old?: RowDataPacket;
  oldLines: RowDataPacket[];
  version: Record<string, unknown>;
  lines: Record<string, unknown>[];
  date: Date;
  cloneFrom?: string;
  allowNegative?: boolean;
  expectedNegatives?: readonly ExpectedNegative[];
};
type PostingRequest = BaseRequest & { kind: keyof typeof configs; action: string };
export async function checkLineage(
  c: PoolConnection,
  kind: keyof typeof configs,
  header: RowDataPacket,
  old: RowDataPacket,
  oldLines: RowDataPacket[],
) {
  const t = configs[kind];
  const exceptional =
    kind === "sale"
      ? old!.customer_id == null ||
        String(old!.calc_mode) === "1" ||
        oldLines.some(
          (l) =>
            String(l.stock_policy) !== "0" || parseDecimal(l.unit_price, QUANTITY_PRICE) === 0n,
        )
      : String(old!.non_posting) === "1" || oldLines.some((l) => String(l.non_posting) === "1");
  if (exceptional) {
    // The publication engine stores an exception reference, not a mapping UUID.
    // Accept only the original approved financial lines, including report-only rows.
    if (kind === "sale" && Number(header.source) === 1 && old.legacy_stored_subtotal != null) {
      const [[published]] = await c.execute<RowDataPacket[]>(
        `
            SELECT m.id FROM legacy_mappings m
            JOIN erp_publication_entities e ON e.mapping_id=m.id AND e.business_id=m.business_id AND e.dataset_id=m.dataset_id
            JOIN erp_publications p ON p.id=e.publication_id
            JOIN import_batches b ON b.id=p.batch_id AND b.dataset_id=m.dataset_id AND b.mapping_version=m.mapping_version AND b.source_version=m.source_version
            JOIN import_rows r ON r.id=m.source_row_id AND r.batch_id=b.id AND r.business_identity=m.business_id
            JOIN sales_order_versions v ON v.order_id=m.order_id AND v.revision=1
            JOIN erp_operations op ON op.id=v.operation_id AND op.order_id=m.order_id AND op.to_order_version_id=v.id
            JOIN sales_order_versions current_v ON current_v.id=? AND current_v.order_id=v.order_id
            WHERE m.order_id=? AND m.business_id=? AND m.entity_type=3 AND m.approved_at IS NOT NULL AND m.approved_by IS NOT NULL
            AND b.published_at IS NOT NULL AND b.approval IS NOT NULL AND op.action='imports.document' AND op.target_identity=m.business_id
            AND v.approval_ref=current_v.approval_ref AND v.customer_id=current_v.customer_id
            AND v.customer_subtotal=current_v.customer_subtotal AND v.line_subtotal=current_v.line_subtotal
            AND (SELECT COUNT(*) FROM sales_line_versions WHERE order_version_id=v.id)=?
            AND NOT EXISTS (
              SELECT 1 FROM sales_line_versions l LEFT JOIN sales_line_versions original
              ON original.order_version_id=v.id AND original.line_no=l.line_no
              AND original.sales_item_id <=> l.sales_item_id AND original.stock_policy=l.stock_policy
              AND original.report_key_id=l.report_key_id AND original.qty=l.qty AND original.unit_price=l.unit_price
              WHERE l.order_version_id=current_v.id AND original.id IS NULL
            ) LIMIT 1`,
        [old.id, header.id, header.business_identity, oldLines.length],
      );
      if (published) return;
    }
    // Published receipts are immutable until void; bind zero evidence to the
    // original approved publication and its exact document operation.
    if (
      kind === "receipt" &&
      Number(header.source) === 1 &&
      Number(old.revision) === 1 &&
      oldLines.length &&
      old.approval_ref?.trim() &&
      oldLines.every(
        (l) =>
          l.approval_ref === old.approval_ref &&
          (Number(l.non_posting) === 1) === (parseDecimal(l.qty, QUANTITY_PRICE) === 0n),
      ) &&
      Boolean(Number(old.non_posting)) === oldLines.every((l) => Number(l.non_posting) === 1)
    ) {
      const [[published]] = await c.execute<RowDataPacket[]>(
        `
        SELECT m.id FROM legacy_mappings m
        JOIN erp_publication_entities e ON e.mapping_id=m.id AND e.business_id=m.business_id AND e.dataset_id=m.dataset_id
        JOIN erp_publications p ON p.id=e.publication_id
        JOIN import_batches b ON b.id=p.batch_id AND b.dataset_id=m.dataset_id AND b.mapping_version=m.mapping_version AND b.source_version=m.source_version
        JOIN import_rows r ON r.id=m.source_row_id AND r.batch_id=b.id AND r.business_identity=m.business_id
        JOIN receipt_versions v ON v.id=? AND v.receipt_id=m.receipt_id AND v.revision=1
        JOIN erp_operations op ON op.id=v.operation_id AND op.receipt_id=m.receipt_id AND op.to_receipt_version_id=v.id
        WHERE m.receipt_id=? AND m.business_id=? AND m.entity_type=4 AND m.approved_at IS NOT NULL AND m.approved_by IS NOT NULL
        AND b.published_at IS NOT NULL AND b.approval IS NOT NULL AND op.action='imports.document' AND op.target_identity=m.business_id
        AND v.approval_ref=JSON_UNQUOTE(JSON_EXTRACT(v.field_provenance,'$.exceptionRefs[0]')) LIMIT 1`,
        [old.id, header.id, header.business_identity],
      );
      if (published) return;
    }
    const [[lineage]] = await c.execute<RowDataPacket[]>(
      `SELECT m.id FROM legacy_mappings m JOIN import_rows r ON r.id=m.source_row_id JOIN import_batches b ON b.id=r.batch_id AND b.dataset_id=m.dataset_id AND b.source_version=m.source_version AND b.mapping_version=m.mapping_version JOIN ${t.version} source ON source.public_id=JSON_UNQUOTE(JSON_EXTRACT(m.evidence,'$.sourceVersionId')) AND source.${t.doc}=m.${t.doc} JOIN ${t.version} current_source ON current_source.id=? AND current_source.approval_ref=m.public_id WHERE m.${t.doc}=? AND m.business_id=? AND source.approval_ref=m.public_id AND JSON_UNQUOTE(JSON_EXTRACT(source.field_provenance,'$.approvedSourceVersionId'))=source.public_id AND JSON_UNQUOTE(JSON_EXTRACT(current_source.field_provenance,'$.approvedSourceVersionId'))=source.public_id AND m.approved_by IS NOT NULL AND m.approved_at IS NOT NULL AND CHAR_LENGTH(TRIM(m.reason))>0 AND b.published_at IS NOT NULL AND b.approval IS NOT NULL LIMIT 1`,
      [old!.id, header.id, header.business_identity],
    );
    if (
      String(header.source) !== "1" ||
      !lineage ||
      (kind === "receipt" &&
        (!old!.approval_ref?.trim() ||
          oldLines.some((l) => String(l.non_posting) === "1" && !l.approval_ref?.trim()))) ||
      (kind === "sale" && oldLines.some((l) => String(l.stock_policy) === "1"))
    )
      throw new ApiError(
        403,
        "IMPORT_LINEAGE_REQUIRED",
        "Ngoại lệ cần nguồn nhập và phê duyệt đã lưu",
      );
  }
}
function transitionReplay(
  c: PoolConnection,
  actorId: BusinessId,
  request: Pick<PostingRequest, "key" | "payloadHash">,
  identity: { action: string; targetId: BusinessId; targetType: 0 | 1 | 2 },
) {
  const replay = async () => {
    const previous = await findOperation(c, actorId, request.key, request.payloadHash, identity);
    if (previous) {
      const { requiredPermissions, ...result } = previous.result as TransitionResult & {
        requiredPermissions?: string[];
      };
      if (
        !Array.isArray(requiredPermissions) ||
        !requiredPermissions.every((p) => typeof p === "string")
      )
        throw new ApiError(
          409,
          "OPERATION_AUTHORIZATION_MISSING",
          "Thao tác thiếu bằng chứng quyền đã dùng",
        );
      for (const required of requiredPermissions) await requireErpPermission(c, required);
      return { ...result, replayed: true };
    }
  };

  return replay;
}
// A missing result is provisional: a delayed writer may not have entered the gate yet.
export function reconcileSale(ctx: EngineContext, actor: AuthPrincipal, key: string) {
  return withErpWrite(ctx, actor, "sales.view", async (c) => {
    const { actorId } = await requireErpTransaction(c);
    const [[op]] = await c.execute<RowDataPacket[]>(
      "SELECT action,target_identity,payload_hash FROM erp_operations WHERE actor_identity=? AND client_key=? AND target_type=0 AND action IN ('create','edit','clone','confirm','hide','unhide','void','unvoid') FOR UPDATE",
      [actorId, key],
    );
    if (!op) return { saved: null };
    const result = await transitionReplay(
      c,
      actorId,
      { key, payloadHash: op.payload_hash },
      { action: op.action, targetId: op.target_identity, targetType: 0 },
    )();
    if (!result) throw conflict();
    return { saved: { id: op.target_identity, revision: result.revision } };
  });
}

// Undo uses the cancellation grant. Restoring a posted sale also requires sales.confirm in prepare.
export const salePermission = (action: string) =>
  "sales." + (action === "unvoid" ? "void" : action);

export async function applySaleCommand(
  ctx: EngineContext,
  actor: AuthPrincipal,
  request: BaseRequest & { kind: "sale"; action: string },
  prepare: (c: PoolConnection) => Promise<Posting>,
) {
  return withErpWrite(
    ctx,
    actor,
    salePermission(request.action),
    (c) => applySaleInTransaction(c, request, prepare),
    { shared: true, permissions: ["sales.view"] },
  );
}

export async function applySaleInTransaction(
  c: AuthorizedErpTransaction,
  request: BaseRequest & { kind: "sale"; action: string },
  prepare: (c: PoolConnection) => Promise<Posting>,
) {
  await requireErpPermission(c, "sales.view");
  await requireErpPermission(c, salePermission(request.action));
  const { actorId } = await requireErpTransaction(c);
  const replay = transitionReplay(c, actorId, request, {
    action: request.action,
    targetId: request.documentId,
    targetType: 0,
  });
  const previous = await replay();
  if (previous) return previous;
  if (request.expectedRevision) {
    await c.execute("SELECT id FROM sales_orders WHERE public_id=? FOR UPDATE", [
      request.documentId,
    ]);
    const committed = await replay();
    if (committed) return committed;
  }
  const posting = await prepare(c);
  if (String(posting.header?.revision ?? 0) !== String(request.expectedRevision)) throw conflict();
  return persistTransition(c, request, posting, replay);
}
async function persistTransition(
  c: PoolConnection,
  request: PostingRequest,
  {
    header,
    old,
    oldLines,
    version,
    lines,
    date,
    cloneFrom,
    deleteSale,
    allowNegative,
    expectedNegatives,
  }: Posting,
  replay: ReturnType<typeof transitionReplay>,
) {
  const { actorId, now } = await requireErpTransaction(c);
  const t = configs[request.kind];
  const identity = { action: request.action, targetId: request.documentId, targetType: t.type };
  const union = [
    ...new Set(
      [...oldLines, ...lines]
        .map((l) => l.sales_item_id)
        .filter(Boolean)
        .map(String),
    ),
  ].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
  if (!header) {
    const sequence = await documentSequence(c, request.kind, date);
    const committed = await replay();
    if (committed) return committed;
    const [[existing]] = await c.execute<RowDataPacket[]>(
      `SELECT id FROM ${t.header} WHERE public_id=?`,
      [request.documentId],
    );
    if (existing) throw conflict();
    await sequence.advance();
    try {
      const id = await insert(c, t.header, {
        public_id: request.documentId,
        code:
          request.kind === "sale"
            ? businessCode(configs.sale.prefix, request.documentId)
            : sequence.code,
        source: 0,
        ...(cloneFrom ? { clone_from_id: cloneFrom } : {}),
        created_by: actorId,
        created_at: now,
      });
      header = { id } as RowDataPacket;
    } catch (error) {
      if ((error as { code?: string }).code === "ER_DUP_ENTRY") {
        const [[winner]] = await c.execute<RowDataPacket[]>(
          `SELECT id FROM ${t.header} WHERE public_id=?`,
          [request.documentId],
        );
        if (winner) throw conflict();
        if (request.kind === "sale")
          throw new ApiError(409, "SALE_CODE_CONFLICT", "Không thể cấp mã phiếu. Hãy thử tạo lại.");
      }
      throw error;
    }
  }
  const revision = request.expectedRevision + 1;
  const operationId = await commitOperation(c, {
    ...identity,
    actorId,
    key: request.key,
    payloadHash: request.payloadHash,
    fromRevision: request.expectedRevision,
    toRevision: revision,
    result: null,
  });
  const [[op]] = await c.execute<RowDataPacket[]>(
    "SELECT CAST(id AS CHAR) id FROM erp_operations WHERE public_id=?",
    [operationId],
  );
  Object.assign(version, {
    public_id: randomUUID(),
    [t.doc]: header.id,
    revision,
    actor_id: actorId,
    operation_id: op.id,
    reason: request.reason,
    created_at: now,
  });
  const versionId = await insert(c, t.version, version);
  for (const line of lines)
    Object.assign(line, { public_id: randomUUID(), [t.parent]: versionId, [t.doc]: header.id });
  await insertBatch(c, t.line, lines);
  const before = effect(request.kind, old, oldLines),
    after = effect(request.kind, version, lines);
  const movements: Effect[] = [];
  for (const sku of union) {
    const delta = (after.get(sku) ?? 0n) - (before.get(sku) ?? 0n);
    if (delta !== 0n)
      movements.push({ salesItemId: sku as InternalId, qty: formatDecimal(delta, 4) });
  }
  const [[control]] = await c.query<RowDataPacket[]>(
    "SELECT CAST(data_revision AS CHAR) revision,maintenance_job_id FROM erp_aggregate_control WHERE id=1 FOR UPDATE",
  );
  if (
    !control ||
    control.maintenance_job_id != null ||
    BigInt(control.revision) >= 18446744073709551615n
  )
    throw new ApiError(409, "ERP_MAINTENANCE", "Dữ liệu đang được bảo trì");
  const dataRevision = String(BigInt(control.revision) + 1n) as InternalId;
  await c.execute(
    `UPDATE erp_operations SET ${t.doc}=?,${t.from}=?,${t.to}=?,data_revision=?,reason=? WHERE id=?`,
    [header.id, old?.id ?? null, versionId, dataRevision, request.reason, op.id],
  );
  // Permanent deletion removes the financial posting only. Normal cancellation
  // still reverses the quantities actually issued by the warehouse.
  if (deleteSale) movements.length = 0;
  else {
    const project = async () => {
      const actual = await applyStockDelta(
        c,
        operationId,
        movements,
        allowNegative,
        expectedNegatives,
      );
      movements.splice(0, movements.length, ...actual);
    };
    if (
      request.kind === "receipt" &&
      request.action === "receipt_create" &&
      request.key.startsWith("excel:") &&
      !old
    )
      await withProjectionBatch(c, [operationId], project, "receipt");
    else await project();
  }
  await applyRevenueChange(c, {
    operationId,
    oldVersionId: old?.id ?? null,
    newVersionId: versionId,
  });
  await c.execute(
    `UPDATE ${t.header} SET current_version_id=?,revision=?${request.kind === "sale" ? ",customer_id=?" : ""} WHERE id=?`,
    request.kind === "sale"
      ? [versionId, revision, version.customer_id, header.id]
      : [versionId, revision, header.id],
  );
  const [updated] = await c.execute<ResultSetHeader>(
    "UPDATE erp_aggregate_control SET data_revision=? WHERE id=1 AND data_revision=? AND maintenance_job_id IS NULL",
    [dataRevision, control.revision],
  );
  if (updated.affectedRows !== 1) throw conflict();
  const result: TransitionResult = {
    operationId,
    revision,
    movements,
    dataRevision,
    replayed: false,
  };
  const { permissions: requiredPermissions } = await requireErpTransaction(c);
  await c.execute("UPDATE erp_operations SET result=? WHERE id=?", [
    JSON.stringify({ ...result, requiredPermissions }),
    op.id,
  ]);
  await writeErpAudit(c, {
    ...identity,
    operationId,
    actorId,
    fromRevision: request.expectedRevision,
    toRevision: revision,
  });
  return result;
}
