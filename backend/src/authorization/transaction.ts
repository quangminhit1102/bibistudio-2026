import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import type { Clock } from "../config";
import type { AuthPrincipal } from "../auth/service";
import { resolvePrincipal, sqlDate, type UserRow } from "../auth/repository";
import { readLoginSecurity } from "../auth/login-security";
import { PASSWORD_POLICY_VERSION } from "../auth/password-policy";
import { ApiError } from "../http/errors";
import { assertPermission } from "./permissions";
import { measureDatabase } from "../db/pool";

async function releaseWriteLocks(connection: PoolConnection, names: string[], reusable: boolean) {
  for (const name of names) {
    try {
      const [[row]] = await measureDatabase(connection, "lock", () =>
        connection.query<RowDataPacket[]>(
          "SELECT RELEASE_LOCK(CONCAT(?,LEFT(SHA2(DATABASE(),256),32))) released",
          [name],
        ),
      );
      if (row.released !== 1 && row.released !== "1") reusable = false;
    } catch {
      reusable = false;
    }
  }
  if (reusable) connection.release();
  else connection.destroy();
}

/** Serialize RBAC writes before determining the affected users. Login/reads remain concurrent. */
export async function withRbacWrite<T>(
  pool: Pool,
  work: (connection: PoolConnection) => Promise<T>,
  options: {
    profileAssets?: boolean;
    beforeCommit?: () => void;
    afterCommit?: () => void;
    isolation?: "READ COMMITTED";
    lockWaitSeconds?: 2 | 10;
  } = {},
): Promise<T> {
  const connection = await pool.getConnection();
  let locked = false;
  let profileLocked = false;
  let uncertainLock: string | undefined;
  let reusable = true;
  try {
    if (options.profileAssets) {
      uncertainLock = "bibi-profile-assets:";
      const [[profileLock]] = await measureDatabase(connection, "lock", () =>
        connection.query<RowDataPacket[]>(
          "SELECT GET_LOCK(CONCAT('bibi-profile-assets:',LEFT(SHA2(DATABASE(),256),32)),5) acquired",
        ),
      );
      uncertainLock = undefined;
      if (profileLock.acquired !== 1 && profileLock.acquired !== "1")
        throw new ApiError(503, "WRITE_BUSY", "Vui lòng thử lại sau");
      profileLocked = true;
    }
    uncertainLock = "bibi-rbac:";
    const [[lock]] = await measureDatabase(connection, "lock", () =>
      connection.query<RowDataPacket[]>(
        "SELECT GET_LOCK(CONCAT('bibi-rbac:',LEFT(SHA2(DATABASE(),256),32)),?) acquired",
        [options.lockWaitSeconds ?? 10],
      ),
    );
    uncertainLock = undefined;
    if (lock.acquired !== 1 && lock.acquired !== "1")
      throw new ApiError(503, "WRITE_BUSY", "Vui lòng thử lại sau");
    locked = true;
    return await measureDatabase(connection, "transaction", async () => {
      let started = false;
      try {
        if (options.isolation !== undefined) {
          if (options.isolation !== "READ COMMITTED")
            throw new Error("Unsupported transaction isolation");
          await connection.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
        }
        await connection.beginTransaction();
        started = true;
        const result = await work(connection);
        options.beforeCommit?.();
        await connection.commit();
        options.afterCommit?.();
        return result;
      } catch (error) {
        if (!started && options.isolation) reusable = false;
        try {
          await connection.rollback();
        } catch {
          reusable = false;
        }
        throw error;
      }
    });
  } finally {
    await releaseWriteLocks(
      connection,
      [
        ...(locked ? ["bibi-rbac:"] : []),
        ...(profileLocked ? ["bibi-profile-assets:"] : []),
        ...(uncertainLock ? [uncertainLock] : []),
      ],
      reusable,
    );
  }
}

export async function lockAuthorizedUsers(
  connection: PoolConnection,
  actor: AuthPrincipal,
  code: string | undefined,
  clock: Clock,
  ids: string[] = [],
) {
  const users = new Map<string, UserRow>();
  for (const id of [...new Set([actor.principal.id, ...ids])].sort()) {
    const [rows] = await connection.execute<UserRow[]>(
      "SELECT * FROM users WHERE id=? FOR UPDATE",
      [id],
    );
    if (rows[0]) users.set(id, rows[0]);
  }
  const current = users.get(actor.principal.id);
  if (
    !current ||
    !current.active ||
    current.deleted_at ||
    current.auth_version !== actor.authVersion ||
    (await readLoginSecurity(connection, current.id)).passwordPolicyVersion <
      PASSWORD_POLICY_VERSION
  )
    throw new ApiError(401, "UNAUTHENTICATED", "Vui lòng đăng nhập lại");
  const [[session]] = await connection.execute<RowDataPacket[]>(
    "SELECT * FROM refresh_token_sessions WHERE id=? AND user_id=? FOR UPDATE",
    [actor.sid, current.id],
  );
  if (
    !session ||
    session.revoked_at ||
    session.auth_version !== current.auth_version ||
    +sqlDate(session.idle_expires_at) <= +clock.now() ||
    +sqlDate(session.absolute_expires_at) <= +clock.now()
  )
    throw new ApiError(401, "UNAUTHENTICATED", "Vui lòng đăng nhập lại");
  const principal = await resolvePrincipal(connection, current);
  if (code) assertPermission(principal, code);
  return { users, principal };
}
