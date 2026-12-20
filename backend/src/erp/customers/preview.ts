import { createHmac } from "node:crypto";
import jwt from "jsonwebtoken";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { AuthPrincipal } from "../../auth/service";
import { assertPermission, hasPermission } from "../../authorization/permissions";
import { normalizeEmail, normalizeName, phoneDigits } from "../../content/customer-import";
import { ApiError } from "../../http/errors";
import type { BusinessId } from "../contracts";
import { canonical } from "../import/identity";
import type { Fields, Intent, Source, State } from "./contracts";
import { excelOrigin } from "./read";
import { erpCustomerScope } from "./scope";

type Duplicate = { id: BusinessId; code: string; name: string; state: State };
type Profile = Duplicate & Omit<Fields, "extra"> & { revision: number; source: Source };
type Change = {
  field: Exclude<keyof Fields, "extra"> | "state";
  before: string | boolean | null;
  after: string | boolean | null;
};
type Blocker = { code: string; message: string };
export type Preview = {
  changes: Change[];
  duplicates: Duplicate[];
  blockers: Blocker[];
  token: string;
  expiresAt: string;
};

const identity = `id,code,name,phone,email,
  CASE WHEN deleted_at IS NOT NULL THEN 'deleted' WHEN active=1 THEN 'active' ELSE 'inactive' END state`;

async function loadProfile(
  c: PoolConnection,
  scope: string,
  intent: Exclude<Intent, { action: "create" }>,
) {
  const [[row]] = await c.execute<(RowDataPacket & Profile)[]>(
    `SELECT ${identity},kind,vat_enabled vat,address,notes,representative,revision,code_provenance source
     FROM customers WHERE id=? AND ${scope}`,
    [intent.id],
  );
  if (!row) throw new ApiError(404, "CUSTOMER_NOT_FOUND", "Không tìm thấy khách hàng.");
  if (row.revision !== intent.expectedRevision)
    throw new ApiError(409, "CUSTOMER_REVISION", "Khách đã được cập nhật.");
  return { ...row, vat: Boolean(row.vat) };
}

type Match = Pick<Profile, "name" | "phone" | "email">;
function normalized(row: Partial<Match>) {
  return {
    name: normalizeName((row.name ?? "").normalize("NFC")),
    phone: phoneDigits(row.phone ?? ""),
    email: normalizeEmail(row.email ?? ""),
  };
}

async function duplicates(
  c: PoolConnection,
  scope: string,
  target: Partial<Match>,
  self?: BusinessId,
) {
  const key = normalized(target);
  const [rows] = await c.execute<(RowDataPacket & Duplicate & Match)[]>(
    `SELECT ${identity} FROM customers WHERE ${scope} ${self ? "AND id<>?" : ""} ORDER BY id`,
    self ? [self] : [],
  );
  const matches: Duplicate[] = [];
  for (const row of rows) {
    const candidate = normalized(row);
    if (
      (key.name && key.name === candidate.name) ||
      (key.phone && key.phone === candidate.phone) ||
      (key.email && key.email === candidate.email)
    ) {
      const { id, code, name, state } = row;
      matches.push({ id, code, name, state });
    }
  }
  return matches;
}

async function checkExcelFields(
  c: PoolConnection,
  row: Profile,
  changes: Extract<Intent, { action: "update" }>["changes"],
) {
  const original = await excelOrigin(c, row);
  const code = "CUSTOMER_FIELD_LOCKED";
  const message = "Trường do Excel quản lý. Cần đối soát thay đổi nguồn.";
  const fields = Object.keys(changes)
    .filter(
      (field) =>
        !["phone", "email", "representative", "notes"].includes(field) ||
        original?.[field] !== null,
    )
    .map((field) => ({ field, code, message }));
  if (fields.length) throw new ApiError(409, code, message, { fields });
}

async function hasDraft(c: PoolConnection, id: BusinessId) {
  const [rows] = await c.execute<RowDataPacket[]>(
    `SELECT 1 FROM sales_order_versions v JOIN sales_orders o ON o.current_version_id=v.id
     WHERE v.customer_id=? AND v.status=0 LIMIT 1`,
    [id],
  );
  return rows.length > 0;
}

