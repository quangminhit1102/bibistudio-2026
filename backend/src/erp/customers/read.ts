import { codeSort } from "../code-sort";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { hasPermission } from "../../authorization/permissions";
import { ApiError } from "../../http/errors";
import type { BusinessId } from "../contracts";
import { readScope, validId } from "../read/context";
import type { Action, Fields, Source, State } from "./contracts";
import { erpCustomerScope } from "./scope";

type Summary = Pick<Fields, "name" | "address" | "phone" | "email" | "representative"> & {
  id: BusinessId;
  code: string;
  source: Source;
  state: State;
  revision: number;
  vat: number;
  vatRate: number;
  active: number;
  deleted: string | null;
};
type Detail = Omit<Summary, "vat"> &
  Fields & {
    updatedAt: string;
    lockedFields: string[];
    allowedActions: Action[];
  };

const offset = z
  .union([z.string().regex(/^\d+$/).transform(Number), z.number()])
  .pipe(z.int().min(0).max(10000000))
  .default(0);
export function invalidFilter(field: string) {
  const code = "ERP_READ_INPUT";
  const message = "Bộ lọc hoặc con trỏ không hợp lệ";
  return new ApiError(400, code, message, { fields: [{ field, code, message }] });
}
const search = z
  .string()
  .trim()
  .refine((value) => Array.from(value).length <= 100)
  .default("");
const query = z.strictObject({
  export: z.literal("1").optional(),
  row: offset,
  limit: z.enum(["10", "20", "50", "100"]).default("50").transform(Number),
  sort: z
    .enum(["code", "name", "phone", "address", "email", "representative", "vat", "state"])
    .default("code"),
  direction: z.enum(["asc", "desc"]).default("asc"),
  vat: z.enum(["yes", "no", "all"]).default("all"),
  q: search,
  // The shared workspace sends both matrix controls even on the customer page.
  column: offset,
  customer: search,
  source: z.enum(["all", "excel_import", "erp_native"]).default("all"),
  status: z.enum(["all", "active", "inactive", "hidden", "deleted"]).default("active"),
});

const columns = `id,code,name,address,phone,email,representative,vat_enabled vat,(vat_rate+0e0) vatRate,active,
  deleted_at deleted,revision,code_provenance source,
  CASE WHEN deleted_at IS NOT NULL THEN 'deleted' WHEN active=1 THEN 'active' ELSE 'inactive' END state`;

function scope(c: PoolConnection) {
  return erpCustomerScope(
    "customers",
    hasPermission(readScope(c, "customers.view").principal, "customers.restore"),
  );
}

export async function listCustomers(c: PoolConnection, raw: unknown) {
  const where = [
    scope(c),
    "LOWER(CONCAT_WS(' ',code,name,address,phone)) LIKE LOWER(?) ESCAPE '='",
  ];
  const parsed = query.safeParse(raw);
  if (!parsed.success) throw invalidFilter(String(parsed.error.issues[0].path[0] ?? "query"));
  if (parsed.data.export) readScope(c, "customers.export");
  const { row, q, status, source, limit, sort, direction, vat } = parsed.data;
  const values = ["%" + q.replace(/[=%_]/g, "=$&") + "%"];
  if (/^KH-[a-f0-9]{1,8}$/i.test(q)) {
    where[1] = "(" + where[1] + " OR LOWER(code) LIKE LOWER(?))";
    values.push("ERP-" + q.slice(3).toLowerCase() + "%");
  }
  if (vat !== "all") where.push(vat === "yes" ? "vat_enabled=1" : "vat_enabled=0");
  if (source !== "all") {
    where.push("code_provenance=?");
    values.push(source);
  }
  if (status === "all") where.push("deleted_at IS NULL");
  if (status === "deleted") {
    if (!readScope(c, "customers.restore").principal.fullAccess)
      throw new ApiError(403, "FORBIDDEN", "Chỉ quản trị viên được xem thùng rác.");
    where.push("deleted_at IS NOT NULL");
  } else if (status !== "all") {
    where.push("deleted_at IS NULL", status === "active" ? "active=1" : "active=0");
  }
  const [[count]] = await c.execute<RowDataPacket[]>(
    `SELECT COUNT(*) total FROM customers WHERE ${where.join(" AND ")}`,
    values,
  );
  const [rows] = await c.execute<(RowDataPacket & Summary)[]>(
    `SELECT ${columns},CASE WHEN COALESCE(TRIM(JSON_UNQUOTE(JSON_EXTRACT(extra,'$.companyName'))),'')<>'' AND COALESCE(TRIM(JSON_UNQUOTE(JSON_EXTRACT(extra,'$.billingAddress'))),'')<>'' AND COALESCE(TRIM(JSON_UNQUOTE(JSON_EXTRACT(extra,'$.invoiceEmails'))),'')<>'' AND COALESCE(TRIM(JSON_UNQUOTE(JSON_EXTRACT(extra,'$.taxCode'))),'')<>'' THEN 1 ELSE 0 END invoiceComplete FROM customers WHERE ${where.join(" AND ")} ORDER BY ${sort === "code" ? codeSort("KH") : sort} ${direction},id LIMIT ${limit} OFFSET ${row}`,
    values,
  );
  return {
    customers: rows,
    moreCustomers: row + limit < Number(count.total),
    total: Number(count.total),
  };
}

