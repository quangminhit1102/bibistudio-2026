import { createHmac } from "node:crypto";
import jwt from "jsonwebtoken";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { AuthPrincipal } from "../../auth/service";
import { assertPermission, hasPermission } from "../../authorization/permissions";
import { normalizeEmail, normalizeName, phoneDigits } from "../../content/customer-import";
import { ApiError } from "../../http/errors";
import type { BusinessId } from "../contracts";
import { canonical } from "../import/identity";
import type { Fields, Intent, State } from "./contracts";
import { excelOrigin } from "./read";
import { blockerMessages, checkLifecycle, identity, loadProfile, type Profile } from "./lifecycle";
import { erpCustomerScope } from "./scope";

type Duplicate = { id: BusinessId; code: string; name: string; state: State };
type Change = {
  field: Exclude<keyof Fields, "extra"> | "state";
  before: string | number | boolean | null;
  after: string | number | boolean | null;
};
type Blocker = { code: string; message: string };
export type Preview = {
  changes: Change[];
  duplicates: Duplicate[];
  blockers: Blocker[];
  token: string;
  expiresAt: string;
};

type Match = Pick<Profile, "name" | "phone" | "email">;
function normalized(row: Partial<Match>) {
  return {
    name: normalizeName((row.name ?? "").normalize("NFC")),
    phone: phoneDigits(row.phone ?? ""),
    email: normalizeEmail(row.email ?? ""),
  };
}

// Build once after inserts, under the ERP write lock. Never reuse across requests.
export async function batchCustomerMatches(c: PoolConnection) {
  const [rows] = await c.query<(RowDataPacket & Duplicate & Match)[]>(
    `SELECT ${identity} FROM customers WHERE ${erpCustomerScope("customers", false)} AND active=1`,
  );
  const buckets = new Map<string, Map<BusinessId, Duplicate>>();
  const keys = (r: Partial<Match>) =>
    Object.entries(normalized(r))
      .filter(([, v]) => v)
      .map(([k, v]) => k + ":" + v);
  function add(r: Duplicate & Match) {
    for (const k of keys(r)) {
      let b = buckets.get(k);
      if (!b) {
        b = new Map();
        buckets.set(k, b);
      }
      b.set(r.id, r);
    }
  }
  for (const r of rows) add(r);
  return (row: Profile, target: Match) => {
    for (const k of keys(target)) {
      const b = buckets.get(k);
      if (b) for (const [id, r] of b) if (id !== row.id) return [r];
    }
    // A failed write aborts the entire batch and discards this index.
    if (row.state === "active") {
      for (const k of keys(row)) buckets.get(k)?.delete(row.id);
      add({ ...row, ...target });
    }
    return [];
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
    `SELECT ${identity} FROM customers WHERE ${scope} AND active=1 ${self ? "AND id<>?" : ""} ORDER BY id`,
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
        !["companyName", "billingAddress", "invoiceEmails"].includes(field) &&
        (!["phone", "email", "representative", "notes"].includes(field) ||
          original?.[field] !== null),
    )
    .map((field) => ({ field, code, message }));
  if (fields.length) throw new ApiError(409, code, message, { fields });
}

export async function evaluateCustomer(
  c: PoolConnection,
  actor: AuthPrincipal,
  intent: Intent,
  batch?: Awaited<ReturnType<typeof batchCustomerMatches>>,
): Promise<Omit<Preview, "token" | "expiresAt">> {
  const { principal } = actor;
  assertPermission(principal, "customers.view");
  assertPermission(principal, "customers." + intent.action);
  const includeDeleted = hasPermission(principal, "customers.restore");
  const scope = erpCustomerScope("customers", false);
  const row = intent.action === "create" ? null : await loadProfile(c, includeDeleted, intent);
  const changes: Change[] = [];
  const lifecycle = row ? await checkLifecycle(c, row.id, intent, row) : null;
  const blockers: Blocker[] =
    lifecycle?.blockers.map((code) => ({ code, message: blockerMessages[code] })) ?? [];
  let matches: Duplicate[] = [];
  if (intent.action === "create" || intent.action === "update") {
    if (row?.state === "deleted") return { changes, duplicates: [], blockers };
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
    matches =
      batch && row
        ? batch(row, { ...row, ...intent.changes })
        : await duplicates(c, scope, { ...row, ...intent.changes }, row?.id);
  } else if (row && lifecycle) {
    changes.push({ field: "state", before: row.state, after: lifecycle.state });
  }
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
