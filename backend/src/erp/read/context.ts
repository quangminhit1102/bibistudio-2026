import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  createHash,
  createHmac,
  timingSafeEqual,
} from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { AuthPrincipal } from "../../auth/service";
import { resolvePrincipal, sqlDate, type UserRow } from "../../auth/repository";
import { PASSWORD_POLICY_VERSION } from "../../auth/password-policy";
import { assertPermission } from "../../authorization/permissions";
import { assertErpReady } from "../../content/capability";
import { ApiError } from "../../http/errors";
import type { EngineContext } from "../contracts";
import type { PrincipalDto } from "../../http/contracts";

export const badRead = () =>
  new ApiError(400, "ERP_READ_INPUT", "Bộ lọc hoặc con trỏ không hợp lệ");
export const staleRead = () =>
  new ApiError(409, "ERP_READ_CHANGED", "Dữ liệu đã thay đổi; vui lòng tải lại");
type ReadScope = {
  pool: EngineContext["pool"];
  principal: PrincipalDto;
  key: Buffer;
  revision: string;
  publication: string | null;
  generation: string;
};
const scopes = new WeakMap<PoolConnection, ReadScope>();
export async function withErpRead<T>(
  ctx: EngineContext,
  actor: AuthPrincipal,
  cursorSecret: string,
  work: (c: PoolConnection) => Promise<T>,
): Promise<T> {
  if (typeof cursorSecret !== "string" || Buffer.byteLength(cursorSecret) < 32) throw badRead();
  actor = structuredClone(actor);
  const c = await ctx.pool.getConnection();
  let started = false,
    reusable = true;
  try {
    await assertErpReady(c, ctx.contentCapability);
    await c.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await c.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
    started = true;
    const [[user]] = await c.execute<UserRow[]>(
      "SELECT id,username,display_name,email,active,deleted_at,is_master,revision,auth_version FROM users WHERE id=?",
      [actor.principal.id],
    );
    const [[session]] = await c.execute<RowDataPacket[]>(
      "SELECT auth_version,revoked_at,idle_expires_at,absolute_expires_at FROM refresh_token_sessions WHERE id=? AND user_id=?",
      [actor.sid, actor.principal.id],
    );
    const [[policy]] = await c.execute<RowDataPacket[]>(
      "SELECT password_policy_version FROM user_login_security WHERE user_id=?",
      [actor.principal.id],
    );
    if (
      !user ||
      !user.active ||
      user.deleted_at ||
      user.auth_version !== actor.authVersion ||
      !session ||
      session.revoked_at ||
      session.auth_version !== user.auth_version ||
      +sqlDate(session.idle_expires_at) <= +ctx.clock.now() ||
      +sqlDate(session.absolute_expires_at) <= +ctx.clock.now() ||
      !policy ||
      policy.password_policy_version < PASSWORD_POLICY_VERSION
    )
      throw new ApiError(401, "UNAUTHENTICATED", "Vui lòng đăng nhập lại");
    const principal = await resolvePrincipal(c, user),
      [[state]] = await c.query<RowDataPacket[]>(
        "SELECT CAST(data_revision AS CHAR) revision,CAST(publication_id AS CHAR) publication,CAST(active_generation_id AS CHAR) generation FROM erp_aggregate_control WHERE id=1",
      );
    if (!state) throw staleRead();
    scopes.set(c, {
      pool: ctx.pool,
      principal,
      key: createHmac("sha256", cursorSecret).update("erp-read-cursor/v1").digest(),
      revision: state.revision,
      publication: state.publication,
      generation: state.generation,
    });
    const result = await work(c);
    await c.commit();
    return result;
  } catch (error) {
    if (started)
      try {
        await c.rollback();
      } catch {
        reusable = false;
      }
    else reusable = false;
    throw error;
  } finally {
    scopes.delete(c);
    if (reusable) c.release();
    else c.destroy();
  }
}
export function readScope(c: PoolConnection, permission: string) {
  const scope = scopes.get(c);
  if (!scope)
    throw new ApiError(403, "ERP_READ_AUTHORIZATION_REQUIRED", "Yêu cầu phiên đọc đã xác thực");
  assertPermission(scope.principal, permission);
  return scope;
}
export const filterDigest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function signCursor(c: PoolConnection, value: Record<string, unknown>) {
  const s = scopes.get(c);
  if (!s) throw badRead();
  const body = Buffer.from(JSON.stringify({ ...value, owner: s.principal.id })).toString(
    "base64url",
  );
  return body + "." + createHmac("sha256", s.key).update(body).digest("base64url");
}
export function parseCursor(c: PoolConnection, cursor: string): Record<string, unknown> {
  const s = scopes.get(c);
  if (
    !s ||
    typeof cursor !== "string" ||
    cursor.length > 4096 ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(cursor)
  )
    throw badRead();
  const [body, mac] = cursor.split("."),
    expected = createHmac("sha256", s.key).update(body).digest(),
    actual = Buffer.from(mac, "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw badRead();
  try {
    const value = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!value || Array.isArray(value) || value.owner !== s.principal.id) throw badRead();
    return value;
  } catch {
    throw badRead();
  }
}
// Customer tabs page on private database keys. Bind the owner without serializing it.
function customerCursorKey(c: PoolConnection) {
  const scope = readScope(c, "customers.view");
  return createHmac("sha256", scope.key)
    .update("customer-tab/v1:")
    .update(scope.principal.id)
    .digest();
}
export function sealCustomerCursor(c: PoolConnection, value: Record<string, unknown>) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", customerCursorKey(c), nonce);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString("base64url");
}
export function openCustomerCursor(c: PoolConnection, cursor: string): Record<string, unknown> {
  const key = customerCursorKey(c);
  if (cursor.length > 4096) throw badRead();
  const bytes = Buffer.from(cursor, "base64url");
  if (bytes.length <= 28 || bytes.toString("base64url") !== cursor) throw badRead();
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    const body = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
    return JSON.parse(body.toString("utf8"));
  } catch {
    throw badRead();
  }
}

export function dateValue(value: string) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\d(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/.test(
      value,
    )
  )
    throw badRead();
  const d = new Date(value.length === 10 ? value + "T00:00:00Z" : value);
  const day = new Date(value.slice(0, 10) + "T00:00:00Z");
  if (
    !Number.isFinite(+d) ||
    !Number.isFinite(+day) ||
    day.toISOString().slice(0, 10) !== value.slice(0, 10) ||
    d.getUTCFullYear() < 1000 ||
    d.getUTCFullYear() > 9999
  )
    throw badRead();
  return d.toISOString().replace("T", " ").replace("Z", "");
}
export function onlyKeys(value: object, keys: string[]) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !keys.includes(k))
  )
    throw badRead();
}
export const validId = (id: unknown) =>
  typeof id === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
