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
  row: offset,
  q: search,
  // The shared workspace sends both matrix controls even on the customer page.
  column: offset,
  customer: search,
  source: z.enum(["all", "excel_import", "erp_native"]).default("all"),
  status: z.enum(["all", "active", "inactive", "hidden", "deleted"]).default("active"),
});

const columns = `id,code,name,address,phone,email,representative,vat_enabled vat,active,
  deleted_at deleted,revision,code_provenance source,
  CASE WHEN deleted_at IS NOT NULL THEN 'deleted' WHEN active=1 THEN 'active' ELSE 'inactive' END state`;

function scope(c: PoolConnection) {
  return erpCustomerScope(
    "customers",
    hasPermission(readScope(c, "customers.view").principal, "customers.restore"),
  );
}

export async function listCustomers(c: PoolConnection, raw: unknown) {
  const where = [scope(c), "CONCAT_WS(' ',code,name,address,phone) LIKE ? ESCAPE '='"];
  const parsed = query.safeParse(raw);
  if (!parsed.success) throw invalidFilter(String(parsed.error.issues[0].path[0] ?? "query"));
  const { row, q, status, source } = parsed.data;
  const values = ["%" + q.replace(/[=%_]/g, "=$&") + "%"];
  if (source !== "all") {
    where.push("code_provenance=?");
    values.push(source);
  }
  if (status === "deleted") {
    readScope(c, "customers.restore");
    where.push("deleted_at IS NOT NULL");
  } else if (status !== "all") {
    where.push("deleted_at IS NULL", status === "active" ? "active=1" : "active=0");
  }
  const [rows] = await c.execute<(RowDataPacket & Summary)[]>(
    `SELECT ${columns} FROM customers WHERE ${where.join(" AND ")} ORDER BY code,id LIMIT 51 OFFSET ${row}`,
    values,
  );
  return { customers: rows.slice(0, 50), moreCustomers: rows.length > 50 };
}

type ProfileRow = Summary & Pick<Detail, "kind" | "notes" | "updatedAt">;
export async function visibleCustomer(c: PoolConnection, id: BusinessId) {
  const where = scope(c);
  if (!validId(id)) throw invalidFilter("id");
  const [[row]] = await c.execute<(RowDataPacket & ProfileRow)[]>(
    `SELECT ${columns},kind,notes,updated_at updatedAt FROM customers WHERE id=? AND ${where}`,
    [id],
  );
  if (!row) throw new ApiError(404, "CUSTOMER_NOT_FOUND", "Không tìm thấy khách hàng.");
  return row;
}

// Adoption may leave a Website version immediately before the first ERP snapshot.
export const erpVersion = `COALESCE(JSON_UNQUOTE(JSON_EXTRACT(after_snapshot,'$.code_provenance')),'erp_native') IN ('excel_import','erp_native')`;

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
    lockedFields.push("name", "kind", "address", "vat");
    const [[initial]] = await c.execute<RowDataPacket[]>(
      `SELECT after_snapshot snapshot FROM erp_master_versions WHERE entity_type=0 AND customer_id=? AND ${erpVersion} ORDER BY revision LIMIT 1`,
      [id],
    );
    const original =
      typeof initial?.snapshot === "string" ? JSON.parse(initial.snapshot) : initial?.snapshot;
    for (const field of ["phone", "email", "representative", "notes"] as const)
      if ((original ?? row)[field]) lockedFields.push(field);
  }
  return {
    ...row,
    vat: Boolean(row.vat),
    extra: null,
    lockedFields,
    allowedActions: actions.filter((action) => hasPermission(principal, "customers." + action)),
  };
}
