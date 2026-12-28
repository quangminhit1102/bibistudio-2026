import { identityBridge, identityVersion } from "../db/identity-bridge";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { AuthConfig } from "../config";
import { ApiError } from "../http/errors";

export interface Factor {
  seed: string;
  hashes: string[];
}
export const digestCode = (value: string) => createHash("sha256").update(value).digest("hex");
export const recoveryPattern = /^[A-F0-9]{4}(?:-[A-F0-9]{4}){3}$/;
const unavailable = () =>
  new ApiError(
    503,
    "MFA_UNAVAILABLE",
    "Không thể truy cập cấu hình xác thực. Vui lòng liên hệ quản trị viên.",
  );
function key(config: AuthConfig) {
  const value = config.mfa?.key;
  if (!value) throw unavailable();
  return Buffer.from(value, "hex");
}
// AAD keeps an enrollment ticket from being used as stored data or by another account.
export function seal(config: AuthConfig, context: string, data: Factor) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(config), iv);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}
export function open(config: AuthConfig, context: string, encoded: string): Factor {
  const bytes = Buffer.from(encoded, "base64url");
  const cipher = createDecipheriv("aes-256-gcm", key(config), bytes.subarray(0, 12));
  cipher.setAAD(Buffer.from(context));
  cipher.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString());
}
// All reads and updates run under the owning user row lock.
export async function readFactor(c: PoolConnection, config: AuthConfig, id: string) {
  // Lock the migration ledger before accepting legacy logins.
  try {
    if (identityBridge && (await identityVersion(c, true)) === 5) {
      if (config.mfa?.key) throw unavailable();
      return;
    }
  } catch {
    throw unavailable();
  }
  const [[row]] = await c.execute<RowDataPacket[]>(
    "SELECT sealed_data FROM user_authenticators WHERE user_id=? FOR UPDATE",
    [id],
  );
  if (!row) return;
  try {
    const factor = open(config, "active:" + id, row.sealed_data);
    if (!factor.seed || config.mfa?.seeds.has(id.toLowerCase())) throw unavailable();
    return factor;
  } catch {
    throw unavailable();
  }
}
export async function consumeCode(
  c: PoolConnection,
  config: AuthConfig,
  id: string,
  factor: Factor,
  code: string,
) {
  const hash = digestCode(code);
  if (!factor.hashes.includes(hash)) return false;
  const hashes = factor.hashes.filter((value) => value !== hash);
  await c.execute("UPDATE user_authenticators SET sealed_data=? WHERE user_id=?", [
    seal(config, "active:" + id, { seed: factor.seed, hashes }),
    id,
  ]);
  return true;
}
