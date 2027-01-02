import { codeSort } from "../code-sort";
import { businessSettings } from "../settings";
import { tablePage } from "../read/table";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { ApiError } from "../../http/errors";
import { groupId } from "../sheet-import/identity";
import { validate } from "../../http/validation";
import { parseDecimal, formatDecimal } from "../decimal";
import { erpCustomerScope } from "../customers/scope";
import { readScope } from "../read/context";
import { normalizeSearchName } from "../pricing";
import { filters, search } from "./contracts";
import { totals } from "./words";

export type RecordData = Record<string, unknown>;
export const json = (value: unknown) => (typeof value === "string" ? JSON.parse(value) : value);
export const conflict = () =>
  new ApiError(
    409,
    "REVISION_CONFLICT",
    "Phiếu đã thay đổi hoặc trạng thái không hợp lệ. Hãy tải lại.",
  );
const notFound = () => new ApiError(404, "NOT_FOUND", "Không tìm thấy phiếu bán.");
const like = (q: string) => "%" + q.replace(/[=%_]/g, "=$&") + "%";
const page = (rows: unknown[]) => ({ rows: rows.slice(0, 25), more: rows.length > 25 });
const decimal = (v: unknown, scale = 4) =>
  formatDecimal(parseDecimal(String(v), { scale, precision: 46 }), scale);
