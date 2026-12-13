import { setTimeout as delay } from "node:timers/promises";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { AuthPrincipal } from "../auth/service";
import { lockAuthorizedUsers, withRbacWrite } from "../authorization/transaction";
import { permissionDefinitions } from "../authorization/registry";
import { observeDatabase } from "../db/pool";
import { ApiError } from "../http/errors";
import type { BusinessId, EngineContext } from "./contracts";

declare const authorizedTransaction: unique symbol;
declare const authorizedJob: unique symbol;
export type AuthorizedErpTransaction = PoolConnection & { readonly [authorizedTransaction]: true };
export type AuthorizedErpJob = { readonly jobId: BusinessId; readonly [authorizedJob]: true };
type Scope = {
  actor: AuthPrincipal;
  context: EngineContext;
  permission: string;
};
const scopes = new WeakMap<PoolConnection, Scope>();
const jobs = new WeakMap<AuthorizedErpJob, Scope>();
const resources = new Set([
  "sales",
  "stock",
  "pricing",
  "sales_items",
  "customers",
  "reports",
  "imports",
  "catalogue_erp",
]);

function scope(c: PoolConnection): Scope {
  const value = scopes.get(c);
  if (!value)
    throw new ApiError(
      403,
      "ERP_AUTHORIZATION_REQUIRED",
      "Yêu cầu giao dịch kinh doanh đã xác thực",
    );
  return value;
}

export async function requireErpTransaction(c: PoolConnection, actorId?: string) {
  const value = scope(c);
  if (actorId !== undefined && actorId !== value.actor.principal.id)
    throw new ApiError(403, "FORBIDDEN", "Danh tính thao tác không hợp lệ");
  await lockAuthorizedUsers(c, value.actor, value.permission, value.context.clock);
  return { actorId: value.actor.principal.id as BusinessId, now: value.context.clock.now() };
}

/** Database work only; parsing, rendering and file I/O belong outside this callback. */
export async function withErpWrite<T>(
  ctx: EngineContext,
  actor: AuthPrincipal,
  permission: string,
  work: (c: AuthorizedErpTransaction) => Promise<T>,
): Promise<T> {
  if (
    !resources.has(permission.split(".")[0]) ||
    !permissionDefinitions.some((p) => p.code === permission)
  )
    throw new ApiError(403, "FORBIDDEN", "Quyền kinh doanh không hợp lệ");
  const currentActor = structuredClone(actor);
  for (let attempt = 0; ; attempt++) {
    try {
      return await withRbacWrite(
        ctx.pool,
        async (c) => {
          await lockAuthorizedUsers(c, currentActor, permission, ctx.clock);
          scopes.set(c, { actor: currentActor, context: ctx, permission });
          try {
            const result = await work(c as AuthorizedErpTransaction);
            await requireErpTransaction(c);
            return result;
          } finally {
            scopes.delete(c);
          }
        },
        { isolation: "READ COMMITTED", lockWaitSeconds: 2 },
      );
    } catch (error) {
      const failure = error as { status?: number; errno?: number; code?: string };
      if (
        attempt >= 2 ||
        failure.status === 409 ||
        !(
          failure.errno === 1213 ||
          failure.errno === 1205 ||
          ["ER_LOCK_DEADLOCK", "ER_LOCK_WAIT_TIMEOUT"].includes(failure.code ?? "")
        )
      )
        throw error;
      const start = performance.now();
      await delay(10 + Math.floor(Math.random() * 30));
      observeDatabase(ctx.pool, {
        kind: "retry",
        durationMs: performance.now() - start,
        outcome: "ok",
        attempt: attempt + 1,
      });
    }
  }
}

export async function authorizeErpJob(
  c: PoolConnection,
  jobId: BusinessId,
): Promise<AuthorizedErpJob> {
  const { actorId } = await requireErpTransaction(c);
  const [rows] = await c.execute<RowDataPacket[]>(
    "SELECT owner_id FROM erp_jobs WHERE public_id=? FOR UPDATE",
    [jobId],
  );
  if (!rows.length) throw new ApiError(404, "JOB_NOT_FOUND", "Không tìm thấy công việc");
  if (rows[0].owner_id !== actorId)
    throw new ApiError(403, "FORBIDDEN", "Bạn không sở hữu công việc này");
  const capability = Object.freeze({ jobId }) as AuthorizedErpJob;
  jobs.set(capability, scope(c));
  return capability;
}

export function assertErpJob(c: PoolConnection, capability: AuthorizedErpJob): void {
  if (jobs.get(capability) !== scope(c))
    throw new ApiError(403, "FORBIDDEN", "Quyền công việc đã hết hiệu lực");
}