async function activationBlocker(c: PoolConnection, row: Profile): Promise<Blocker | null> {
  if (
    !row.code?.trim() ||
    !row.name.trim() ||
    (row.source === "erp_native" && !["individual", "company", "bookstore"].includes(row.kind))
  ) {
    return {
      code: "CUSTOMER_INCOMPLETE",
      message: "Cần bổ sung thông tin khách hàng trước khi mở lại.",
    };
  }
  if (row.source === "erp_native") return null;
  const original = await excelOrigin(c, row);
  const [published] = await c.execute<RowDataPacket[]>(
    `SELECT 1 FROM erp_aggregate_control a
     JOIN erp_publication_entities e ON e.publication_id=a.publication_id
     JOIN legacy_mappings m ON m.id=e.mapping_id AND m.business_id=e.business_id
     WHERE a.id=1 AND m.entity_type=0 AND m.customer_id=? AND m.business_id=? LIMIT 1`,
    [row.id, row.id],
  );
  if (
    !published.length ||
    !original ||
    original.code !== row.code ||
    original.name !== row.name ||
    original.address !== row.address ||
    original.vat_enabled !== Number(row.vat)
  ) {
    return { code: "CUSTOMER_SOURCE", message: "Không thể mở lại. Cần đối soát hồ sơ Excel." };
  }
  return null;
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

export async function evaluateCustomer(
  c: PoolConnection,
  actor: AuthPrincipal,
  intent: Intent,
): Promise<Omit<Preview, "token" | "expiresAt">> {
  const { principal } = actor;
  assertPermission(principal, "customers.view");
  assertPermission(principal, "customers." + intent.action);
  const scope = erpCustomerScope("customers", hasPermission(principal, "customers.restore"));
  const row = intent.action === "create" ? null : await loadProfile(c, scope, intent);
  const changes: Change[] = [];
  const blockers: Blocker[] = [];
  const stateBlocked = {
    code: "CUSTOMER_STATE",
    message: "Trạng thái khách hàng không cho phép thao tác này.",
  };
  let matches: Duplicate[] = [];
  if (intent.action === "create" || intent.action === "update") {
    if (row?.state === "deleted") return { changes, duplicates: [], blockers: [stateBlocked] };
    if (row?.source === "excel_import") await checkExcelFields(c, row, intent.changes);
    for (const field of Object.keys(intent.changes)) {
      if (field === "extra") continue;
      const key = field as keyof Omit<Fields, "extra">;
      const after = intent.changes[key] ?? null;
      const before = row?.[key] ?? null;
      if (before !== after) changes.push({ field: key, before, after });
    }
    if (!changes.length)
      blockers.push({ code: "CUSTOMER_UNCHANGED", message: "Nhập thông tin cần thay đổi." });
    matches = await duplicates(c, scope, { ...row, ...intent.changes }, row?.id);
  } else if (row) {
    const [from, to] = transitions[intent.action];
    if (row.state !== from) blockers.push(stateBlocked);
    changes.push({ field: "state", before: row.state, after: to });
    if (
      intent.action === "delete" &&
      (row.source === "excel_import" || (await hasDependencies(c, row.id)))
    )
      blockers.push({
        code: "CUSTOMER_DEPENDENCIES",
        message: "Khách có dữ liệu liên quan. Giữ ở trạng thái ngừng.",
      });
    if (intent.action === "activate") {
      const blocker = await activationBlocker(c, row);
      if (blocker) blockers.push(blocker);
    }
  }
  if (
    row &&
    (intent.action === "deactivate" ||
      intent.action === "delete" ||
      changes.some((change) => change.field === "vat")) &&
    (await hasDraft(c, row.id))
  )
    blockers.push({
      code: "CUSTOMER_DRAFT",
      message: "Khách đang có phiếu nháp. Xử lý phiếu trước khi tiếp tục.",
    });
  return { changes, duplicates: matches, blockers };
}

// Only a fresh server evaluation can verify a token. Never serialize signing material.
const verification = new WeakMap<Preview, { key: Buffer; binding: string }>();
export async function previewCustomer(
  c: PoolConnection,
  actor: AuthPrincipal,
  intent: Intent,
  secret: string,
): Promise<Preview> {
  if (Buffer.byteLength(secret) < 32) throw new Error("Invalid preview secret");
  const result = await evaluateCustomer(c, actor, intent);
  const key = createHmac("sha256", secret).update("erp-customer-preview/v1").digest();
  const binding = createHmac("sha256", key)
    .update(canonical([actor.principal.id, intent, result]))
    .digest("base64url");
  const iat = Math.floor(Date.now() / 1000);
  const exp = iat + 300;
  const token = jwt.sign({ binding, iat, exp }, key, { algorithm: "HS256" });
  const preview = { ...result, token, expiresAt: new Date(exp * 1000).toISOString() };
  verification.set(preview, { key, binding });
  return preview;
}

export function verifyPreview(token: string, current: Preview): void {
  const expected = verification.get(current);
  const stale = new ApiError(409, "CUSTOMER_PREVIEW_CHANGED", "Vui lòng xem lại thay đổi.");
  if (!expected || typeof token !== "string" || token.length > 1024) throw stale;
  let claims;
  try {
    claims = jwt.verify(token, expected.key, { algorithms: ["HS256"] });
  } catch {
    throw stale;
  }
  if (typeof claims === "string" || !claims.exp || claims.binding !== expected.binding) throw stale;
}
