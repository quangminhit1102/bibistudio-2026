import { readFactor, consumeCode, recoveryPattern, type Factor } from "./mfa-store";
import { createHmac } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { TOTP } from "otpauth";
import type { AuthConfig } from "../config";
import type { PrincipalDto } from "../http/contracts";
import { writeAudit } from "../audit/repository";
import { ApiError } from "../http/errors";

export function readMfaConfig(env: NodeJS.ProcessEnv) {
  const invalid = () => new Error("Invalid MFA configuration");
  const flag = env.AUTH_REQUIRE_PRIVILEGED_MFA ?? "false";
  if (flag !== "true" && flag !== "false") throw invalid();
  const seeds = new Map<string, string>();
  const seen = new Set<string>();
  if (env.AUTH_TOTP_SEEDS !== undefined) {
    for (const entry of env.AUTH_TOTP_SEEDS.split(",")) {
      const match = /^([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}):([A-Z2-7]{32})$/.exec(entry);
      if (!match || seeds.has(match[1]) || seen.has(match[2])) throw invalid();
      seeds.set(match[1], match[2]);
      seen.add(match[2]);
    }
  }
  const key = env.AUTH_MFA_ENCRYPTION_KEY;
  if (key !== undefined && (!/^[a-f0-9]{64}$/.test(key) || key === env.AUTH_JWT_SECRET))
    throw invalid();
  return { key, seeds, requirePrivileged: flag === "true" };
}

export function policyFor(config: AuthConfig, principal: PrincipalDto, factor?: Factor) {
  const seed = factor?.seed ?? config.mfa?.seeds.get(principal.id.toLowerCase());
  const privileged =
    principal.fullAccess ||
    principal.permissions.some((code) => /^(account|role)\./.test(code) && !code.endsWith(".view"));
  const required = !!seed || (privileged && !!config.mfa?.requirePrivileged);
  return {
    factor,
    enforced: privileged && !!config.mfa?.requirePrivileged,
    seed,
    required,
    short: privileged || !!seed,
  };
}
export async function currentPolicy(c: PoolConnection, config: AuthConfig, profile: PrincipalDto) {
  return policyFor(config, profile, await readFactor(c, config, profile.id));
}
type Policy = ReturnType<typeof policyFor>;

export function validOtp(seed: string, otp: string, now: Date) {
  return (
    /^[0-9]{6}$/.test(otp) &&
    new TOTP({ secret: seed, digits: 6, algorithm: "SHA1", period: 30 }).validate({
      token: otp,
      timestamp: +now,
      window: 1,
    }) !== null
  );
}

// Domain-separated, opaque cache keys. Neither the TOTP key nor a low-entropy OTP
// is stored in the database. A rotated key cannot find an earlier grant.
function cacheKey(config: AuthConfig, seed: string, id: string, kind: string, value: string) {
  return createHmac("sha256", config.jwtSecret)
    .update(JSON.stringify(["mfa-v1", id, seed, kind, value]))
    .digest("hex");
}

// Caller holds the account lock. The unique bucket and the grant commit together
// across workers. Expired buckets are pruned by the existing rate-limit cleanup.
export async function checkSecondFactor(
  connection: PoolConnection,
  config: AuthConfig,
  id: string,
  policy: Policy,
  otp: string | undefined,
  now: Date,
) {
  if (!policy.required) return;
  const audit = (action: string) =>
    writeAudit(connection, { action, actorId: id, targetType: "account", targetId: id });
  if (!policy.seed) {
    await audit("auth.mfa_enrollment_required");
    return new ApiError(
      403,
      "MFA_ENROLLMENT_REQUIRED",
      "Vui lòng liên hệ quản trị viên để thiết lập Authenticator.",
    );
  }
  if (otp === undefined)
    return new ApiError(401, "MFA_REQUIRED", "Nhập mã từ ứng dụng Authenticator.");
  if (
    policy.factor &&
    recoveryPattern.test(otp) &&
    (await consumeCode(connection, config, id, policy.factor, otp))
  ) {
    await audit("auth.mfa_recovery");
    return;
  }
  if (validOtp(policy.seed, otp, now)) {
    const key = cacheKey(config, policy.seed, id, "otp", otp);
    await connection.execute(
      "DELETE FROM rate_limit_counters WHERE bucket_hash=? AND expires_at<=?",
      [key, now],
    );
    try {
      await connection.execute(
        "INSERT INTO rate_limit_counters(bucket_hash,hits,expires_at) VALUES (?,1,?)",
        [key, new Date(+now + 90000)],
      );
      await audit("auth.mfa_success");
      return;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ER_DUP_ENTRY"))
        throw error;
    }
  }
  await audit("auth.mfa_failure");
  return new ApiError(401, "MFA_INVALID", "Mã xác thực không hợp lệ hoặc đã được sử dụng.");
}

type Binding = { kind: "session" | "challenge"; value: string };
export async function bindMfa(
  connection: PoolConnection,
  config: AuthConfig,
  id: string,
  policy: Policy,
  binding: Binding,
  expires: Date,
) {
  if (!policy.seed) return;
  await connection.execute(
    "INSERT INTO rate_limit_counters(bucket_hash,hits,expires_at) VALUES (?,1,?)",
    [cacheKey(config, policy.seed, id, binding.kind, binding.value), expires],
  );
}

export async function hasMfa(
  connection: PoolConnection,
  config: AuthConfig,
  id: string,
  policy: Policy,
  binding: Binding,
  now: Date,
) {
  if (!policy.required) return true;
  if (!policy.seed) return false;
  const [[row]] = await connection.execute<RowDataPacket[]>(
    "SELECT 1 FROM rate_limit_counters WHERE bucket_hash=? AND expires_at>?",
    [cacheKey(config, policy.seed, id, binding.kind, binding.value), now],
  );
  return !!row;
}
