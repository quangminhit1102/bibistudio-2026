import { randomBytes } from "node:crypto";
import { Secret } from "otpauth";
import type { Pool } from "mysql2/promise";
import { z } from "zod";
import type { AuthPrincipal } from "./service";
import type { AuthConfig, Clock } from "../config";
import { ApiError } from "../http/errors";
import { lockAuthorizedUsers, lockRbacGate } from "../authorization/transaction";
import { writeAudit } from "../audit/repository";
import { withTransaction } from "../db/transaction";
import { currentPolicy, checkSecondFactor, policyFor } from "./admin-mfa";
import { digestCode, seal, open, recoveryPattern } from "./mfa-store";
import { consumeRateLimit } from "./throttle";
import { verifyPassword } from "./password";
import { readLoginSecurity, isLoginLocked } from "./login-security";

const password = z.string().min(1).max(72);
const digits = z.string().regex(/^\d{6}$/);
export const factorCode = z.union([digits, z.string().regex(recoveryPattern)]);
export const mfaCommand = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), password }).strict(),
  z
    .object({ action: z.literal("confirm"), ticket: z.string().min(1).max(2048), otp: digits })
    .strict(),
  z.object({ action: z.literal("disable"), password, otp: factorCode }).strict(),
]);
type Command = z.infer<typeof mfaCommand>;
const expired = () =>
  new ApiError(409, "MFA_EXPIRED", "Thiết lập đã hết hạn. Vui lòng bắt đầu lại.");
const denied = () => new ApiError(403, "MFA_DENIED", "Không thể thay đổi xác thực hai bước.");
function prepare(config: AuthConfig, context: string, now: Date) {
  const seed = new Secret({ size: 20 }).base32;
  const codes = Array.from({ length: 8 }, () =>
    randomBytes(8).toString("hex").toUpperCase().match(/.{4}/g)!.join("-"),
  );
  const until = +now + 600000;
  const ticket =
    until + "." + seal(config, context + until, { seed, hashes: codes.map(digestCode) });
  return { seed, codes, ticket };
}
function unpack(config: AuthConfig, context: string, now: Date, ticket: string) {
  const parts = ticket.split(".");
  if (parts.length !== 2 || !/^\d{13}$/.test(parts[0]) || Number(parts[0]) <= +now) throw expired();
  try {
    return open(config, context + parts[0], parts[1]);
  } catch {
    throw expired();
  }
}

export async function selfMfa(
  pool: Pool,
  clock: Clock,
  config: AuthConfig,
  actor: AuthPrincipal,
  command?: Command,
) {
  const id = actor.principal.id;
  if (command) {
    const result = await consumeRateLimit(
      pool,
      "mfa:self:" + id,
      { limit: 8, windowMs: 300000 },
      clock.now(),
    );
    if (!result.allowed) throw new ApiError(429, "RATE_LIMITED", "Vui lòng thử lại sau 5 phút.");
  }
  return withTransaction(pool, async (c) => {
    await lockRbacGate(c, "shared", false);
    const { users, principal } = await lockAuthorizedUsers(c, actor, undefined, clock);
    const policy = await currentPolicy(c, config, principal);
    const managed = !!policy.seed && !policy.factor;
    if (!command)
      return {
        enabled: !!policy.seed,
        managed,
        available: !!config.mfa?.key,
        required: policy.enforced,
        remaining: policy.factor?.hashes.length,
      };
    const now = clock.now();
    if (managed || !config.mfa?.key || isLoginLocked(await readLoginSecurity(c, id), now))
      throw denied();
    if (
      "password" in command &&
      !(await verifyPassword(command.password, users.get(id)!.password_hash))
    )
      throw new ApiError(403, "PASSWORD_INVALID", "Mật khẩu hiện tại không đúng.");
    const context = JSON.stringify(["setup", id, actor.sid, actor.authVersion]);
    if (command.action === "disable") {
      if (!policy.factor || policy.enforced) throw denied();
      const invalid = await checkSecondFactor(c, config, id, policy, command.otp, now);
      if (invalid) throw new ApiError(403, invalid.code, invalid.message);
      await c.execute("DELETE FROM user_authenticators WHERE user_id=?", [id]);
    } else {
      if (policy.seed) throw denied();
      if (command.action === "start") return prepare(config, context, now);
      const factor = unpack(config, context, now, command.ticket);
      const invalid = await checkSecondFactor(
        c,
        config,
        id,
        policyFor(config, principal, factor),
        command.otp,
        now,
      );
      if (invalid) throw new ApiError(403, invalid.code, invalid.message);
      await c.execute(
        "INSERT INTO user_authenticators(user_id,sealed_data,enabled_at) VALUES(?,?,?)",
        [id, seal(config, "active:" + id, factor), now],
      );
    }
    // Invalidate every outstanding session, challenge and setup ticket atomically.
    await c.execute("UPDATE users SET auth_version=auth_version+1 WHERE id=?", [id]);
    await c.execute(
      "UPDATE refresh_token_sessions SET revoked_at=?,revoke_reason='mfa_changed' WHERE user_id=? AND revoked_at IS NULL",
      [now, id],
    );
    await writeAudit(c, {
      actorId: id,
      targetId: id,
      targetType: "account",
      action: command.action === "disable" ? "auth.mfa_disabled" : "auth.mfa_enabled",
    });
    return { changed: true };
  });
}