export function businessDay(value: unknown) {
  const date = value instanceof Date ? value : new Date(String(value).replace(" ", "T") + "Z");
  return new Date(+date + 7 * 3600000).toISOString().slice(0, 10);
}
function customerName(v: RecordData) {
  const snap = json(v.customer_snapshot);
  return snap?.name ?? snap?.value ?? "Chưa xác định";
}
export function summary(v: RecordData) {
  const vat = Number(v.vat_enabled) === 1;
  const vatRate: number =
    json(v.field_provenance)?.orderVatPercent ?? Math.round(Number(v.vat_rate ?? 0.08) * 100);
  const amounts =
    v.words_rule_version && v.grand_total != null && v.vat_amount != null
      ? { grand_total: decimal(v.grand_total, 10), vat_amount: decimal(v.vat_amount, 10) }
      : totals(String(v.line_subtotal), vat, vatRate);
  return {
    id: v.orderPublicId ?? null,
    code: v.code ?? null,
    revision: Number(v.revision ?? 0),
    day: businessDay(v.occurred_at),
    status: ["draft", "confirmed", "void"][Number(v.status)],
    visible: Number(v.visible) === 1,
    customerId: v.customer_id,
    name: customerName(v),
    vatRate,
    vat,
    subtotal: decimal(v.line_subtotal, 8),
    customerSubtotal: decimal(v.customer_subtotal, 8),
    total: amounts.grand_total,
    vatAmount: amounts.vat_amount,
    legacy: v.legacy_stored_subtotal != null,
  };
}
function inferred(record: RecordData, labels: Record<string, string>) {
  const provenance = json(record.field_provenance);
  return Object.entries(labels).flatMap(([field, label]) =>
    provenance?.[field]?.inferred ? [label] : [],
  );
}
export function snapshot(v: RecordData, lines: RecordData[]) {
  const base = summary(v);
  const amounts =
    v.amount_in_words && v.words_rule_version ? v : totals(base.subtotal, base.vat, base.vatRate);
  const company = json(v.company_header);
  return {
    ...base,
    invoice: json(v.field_provenance)?.billing,
    inferred: inferred(v, {
      customerName: "Khách hàng",
      address: "Địa chỉ",
      vatEnabled: "VAT",
      companyHeader: "Đơn vị",
      template: "Mẫu in",
      amountInWords: "Bằng chữ",
    }),
    address: v.address_snapshot ?? "",
    notes: v.notes ?? "",
    company: company?.name ?? company?.value ?? "",
    template: v.template_version ?? "A4-v1",
    words: v.amount_in_words ?? amounts.amount_in_words,
    wordsRule: v.words_rule_version ?? amounts.words_rule_version,
    customerRevision: json(v.customer_snapshot)?.revision ?? null,
    lines: lines.map((l) => ({
      id: l.public_id ?? null,
      itemId: l.itemId ?? null,
      qty: decimal(l.qty),
      price: decimal(l.unit_price),
      amount: decimal(l.line_total, 8),
      inferred: [
        ...inferred(l, { name: "Tên", unit: "Đơn vị tính" }),
        ...((json(l.field_provenance)?.barcode?.inferred ?? (l.raw_key && l.barcode_snapshot))
          ? ["Mã"]
          : []),
      ],
      priceCustomerId: l.price_customer_id ?? null,
      priceSource: ["default", "custom", "excel", "manual"][Number(l.price_source)],
      name: l.name_snapshot,
      unit: l.unit_snapshot ?? "",
      barcode: l.barcode_snapshot ?? "",
      reportOnly: Number(l.stock_policy) !== 0,
    })),
  };
}
export async function list(
  c: PoolConnection,
  raw: unknown,
  kind: "customers" | "customer-options" | "items" | "orders" | "history",
  id?: string,
) {
  readScope(c, "sales.view");
  if (kind === "customer-options") {
    const { q, offset } = validate(search, raw);
    // Historical customers remain selectable even after deactivation.
    const [rows] = await c.query<RowDataPacket[]>(
      `WITH ranked AS (
         SELECT v.customer_id AS id, v.customer_snapshot,
           ROW_NUMBER() OVER (PARTITION BY v.customer_id ORDER BY v.created_at DESC, v.id DESC) AS position_in_customer
         FROM sales_orders o JOIN sales_order_versions v ON v.id=o.current_version_id
         WHERE v.customer_id IS NOT NULL
       ), options_by_id AS (
         SELECT id, JSON_UNQUOTE(JSON_EXTRACT(customer_snapshot,'$.code')) AS code,
           COALESCE(JSON_UNQUOTE(JSON_EXTRACT(customer_snapshot,'$.name')),
                    JSON_UNQUOTE(JSON_EXTRACT(customer_snapshot,'$.value')), 'Chưa xác định') AS name
         FROM ranked WHERE position_in_customer=1
       )
       SELECT id, code, name FROM options_by_id
       WHERE LOWER(CONCAT_WS(' ',code,name)) LIKE LOWER(?) ESCAPE '=' ORDER BY name,code,id LIMIT 26 OFFSET ?`,
      [like(q), offset],
    );
    return page(rows);
  }
  if (kind === "customers" || kind === "items") {
    const { q, offset } = validate(search, raw);
    const [rows] =
      kind === "customers"
        ? await c.query<RowDataPacket[]>(
            `SELECT id,name,code,address,revision,CASE WHEN JSON_TYPE(JSON_EXTRACT(extra,'$.companyName'))='STRING' THEN JSON_UNQUOTE(JSON_EXTRACT(extra,'$.companyName')) END companyName,CASE WHEN JSON_TYPE(JSON_EXTRACT(extra,'$.billingAddress'))='STRING' THEN JSON_UNQUOTE(JSON_EXTRACT(extra,'$.billingAddress')) END billingAddress,CASE WHEN JSON_TYPE(JSON_EXTRACT(extra,'$.invoiceEmails'))='STRING' THEN JSON_UNQUOTE(JSON_EXTRACT(extra,'$.invoiceEmails')) END invoiceEmails,JSON_UNQUOTE(JSON_EXTRACT(extra,'$.taxCode')) taxCode,vat_enabled vat,? vatRate FROM customers WHERE ${erpCustomerScope("customers", false)} AND active=1 AND LOWER(CONCAT_WS(' ',code,name)) LIKE LOWER(?) ESCAPE '=' ORDER BY name,id LIMIT 26 OFFSET ?`,
            [(await businessSettings(c)).rate, like(q), offset],
          )
        : await c.query<RowDataPacket[]>(
            `SELECT public_id id,code,name,barcode,unit FROM sales_items WHERE active=1 AND deleted_at IS NULL AND archived_at IS NULL AND (LOWER(CONCAT_WS(' ',code,name,barcode)) LIKE LOWER(?) ESCAPE '=' OR name_search LIKE ? ESCAPE '=') ORDER BY barcode=? DESC,name_search,id LIMIT 26 OFFSET ?`,
            [like(q), like(normalizeSearchName(q)), q, offset],
          );
    return page(rows);
  }
  const {
    q,
    offset,
    status,
    sort,
    direction,
    limit,
    vat,
    from,
    to,
    customerId,
    export: csv,
  } = validate(filters, raw);
  if (csv) readScope(c, "sales.export");
  const history = kind === "history";
  if (history) readScope(c, "sales.history");
  const selectedCustomer = history ? undefined : customerId;
  const state = {
    all: "1",
    draft: "v.status=0",
    confirmed: "v.status=1 AND v.visible=1",
    hidden: "v.status=1 AND v.visible=0",
    void: "v.status=2",
  }[status];
  const orderBy = history
    ? "v.revision"
    : {
        code: codeSort("PMH", "o.code"),
        day: "v.occurred_at",
        vat: "v.vat_enabled",
        name: "COALESCE(JSON_UNQUOTE(JSON_EXTRACT(v.customer_snapshot,'$.name')),JSON_UNQUOTE(JSON_EXTRACT(v.customer_snapshot,'$.value')))",
        status: "v.status",
      }[sort ?? "day"];
  const [rows] = await c.query<RowDataPacket[]>(
    `SELECT ${limit ? "COUNT(*) OVER() resultCount," : ""}o.public_id orderPublicId,o.code,v.revision,v.created_at,v.grand_total,v.vat_rate,v.field_provenance,v.vat_amount,v.words_rule_version,v.status,v.visible,v.customer_id,v.customer_snapshot,v.occurred_at,v.vat_enabled,v.line_subtotal,v.customer_subtotal,v.legacy_stored_subtotal,
 IF(o.source=1 AND v.revision=1,'Nhập từ Excel',v.reason) reason,u.display_name actor
 FROM sales_orders o JOIN sales_order_versions v ON ${history ? "v.order_id=o.id" : "v.id=o.current_version_id"} LEFT JOIN users u ON u.id=v.actor_id
 WHERE ${history ? "o.public_id=?" : "(o.public_id=? OR EXISTS(SELECT 1 FROM sales_order_versions firstVersion WHERE firstVersion.order_id=o.id AND firstVersion.revision=1 AND LOWER(JSON_UNQUOTE(JSON_EXTRACT(firstVersion.field_provenance,'$.sheetGroup')))=LOWER(?)) OR LOWER(o.code) LIKE LOWER(?) ESCAPE '=' OR LOWER(COALESCE(JSON_UNQUOTE(JSON_EXTRACT(v.customer_snapshot,'$.name')),JSON_UNQUOTE(JSON_EXTRACT(v.customer_snapshot,'$.value')))) LIKE LOWER(?) ESCAPE '=')"} AND ${state}
 ${selectedCustomer ? "AND v.customer_id=?" : ""}
 ${vat ? "AND v.vat_enabled=?" : ""}
 ${from ? "AND v.occurred_at>=DATE_SUB(?,INTERVAL 7 HOUR)" : ""}
 ${to ? "AND v.occurred_at<DATE_ADD(?,INTERVAL 17 HOUR)" : ""}
 ORDER BY ${orderBy} ${direction ?? "desc"},v.id DESC LIMIT ? OFFSET ?`,
    [
      ...(history ? [id] : [groupId(q), q, like(q), like(q)]),
      ...(selectedCustomer ? [selectedCustomer] : []),
      ...(vat ? [vat === "yes" ? 1 : 0] : []),
      ...(from ? [from + " 00:00:00"] : []),
      ...(to ? [to + " 00:00:00"] : []),
      (limit ?? 25) + 1,
      offset,
    ],
  );
  return tablePage(
    rows.map((r) => ({
      ...summary(r),
      ...(history ? { actor: r.actor, reason: r.reason, createdAt: r.created_at } : {}),
    })),
    limit,
    rows[0]?.resultCount,
  );
}
export async function load(c: PoolConnection, id: string, revision?: number, write = false) {
  const [[header]] = await c.execute<RowDataPacket[]>(
    "SELECT * FROM sales_orders WHERE public_id=?" + (write ? " FOR UPDATE" : ""),
    [id],
  );
  if (!header) throw notFound();
  const [[old]] = await c.execute<RowDataPacket[]>(
    `SELECT v.*,CAST(v.customer_snapshot AS CHAR) customer_snapshot,CAST(v.field_provenance AS CHAR) field_provenance,CAST(v.company_header AS CHAR) company_header FROM sales_order_versions v WHERE order_id=? AND revision=?`,
    [header.id, revision ?? header.revision],
  );
  if (!old) throw notFound();
  const [lines] = await c.execute<RowDataPacket[]>(
    `SELECT l.*,CAST(l.field_provenance AS CHAR) field_provenance,CAST(l.quote_snapshot AS CHAR) quote_snapshot,s.public_id itemId FROM sales_line_versions l LEFT JOIN sales_items s ON s.id=l.sales_item_id WHERE l.order_version_id=? ORDER BY line_no`,
    [old.id],
  );
  return { header, old, lines };
}
export async function detail(c: PoolConnection, id: string, revision?: number, print = false) {
  readScope(c, "sales.view");
  if (print) readScope(c, "sales.print");
  const { old, header, lines } = await load(c, id, revision);
  if (String(header.revision) !== String(old.revision)) readScope(c, "sales.history");
  const sale = snapshot({ ...old, code: header.code, orderPublicId: header.public_id }, lines);
  if (print) return sale;
  const [[customer]] = await c.execute<RowDataPacket[]>(
    `SELECT vat_enabled,vat_rate FROM customers WHERE id=? AND ${erpCustomerScope("customers", false)} AND active=1`,
    [old.customer_id],
  );
  return {
    ...sale,
    currentRevision: Number(header.revision),
    customerVatRate: Number(customer?.vat_enabled) === 1 ? Number(customer?.vat_rate ?? 10) : 10,
    customerVat: customer ? Number(customer.vat_enabled) === 1 : null,
  };
}
