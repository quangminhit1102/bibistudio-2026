import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { sqlDate } from "./repository";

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
): Promise<LoginSecurityState> {
  const [[row]] = await connection.execute<RowDataPacket[]>(
    "SELECT * FROM user_login_security WHERE user_id=? FOR UPDATE",
    [userId],
  );
  if (!row) {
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
    failedAttempts: row.failed_attempts,
    lockLevel: row.lock_level,
    lockedUntil: row.locked_until ? sqlDate(row.locked_until) : null,
    adminUnlockRequired: Boolean(row.admin_unlock_required),
    passwordPolicyVersion: row.password_policy_version,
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
