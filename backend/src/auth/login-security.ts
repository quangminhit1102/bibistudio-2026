import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { sqlDate } from "./repository";
import { PASSWORD_POLICY_VERSION } from "./password-policy";

export interface LoginSecurityState {
  failedAttempts: number;
  lockLevel: number;
  lockedUntil: Date | null;
  adminUnlockRequired: boolean;
  passwordPolicyVersion: number;
}

const delays = [60, 300, 900, 3600];

export function isLoginLocked(state: LoginSecurityState, now: Date): boolean {
  return state.adminUnlockRequired || (state.lockedUntil !== null && +state.lockedUntil > +now);
}

export function nextLoginFailure(
  state: LoginSecurityState,
  isMaster: boolean,
  now: Date,
): LoginSecurityState {
  if (isLoginLocked(state, now)) return state;
  const failedAttempts = Math.min(state.failedAttempts + 1, 0xffffffff);
  if (failedAttempts < 5) return { ...state, failedAttempts };
  if (!isMaster) return { ...state, failedAttempts, adminUnlockRequired: true };
  const lockLevel = Math.min(state.lockLevel + 1, delays.length);
  const lockedUntil = new Date(+now + delays[lockLevel - 1] * 1000);
  return { ...state, failedAttempts, lockLevel, lockedUntil };
}

/** Caller holds the user row lock until commit. */
export async function readLoginSecurity(
  connection: PoolConnection,
  userId: string,
  shared = false,
): Promise<LoginSecurityState> {
  let first: RowDataPacket | undefined;
  try {
    const [rows] = await connection.execute<RowDataPacket[]>(
      `SELECT * FROM user_login_security WHERE user_id=? ${shared ? "LOCK IN SHARE MODE" : "FOR UPDATE"}`,
      [userId],
    );
    first = rows[0];
  } catch (error) {
    // Pre-login-security schema has no table yet; treat it as compliant so legacy
    // rollback/identity flows continue without enforcing the new policy.
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: string }).code === "ER_NO_SUCH_TABLE"
    )
      return {
        failedAttempts: 0,
        lockLevel: 0,
        lockedUntil: null,
        adminUnlockRequired: false,
        passwordPolicyVersion: PASSWORD_POLICY_VERSION,
      };
    throw error;
  }
  if (!first) {
    if (!shared)
      await connection.execute("INSERT INTO user_login_security(user_id) VALUES (?)", [userId]);
    return {
      failedAttempts: 0,
      lockLevel: 0,
      lockedUntil: null,
      adminUnlockRequired: false,
      passwordPolicyVersion: 0,
    };
  }
  return {
    failedAttempts: first.failed_attempts,
    lockLevel: first.lock_level,
    lockedUntil: first.locked_until ? sqlDate(first.locked_until) : null,
    adminUnlockRequired: Boolean(first.admin_unlock_required),
    passwordPolicyVersion: first.password_policy_version,
  };
}

export async function writeLoginAttempts(
  connection: PoolConnection,
  userId: string,
  state: LoginSecurityState,
) {
  await connection.execute(
    "UPDATE user_login_security SET failed_attempts=?,lock_level=?,locked_until=?,admin_unlock_required=? WHERE user_id=?",
    [state.failedAttempts, state.lockLevel, state.lockedUntil, state.adminUnlockRequired, userId],
  );
}