export const taxCodeColumn = `CASE WHEN JSON_TYPE(JSON_EXTRACT(extra, '$.taxCode')) = 'STRING'
  THEN JSON_UNQUOTE(JSON_EXTRACT(extra, '$.taxCode')) END AS taxCode,CASE WHEN JSON_TYPE(JSON_EXTRACT(extra,'$.companyName'))='STRING' THEN JSON_UNQUOTE(JSON_EXTRACT(extra,'$.companyName')) END companyName,CASE WHEN JSON_TYPE(JSON_EXTRACT(extra,'$.billingAddress'))='STRING' THEN JSON_UNQUOTE(JSON_EXTRACT(extra,'$.billingAddress')) END billingAddress,CASE WHEN JSON_TYPE(JSON_EXTRACT(extra,'$.invoiceEmails'))='STRING' THEN JSON_UNQUOTE(JSON_EXTRACT(extra,'$.invoiceEmails')) END invoiceEmails`;

type ProfileRow = Summary &
  Pick<
    Detail,
    "kind" | "notes" | "taxCode" | "companyName" | "billingAddress" | "invoiceEmails" | "updatedAt"
  >;
export async function visibleCustomer(c: PoolConnection, id: BusinessId) {
  const where = scope(c);
  if (!validId(id)) throw invalidFilter("id");
  const [[row]] = await c.execute<(RowDataPacket & ProfileRow)[]>(
    `SELECT ${columns},kind,notes,${taxCodeColumn},updated_at updatedAt FROM customers WHERE id=? AND ${where}`,
    [id],
  );
  if (!row) throw new ApiError(404, "CUSTOMER_NOT_FOUND", "Không tìm thấy khách hàng.");
  return row;
}

export const contactFields = ["phone", "email", "representative", "notes"] as const;
type Snapshot = Record<string, unknown>;
export function readSnapshot(value: unknown): Snapshot | null {
  const data = typeof value === "string" ? JSON.parse(value) : value;
  return data && typeof data === "object" && !Array.isArray(data) ? data : null;
}

export async function excelOrigin(c: PoolConnection, customer: Pick<Summary, "id" | "revision">) {
  // Only known Website versions may precede the original Excel snapshot.
  const [[version]] = await c.execute<RowDataPacket[]>(
    `SELECT id,revision,before_snapshot,after_snapshot FROM erp_master_versions
     WHERE entity_type=0 AND customer_id=? AND entity_identity=?
       AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(after_snapshot,'$.code_provenance')),'') <> 'legacy_internal'
     ORDER BY revision LIMIT 1`,
    [customer.id, customer.id],
  );
  const origin = originalSnapshot(customer, version);
  if (!origin) return null;
  if (!origin.needsPublication) return origin.after;
  const [[publication]] = await c.execute<RowDataPacket[]>(
    `SELECT (h.created_at<=o.created_at AND h.actor_id=p.actor_id AND h.reason=o.reason
      AND o.action='imports.publish' AND o.state=1) matchesOrigin
     FROM erp_master_versions h
     JOIN legacy_mappings m ON m.customer_id=h.customer_id AND m.business_id=h.entity_identity AND m.entity_type=0
     JOIN erp_publication_entities e ON e.mapping_id=m.id AND e.business_id=m.business_id
     JOIN erp_publications p ON p.id=e.publication_id
     JOIN erp_operations o ON o.id=p.operation_id
     WHERE h.id=? ORDER BY p.data_revision LIMIT 1`,
    [version.id],
  );
  return Number(publication?.matchesOrigin) === 1 ? origin.after : null;
}

export function originalSnapshot(
  customer: Pick<Summary, "id" | "revision">,
  version: RowDataPacket | undefined,
) {
  if (!version) return null;
  const after = readSnapshot(version.after_snapshot);
  const revision = Number(version.revision);
  if (
    after?.code_provenance !== "excel_import" ||
    after.id !== customer.id ||
    !Number.isSafeInteger(revision) ||
    (after.revision !== revision && after.revision !== String(revision)) ||
    revision > customer.revision
  )
    return null;
  if (revision === 1)
    return version.before_snapshot === null ? { after, needsPublication: false } : null;
  const before = readSnapshot(version.before_snapshot);
  if (
    before?.id !== customer.id ||
    (before.revision !== revision - 1 && before.revision !== String(revision - 1))
  )
    return null;
  if (before.code_provenance === "legacy_internal") return { after, needsPublication: false };
  // Publishing a pre-existing Excel row preserves contacts. A later edit can copy
  // the reason, but must not stand in for the original publication.
  if (
    before.code_provenance !== "excel_import" ||
    contactFields.some((field) => before[field] !== after[field])
  )
    return null;
  return { after, needsPublication: true };
}

export async function customerDetail(c: PoolConnection, id: BusinessId): Promise<Detail> {
  const row = await visibleCustomer(c, id);
  const { principal } = readScope(c, "customers.view");
  const actions: Action[] =
    row.state === "deleted"
      ? ["restore"]
      : ["update", row.state === "active" ? "deactivate" : "activate"];
  if (row.source === "erp_native" && row.state === "inactive") actions.push("delete");
  const lockedFields = ["code", "source"];
  if (row.source === "excel_import") {
    lockedFields.push("name", "kind", "address", "vat", "vatRate", "taxCode");
    const original = await excelOrigin(c, row);
    for (const field of contactFields) if (original?.[field] !== null) lockedFields.push(field);
  }
  return {
    ...row,
    vat: Boolean(row.vat),
    extra: null,
    lockedFields,
    allowedActions: actions.filter((action) => hasPermission(principal, "customers." + action)),
  };
}
