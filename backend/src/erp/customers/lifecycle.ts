import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { ApiError } from "../../http/errors";
import type { BusinessId } from "../contracts";
import type { Fields, Intent, Source, State } from "./contracts";
import { taxCodeColumn } from "./read";
import { verifyCustomerSource } from "./source";
import { erpCustomerScope } from "./scope";

async function hasDraft(c: PoolConnection, id: BusinessId) {
  const [rows] = await c.execute<RowDataPacket[]>(
    `SELECT 1 FROM sales_order_versions v JOIN sales_orders o ON o.current_version_id=v.id
     WHERE v.customer_id=? AND v.status=0 LIMIT 1`,
    [id],
  );
  return rows.length > 0;
}

async function hasDependencies(c: PoolConnection, id: BusinessId) {
  const references = [
    "price_cells WHERE customer_id=?",
    "sales_orders WHERE customer_id=?",
    "sales_order_versions WHERE customer_id=?",
    "sales_line_versions WHERE price_customer_id=?",
    "legacy_mappings WHERE customer_id=?",
    "legacy_mappings WHERE entity_type=0 AND business_id=?",
    "erp_publication_entities WHERE business_id=?",
    "erp_order_current WHERE customer_id=?",
    "erp_customer_month WHERE customer_id=?",
    "erp_rebuild_rows WHERE customer_id=?",
  ];
  const [[row]] = await c.execute<RowDataPacket[]>(
    "SELECT " +
      references.map((ref) => "EXISTS(SELECT 1 FROM " + ref + ")").join(" OR ") +
      " AS linked",
    references.map(() => id),
  );
  return Number(row.linked) === 1;
}

const transitions = {
  deactivate: ["active", "inactive"],
  activate: ["inactive", "active"],
  delete: ["inactive", "deleted"],
  restore: ["deleted", "inactive"],
} as const;

export const blockerMessages = {
  CUSTOMER_STATE: "Trạng thái khách hàng không cho phép thao tác này.",
  CUSTOMER_DEPENDENCIES: "Khách có dữ liệu liên quan. Giữ ở trạng thái ngừng.",
  CUSTOMER_INCOMPLETE: "Cần bổ sung thông tin khách hàng trước khi mở lại.",
  CUSTOMER_SOURCE: "Không thể mở lại. Cần đối soát hồ sơ Excel.",
  CUSTOMER_DRAFT: "Khách đang có phiếu nháp. Xử lý phiếu trước khi tiếp tục.",
};

export type Profile = Omit<Fields, "extra"> & {
  id: BusinessId;
  code: string;
  revision: number;
  state: State;
  source: Source;
};

export const identity = `id,code,name,phone,email,
  CASE WHEN deleted_at IS NOT NULL THEN 'deleted' WHEN active=1 THEN 'active' ELSE 'inactive' END state`;

export async function loadProfile(
  c: PoolConnection,
  includeDeleted: boolean,
  intent: Exclude<Intent, { action: "create" }>,
) {
  const [[row]] = await c.execute<(RowDataPacket & Profile & { extraType: string | null })[]>(
    `SELECT ${identity},kind,vat_enabled vat,(vat_rate+0e0) vatRate,address,notes,representative,${taxCodeColumn},JSON_TYPE(extra) extraType,revision,code_provenance source
     FROM customers WHERE id=? AND ${erpCustomerScope("customers", includeDeleted)}`,
    [intent.id],
  );
  if (!row) throw new ApiError(404, "CUSTOMER_NOT_FOUND", "Không tìm thấy khách hàng.");
  const { extraType, ...profile } = row;
  if (
    intent.action === "update" &&
    (intent.changes.taxCode !== undefined ||
      intent.changes.companyName !== undefined ||
      intent.changes.billingAddress !== undefined ||
      intent.changes.invoiceEmails !== undefined) &&
    extraType !== null &&
    extraType !== "OBJECT"
  )
    throw new ApiError(
      409,
      "CUSTOMER_EXTRA_INVALID",
      "Không thể cập nhật mã số thuế với dữ liệu mở rộng hiện tại.",
    );
  return { ...profile, vat: Boolean(row.vat) };
}

export async function checkLifecycle(
  c: PoolConnection,
  id: BusinessId,
  intent: Intent,
  profile?: Profile,
) {
  const blockers: (keyof typeof blockerMessages)[] = [];
  if (intent.action === "create") return { state: "active" as State, blockers };
  profile ??= await loadProfile(c, true, intent);
  if (profile.id !== id || intent.id !== id || profile.revision !== intent.expectedRevision)
    throw new ApiError(409, "CUSTOMER_REVISION", "Khách đã được cập nhật.");
  const { action } = intent;
  const state = action === "update" ? profile.state : transitions[action][1];
  if (action === "update" ? profile.state === "deleted" : profile.state !== transitions[action][0])
    blockers.push("CUSTOMER_STATE");
  if (action === "delete" && (profile.source !== "erp_native" || (await hasDependencies(c, id))))
    blockers.push("CUSTOMER_DEPENDENCIES");
  if (action === "activate") {
    if (profile.source === "excel_import") {
      try {
        await verifyCustomerSource(c, id);
      } catch (error) {
        if (!(error instanceof ApiError && error.code === "CUSTOMER_SOURCE")) throw error;
        blockers.push("CUSTOMER_SOURCE");
      }
    } else if (
      !profile.code?.trim() ||
      !profile.name.trim() ||
      !["individual", "company", "bookstore"].includes(profile.kind)
    )
      blockers.push("CUSTOMER_INCOMPLETE");
    else {
      const [links] = await c.execute<RowDataPacket[]>(
        `SELECT 1 WHERE EXISTS(SELECT 1 FROM legacy_mappings WHERE entity_type=0 AND (customer_id=? OR business_id=?))
        OR EXISTS(SELECT 1 FROM erp_publication_entities WHERE business_id=?)
        OR EXISTS(SELECT 1 FROM erp_master_versions WHERE entity_type=0 AND (customer_id=? OR entity_identity=?)
          AND JSON_UNQUOTE(JSON_EXTRACT(after_snapshot,'$.code_provenance'))='excel_import')`,
        [id, id, id, id, id],
      );
      if (links.length) blockers.push("CUSTOMER_SOURCE");
    }
  }
  const vatChanged =
    action === "update" && intent.changes.vat !== undefined && intent.changes.vat !== profile.vat;
  if ((action === "delete" || vatChanged) && (await hasDraft(c, id)))
    blockers.push("CUSTOMER_DRAFT");
  return { state, blockers };
}
