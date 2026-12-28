import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { hasMfa, currentPolicy } from "./admin-mfa";
import type { AuthConfig, Clock } from "../config";
import { withTransaction } from "../db/transaction";
import { lockRbacGate } from "../authorization/transaction";
import { writeAudit } from "../audit/repository";
import { ApiError } from "../http/errors";
import { assertPasswordPolicy, PASSWORD_POLICY_VERSION } from "./password-policy";
import { verifyPassword, hashPassword } from "./password";
import { hashRefresh, newRefreshToken } from "./tokens";
import { resolvePrincipal, sqlDate, type UserRow } from "./repository";
import { isLoginLocked, readLoginSecurity } from "./login-security";

export const challengeLifetime = 10 * 60 * 1000;
const invalidChallenge = () =>
  new ApiError(401, "CHALLENGE_EXPIRED", "Vui lòng đăng nhập lại để đổi mật khẩu");

export async function setPolicyVersion(
  connection: PoolConnection,
  id: string,
  version = PASSWORD_POLICY_VERSION,
) {
  await connection.execute(
    "INSERT INTO user_login_security(user_id,password_policy_version) VALUES (?,?) ON DUPLICATE KEY UPDATE password_policy_version=?",
    [id, version, version],
  );
}

export async function issueChallenge(connection: PoolConnection, user: UserRow, now: Date) {
  const token = newRefreshToken();
  await connection.execute("DELETE FROM password_change_challenges WHERE user_id=?", [user.id]);
  await connection.execute(
    "INSERT INTO password_change_challenges(token_hash,user_id,auth_version,expires_at) VALUES (?,?,?,?)",
    [hashRefresh(token), user.id, user.auth_version, new Date(+now + challengeLifetime)],
  );
  await writeAudit(connection, {
    actorId: user.id,
    action: "auth.password_change_required",
    targetType: "account",
    targetId: user.id,
  });
  return { status: "password_change_required" as const, challengeToken: token };
}

export async function completePasswordChange(
  connection: PoolConnection,
  user: UserRow,
  hash: string,
  now: Date,
) {
  await connection.execute(
    "UPDATE users SET password_hash=?,auth_version=auth_version+1,revision=revision+1,updated_at=? WHERE id=?",
    [hash, now, user.id],
  );
  await setPolicyVersion(connection, user.id);
  await connection.execute("DELETE FROM password_change_challenges WHERE user_id=?", [user.id]);
  const [revoked] = await connection.execute<ResultSetHeader>(
    "UPDATE refresh_token_sessions SET revoked_at=?,revoke_reason='password_changed' WHERE user_id=? AND revoked_at IS NULL",
    [now, user.id],
  );
  await writeAudit(connection, {
    actorId: user.id,
    action: "profile.password_change",
    targetType: "account",
    targetId: user.id,
    metadata: { sessionCount: revoked.affectedRows },
  });
  return { changed: true } as const;
}

export function passwordChanges(pool: Pool, clock: Clock, config: AuthConfig) {
  async function checked(connection: PoolConnection, token: string) {
    if (!/^[a-zA-Z0-9_-]{43}$/.test(token)) throw invalidChallenge();
    const hash = hashRefresh(token);
    const [[owner]] = await connection.execute<RowDataPacket[]>(
      "SELECT user_id FROM password_change_challenges WHERE token_hash=?",
      [hash],
    );
    if (!owner) throw invalidChallenge();
    const [[user]] = await connection.execute<UserRow[]>(
      "SELECT * FROM users WHERE id=? FOR UPDATE",
      [owner.user_id],
    );
    if (!user?.active || user.deleted_at) throw invalidChallenge();
    const state = await readLoginSecurity(connection, user.id);
    const [[challenge]] = await connection.execute<RowDataPacket[]>(
      "SELECT * FROM password_change_challenges WHERE token_hash=? AND user_id=? FOR UPDATE",
      [hash, user.id],
    );
    if (
      !challenge ||
      challenge.consumed_at ||
      user.auth_version !== challenge.auth_version ||
      +sqlDate(challenge.expires_at) <= +clock.now() ||
      isLoginLocked(state, clock.now()) ||
      state.passwordPolicyVersion >= PASSWORD_POLICY_VERSION
    )
      throw invalidChallenge();
    const policy = await currentPolicy(
      connection,
      config,
      await resolvePrincipal(connection, user),
    );
    if (
      !(await hasMfa(
        connection,
        config,
        user.id,
        policy,
        { kind: "challenge", value: hash },
        clock.now(),
      ))
    )
      throw invalidChallenge();
    return user;
  }
  return {
    async checkChallenge(token: string) {
      await withTransaction(pool, (connection) => checked(connection, token));
    },
    async discardChallenge(token: string) {
      if (/^[a-zA-Z0-9_-]{43}$/.test(token))
        await pool.execute("DELETE FROM password_change_challenges WHERE token_hash=?", [
          hashRefresh(token),
        ]);
    },
    async changeRequiredPassword(token: string, password: string) {
      const before = await withTransaction(pool, (connection) => checked(connection, token));
      assertPasswordPolicy(password, before.username, "newPassword");
      if (await verifyPassword(password, before.password_hash))
        throw new ApiError(400, "PASSWORD_UNCHANGED", "Mật khẩu mới phải khác mật khẩu hiện tại");
      const hash = await hashPassword(password);
      return withTransaction(pool, async (connection) => {
        await lockRbacGate(connection, "exclusive", false);
        const user = await checked(connection, token);
        if (user.password_hash !== before.password_hash) throw invalidChallenge();
        assertPasswordPolicy(password, user.username, "newPassword");
        return completePasswordChange(connection, user, hash, clock.now());
      });
    },
  };
}
