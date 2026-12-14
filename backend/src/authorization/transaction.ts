import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import type { Clock } from "../config";
import type { AuthPrincipal } from "../auth/service";
import { resolvePrincipal, sqlDate, type UserRow } from "../auth/repository";
import { readLoginSecurity } from "../auth/login-security";
import { PASSWORD_POLICY_VERSION } from "../auth/password-policy";
import { ApiError } from "../http/errors";
import { assertPermission } from "./permissions";
import { measureDatabase, observeDatabase } from "../db/pool";

export async function lockRbacGate(
  connection: PoolConnection,
  mode: "shared" | "exclusive",
  required = true,
): Promise<void> {
  await measureDatabase(
    connection,
    "lock",
    async () => {
      const [[row]] = await connection.query<RowDataPacket[]>(
        `SELECT id FROM roles WHERE id='system-admin' ${mode === "shared" ? "LOCK IN SHARE MODE" : "FOR UPDATE"}`,
      );
      if (!row && required) throw new ApiError(503, "ERP_NOT_READY", "Thiếu khóa phân quyền");
    },
    { lockPhase: "acquire" },
  );
}

async function releaseWriteLocks(connection: PoolConnection, names: string[], reusable: boolean) {
  for (const name of names) {
    try {
      await measureDatabase(
        connection,
        "lock",
        async () => {
          const [[row]] = await connection.query<RowDataPacket[]>(
            "SELECT RELEASE_LOCK(CONCAT(?,LEFT(SHA2(DATABASE(),256),32))) released",
            [name],
          );
          if (row.released !== 1 && row.released !== "1")
            throw new Error("Write lock release failed");
        },
        { lockPhase: "release" },
      );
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
    rowLockWaitSeconds?: 2;
    beforeLock?: (connection: PoolConnection) => Promise<void>;
    gate?: "shared" | "exclusive";
    serialize?: boolean;
    requireGate?: boolean;
  } = {},
): Promise<T> {
  const connection = await pool.getConnection();
  let holdStart: number | undefined;
  let holdOutcome: "ok" | "error" = "error";
  let locked = false;
  let profileLocked = false;
  let uncertainLock: string | undefined;
  let reusable = true;
  let rowLockTimeout: number | undefined;
  try {
    await options.beforeLock?.(connection);
    if (options.profileAssets) {
      uncertainLock = "bibi-profile-assets:";
      await measureDatabase(
        connection,
        "lock",
        async () => {
          const [[profileLock]] = await connection.query<RowDataPacket[]>(
            "SELECT GET_LOCK(CONCAT('bibi-profile-assets:',LEFT(SHA2(DATABASE(),256),32)),5) acquired",
          );
          uncertainLock = undefined;
          if (profileLock.acquired !== 1 && profileLock.acquired !== "1")
            throw new ApiError(503, "WRITE_BUSY", "Vui lòng thử lại sau");
          profileLocked = true;
        },
        { lockPhase: "acquire" },
      );
    }
    if (options.gate !== "shared" || options.serialize) {
      uncertainLock = "bibi-rbac:";
      await measureDatabase(
        connection,
        "lock",
        async () => {
          const [[lock]] = await connection.query<RowDataPacket[]>(
            "SELECT GET_LOCK(CONCAT('bibi-rbac:',LEFT(SHA2(DATABASE(),256),32)),?) acquired",
            [options.lockWaitSeconds ?? 10],
          );
          uncertainLock = undefined;
          if (lock.acquired !== 1 && lock.acquired !== "1")
            throw new ApiError(503, "WRITE_BUSY", "Vui lòng thử lại sau");
          locked = true;
        },
        { lockPhase: "acquire" },
      );
    }
    try {
      let started = false;
      try {
        if (options.rowLockWaitSeconds !== undefined) {
          if (options.rowLockWaitSeconds !== 2) throw new Error("Unsupported row lock timeout");
          const [[previous]] = await connection.query<RowDataPacket[]>(
            "SELECT @@SESSION.innodb_lock_wait_timeout seconds",
          );
          const seconds = Number(previous.seconds);
          if (!Number.isSafeInteger(seconds) || seconds < 0)
            throw new Error("Invalid row lock timeout");
          rowLockTimeout = seconds;
          await connection.query("SET SESSION innodb_lock_wait_timeout=?", [
            options.rowLockWaitSeconds,
          ]);
        }
        if (options.isolation !== undefined) {
          if (options.isolation !== "READ COMMITTED")
            throw new Error("Unsupported transaction isolation");
          await connection.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
        }
        holdStart = performance.now();
        await connection.beginTransaction();
        started = true;
        if (options.gate) await lockRbacGate(connection, options.gate, options.requireGate);
        const result = await work(connection);
        options.beforeCommit?.();
        await connection.commit();
        holdOutcome = "ok";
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
    } finally {
      if (holdStart !== undefined)
        observeDatabase(connection, {
          kind: "transaction",
          durationMs: performance.now() - holdStart,
          outcome: holdOutcome,
        });
    }
  } finally {
    if (rowLockTimeout !== undefined) {
      try {
        await connection.query("SET SESSION innodb_lock_wait_timeout=?", [rowLockTimeout]);
      } catch {
        reusable = false;
      }
    }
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
  shared = false,
) {
  const lock = shared ? "LOCK IN SHARE MODE" : "FOR UPDATE";
  const users = new Map<string, UserRow>();
  for (const id of [...new Set([actor.principal.id, ...ids])].sort()) {
    const [rows] = await connection.execute<UserRow[]>(`SELECT * FROM users WHERE id=? ${lock}`, [
      id,
    ]);
    if (rows[0]) users.set(id, rows[0]);
  }
  const current = users.get(actor.principal.id);
  if (
    !current ||
    !current.active ||
    current.deleted_at ||
    current.auth_version !== actor.authVersion ||
    (await readLoginSecurity(connection, current.id, shared)).passwordPolicyVersion <
      PASSWORD_POLICY_VERSION
  )
    throw new ApiError(401, "UNAUTHENTICATED", "Vui lòng đăng nhập lại");
  const [[session]] = await connection.execute<RowDataPacket[]>(
    `SELECT * FROM refresh_token_sessions WHERE id=? AND user_id=? ${lock}`,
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
