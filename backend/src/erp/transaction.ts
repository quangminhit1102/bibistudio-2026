import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { AuthPrincipal } from "../auth/service";
import { insertRows } from "./batch-rows";
import { writeAudit, auditValues } from "../audit/repository";
import { lockAuthorizedUsers, withRbacWrite } from "../authorization/transaction";
import { permissionDefinitions } from "../authorization/registry";
import { assertPermission } from "../authorization/permissions";
import { observeDatabase } from "../db/pool";
import { ApiError } from "../http/errors";
import { assertErpReady } from "../content/capability";
import { projectionRows } from "./projection-batch";
import type { BusinessId, EngineContext, Id } from "./contracts";

declare const authorizedTransaction: unique symbol;
declare const authorizedJob: unique symbol;
export type AuthorizedErpTransaction = PoolConnection & { readonly [authorizedTransaction]: true };
export type AuthorizedErpJob = { readonly jobId: BusinessId; readonly [authorizedJob]: true };
type Scope = {
  actor: AuthPrincipal;
  context: EngineContext;
  permission: string;
  permissions: Set<string>;
  boundaryPrincipal?: Awaited<ReturnType<typeof lockAuthorizedUsers>>["principal"];
  operations: Map<BusinessId, ErpAuditIdentity & { state: "pending" | "writing" | "complete" }>;
};
type ErpAuditIdentity = {
  actorId: BusinessId;
  operationId: BusinessId;
  targetId: BusinessId;
  action: string;
  fromRevision: number;
  toRevision: number;
};
const scopes = new WeakMap<PoolConnection, Scope>();
const jobs = new WeakMap<AuthorizedErpJob, Scope>();
const resources = new Set([
  "settings",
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

function registerErpOperation(c: PoolConnection, input: ErpAuditIdentity): void {
  scope(c).operations.set(input.operationId, { ...input, state: "pending" });
}

function beginErpAudit(c: PoolConnection, input: ErpAuditIdentity): () => void {
  const pending = scope(c).operations.get(input.operationId);
  if (
    !pending ||
    pending.state !== "pending" ||
    pending.actorId !== input.actorId ||
    pending.targetId !== input.targetId ||
    pending.action !== input.action ||
    pending.fromRevision !== input.fromRevision ||
    pending.toRevision !== input.toRevision
  )
    throw new ApiError(409, "OPERATION_AUDIT_CONFLICT", "Nhật ký không khớp thao tác");
  pending.state = "writing";
  return () => {
    pending.state = "complete";
  };
}

export async function requireErpTransaction(c: PoolConnection, actorId?: string) {
  const value = scope(c);
  if (actorId !== undefined && actorId !== value.actor.principal.id)
    throw new ApiError(403, "FORBIDDEN", "Danh tính thao tác không hợp lệ");
  for (const permission of value.permissions)
    if (value.boundaryPrincipal) assertPermission(value.boundaryPrincipal, permission);
    else await lockAuthorizedUsers(c, value.actor, permission, value.context.clock);
  return {
    actorId: value.actor.principal.id as BusinessId,
    now: value.context.clock.now(),
    permissions: [...value.permissions],
    ...(value.boundaryPrincipal ? { principal: value.boundaryPrincipal } : {}),
  };
}

export async function requireErpPermission(c: PoolConnection, permission: string): Promise<void> {
  if (!permissionDefinitions.some((p) => p.code === permission))
    throw new ApiError(403, "FORBIDDEN", "Quyền kinh doanh không hợp lệ");
  scope(c).permissions.add(permission);
  await requireErpTransaction(c);
}

/** Database work only; parsing, rendering and file I/O belong outside this callback. */
export async function withErpWrite<T>(
  ctx: EngineContext,
  actor: AuthPrincipal,
  permission: string,
  work: (c: AuthorizedErpTransaction) => Promise<T>,
  options: { beforeCommit?: () => void; permissions?: readonly string[]; shared?: boolean } = {},
): Promise<T> {
  if (
    !resources.has(permission.split(".")[0]) ||
    ![permission, ...(options.permissions ?? [])].every((code) =>
      permissionDefinitions.some((p) => p.code === code),
    )
  )
    throw new ApiError(403, "FORBIDDEN", "Quyền kinh doanh không hợp lệ");
  const currentActor = structuredClone(actor);
  const writer = ctx.writerPool ?? ctx.pool;
  const staging = permission === "imports.map";
  const shared = options.shared || staging;
  for (let attempt = 0; ; attempt++) {
    try {
      return await withRbacWrite(
        writer,
        async (c) => {
          const current = await lockAuthorizedUsers(
            c,
            currentActor,
            permission,
            ctx.clock,
            [],
            shared,
          );
          for (const required of options.permissions ?? [])
            assertPermission(current.principal, required);
          scopes.set(c, {
            actor: currentActor,
            context: ctx,
            permission,
            permissions: new Set([permission, ...(options.permissions ?? [])]),
            boundaryPrincipal: options.permissions || shared ? current.principal : undefined,
            operations: new Map(),
          });
          try {
            const result = await work(c as AuthorizedErpTransaction);
            if (scope(c).boundaryPrincipal) {
              const final = await lockAuthorizedUsers(
                c,
                currentActor,
                undefined,
                ctx.clock,
                [],
                shared,
              );
              for (const required of scope(c).permissions)
                assertPermission(final.principal, required);
            } else await requireErpTransaction(c);
            if (
              [...scope(c).operations.values()].some((operation) => operation.state !== "complete")
            )
              throw new ApiError(
                409,
                "OPERATION_AUDIT_REQUIRED",
                "Thao tác chưa có nhật ký hợp lệ",
              );
            return result;
          } finally {
            scopes.delete(c);
          }
        },
        {
          isolation: "READ COMMITTED",
          gate: shared ? "shared" : "exclusive",
          serialize: staging,
          requireGate: true,
          lockWaitSeconds: 2,
          rowLockWaitSeconds: 2,
          beforeLock: (c) => assertErpReady(c, ctx.contentCapability),
          beforeCommit: options.beforeCommit,
        },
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
      observeDatabase(writer, {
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

type Identity = { action: string; targetId: Id; targetType?: 0 | 1 | 2 | 3 | 4 };
export type OperationInput = Identity & {
  key: string;
  payloadHash: string;
  fromRevision: number;
  toRevision: number;
};
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const invalid = () => new ApiError(400, "INVALID_OPERATION", "Thông tin thao tác không hợp lệ");
const conflict = () =>
  new ApiError(409, "IDEMPOTENCY_CONFLICT", "Mã thao tác đã được dùng cho nội dung khác");
function validateKey(key: string, hash: string) {
  if (typeof key !== "string" || !key.trim() || key.length > 191 || !/^[a-f0-9]{64}$/.test(hash))
    throw invalid();
}
function validateOperationIdentity(input: Identity) {
  if (!uuid.test(input.targetId) || !/^[a-z][a-z0-9_.:-]{0,47}$/.test(input.action))
    throw invalid();
  if (input.targetType !== undefined && ![0, 1, 2, 3, 4].includes(input.targetType))
    throw invalid();
}
function validateRevision(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) throw invalid();
}

function serializeResult(value: unknown): string {
  try {
    const result = JSON.stringify(value);
    if (result !== undefined && isDeepStrictEqual(value, JSON.parse(result))) return result;
  } catch {
    throw invalid();
  }
  throw invalid();
}

export async function findOperation(
  c: PoolConnection,
  actorId: Id,
  key: string,
  payloadHash: string,
  expected: Identity,
): Promise<{ result: unknown; tombstone: boolean } | null> {
  const { now } = await requireErpTransaction(c, actorId);
  validateKey(key, payloadHash);
  if (!expected) throw invalid();
  validateOperationIdentity(expected);
  const [rows] = await c.execute<RowDataPacket[]>(
    "SELECT action,target_identity,target_type,payload_hash,state,tombstone,CAST(result AS CHAR) result_json,result IS NULL missing_result,result_expires_at<=? expired FROM erp_operations WHERE actor_identity=? AND client_key=? FOR UPDATE",
    [now, actorId, key],
  );
  const row = rows[0];
  if (!row) return null;
  if (
    row.payload_hash !== payloadHash ||
    row.action !== expected.action ||
    row.target_identity !== expected.targetId ||
    row.target_type !== (expected.targetType ?? 0)
  )
    throw conflict();
  if (
    String(row.tombstone) === "1" ||
    String(row.expired) === "1" ||
    String(row.missing_result) === "1"
  )
    throw new ApiError(
      409,
      "OPERATION_RESULT_EXPIRED",
      "Kết quả thao tác đã hết hạn; không thực hiện lại",
    );
  if (String(row.state) !== "1")
    throw new ApiError(409, "OPERATION_INCOMPLETE", "Thao tác chưa hoàn tất");
  return { result: JSON.parse(row.result_json), tombstone: false };
}

export async function commitOperation(
  c: PoolConnection,
  input: Identity & {
    actorId: Id;
    key: string;
    payloadHash: string;
    result: unknown;
    fromRevision: number;
    toRevision: number;
    targetType?: 0 | 1 | 2 | 3 | 4;
  },
): Promise<Id> {
  const { now } = await requireErpTransaction(c, input.actorId);
  validateKey(input.key, input.payloadHash);
  validateOperationIdentity(input);
  validateRevision(input.fromRevision);
  validateRevision(input.toRevision);
  const result = serializeResult(input.result);
  const id = randomUUID() as Id;
  try {
    await c.execute(
      "INSERT INTO erp_operations(public_id,actor_id,actor_identity,client_key,action,target_type,target_identity,payload_hash,state,from_revision,to_revision,reason,result,result_expires_at) VALUES(?,?,?,?,?,?,?,?,1,?,?,?,?,?)",
      [
        id,
        input.actorId,
        input.actorId,
        input.key,
        input.action,
        input.targetType ?? 0,
        input.targetId,
        input.payloadHash,
        input.fromRevision,
        input.toRevision,
        input.action,
        result,
        new Date(+now + 90 * 86400000),
      ],
    );
  } catch (error) {
    if ((error as { code?: string }).code === "ER_DUP_ENTRY") throw conflict();
    throw error;
  }
  registerErpOperation(c, { ...input, operationId: id });
  return id;
}

/** The work callback includes revision checks, so an authorized replay bypasses them. */
export async function withErpOperation<T>(
  ctx: EngineContext,
  actor: AuthPrincipal,
  permission: string,
  request: OperationInput,
  work: (c: AuthorizedErpTransaction) => Promise<T>,
): Promise<{ replayed: boolean; result: T }> {
  const input = Object.freeze({ ...request });
  validateRevision(input.fromRevision);
  validateRevision(input.toRevision);
  return withErpWrite(ctx, actor, permission, async (c) => {
    const { actorId } = await requireErpTransaction(c);
    const previous = await findOperation(c, actorId, input.key, input.payloadHash, input);
    if (previous) return { replayed: true, result: previous.result as T };
    const result = JSON.parse(serializeResult(await work(c))) as T;
    const operationId = await commitOperation(c, { ...input, actorId, result });
    await writeErpAudit(c, { ...input, actorId, operationId });
    return { replayed: false, result };
  });
}

export async function writeErpAudit(
  c: PoolConnection,
  input: {
    actorId: Id;
    operationId: Id;
    targetId: Id;
    fromRevision: number;
    toRevision: number;
    action: string;
  },
): Promise<void> {
  await requireErpTransaction(c, input.actorId);
  if (
    ![input.fromRevision, input.toRevision].every(
      (value) => Number.isSafeInteger(value) && value >= 0,
    )
  )
    throw new ApiError(400, "INVALID_OPERATION", "Phiên bản thao tác không hợp lệ");
  const complete = beginErpAudit(c, input);
  const rows = await projectionRows(c, "erp_operations", input.operationId);
  const row = rows[0];
  if (
    !row ||
    String(row.state) !== "1" ||
    row.actor_identity !== input.actorId ||
    row.target_identity !== input.targetId ||
    row.action !== input.action ||
    String(row.from_revision) !== String(input.fromRevision) ||
    String(row.to_revision) !== String(input.toRevision)
  )
    throw new ApiError(409, "OPERATION_AUDIT_CONFLICT", "Nhật ký không khớp thao tác");
  await writeAudit(c, {
    actorId: input.actorId,
    action: `erp.${input.action}`,
    targetType: "erp",
    targetId: input.targetId,
    metadata: {
      operationId: input.operationId,
      fromRevision: input.fromRevision,
      toRevision: input.toRevision,
    },
  });
  complete();
}

// Only for new operations inside a verified workbook transaction. A collision
// aborts the file. Receipt replay is resolved before this point.
export async function insertWorkbookOperations(
  c: AuthorizedErpTransaction,
  entries: (OperationInput & {
    reason: string;
    dataRevision: string;
    result: (id: Id) => unknown;
  })[],
) {
  const { actorId, now } = await requireErpTransaction(c);
  const ops = entries.map((input) => {
    validateKey(input.key, input.payloadHash);
    validateOperationIdentity(input);
    validateRevision(input.fromRevision);
    validateRevision(input.toRevision);
    const operationId = randomUUID() as Id;
    return {
      ...input,
      operationId,
      actorId,
      serialized: serializeResult(input.result(operationId)),
    };
  });
  try {
    await insertRows(
      c,
      "INSERT INTO erp_operations(public_id,actor_id,actor_identity,client_key,action,target_type,target_identity,payload_hash,state,from_revision,to_revision,reason,result,result_expires_at,data_revision)",
      ops.map((o) => [
        o.operationId,
        actorId,
        actorId,
        o.key,
        o.action,
        o.targetType ?? 0,
        o.targetId,
        o.payloadHash,
        1,
        o.fromRevision,
        o.toRevision,
        o.reason,
        o.serialized,
        new Date(+now + 90 * 86400000),
        o.dataRevision,
      ]),
    );
  } catch (e) {
    if ((e as { code?: string }).code === "ER_DUP_ENTRY") throw conflict();
    throw e;
  }
  const [rows] = await c.query<RowDataPacket[]>(
    "SELECT * FROM erp_operations WHERE public_id IN (?) FOR UPDATE",
    [ops.map((o) => o.operationId)],
  );
  const byId = new Map(rows.map((r) => [r.public_id, r]));
  return ops.map((o) => {
    const row = byId.get(o.operationId);
    if (
      !row ||
      String(row.state) !== "1" ||
      row.actor_identity !== actorId ||
      row.target_identity !== o.targetId ||
      row.action !== o.action ||
      String(row.from_revision) !== String(o.fromRevision) ||
      String(row.to_revision) !== String(o.toRevision)
    )
      throw conflict();
    const identity = {
      actorId,
      operationId: o.operationId,
      targetId: o.targetId,
      action: o.action,
      fromRevision: o.fromRevision,
      toRevision: o.toRevision,
    };
    registerErpOperation(c, identity);
    return { ...identity, id: String(row.id) };
  });
}

export async function auditWorkbookOperations(
  c: AuthorizedErpTransaction,
  ops: ErpAuditIdentity[],
) {
  const { actorId } = await requireErpTransaction(c);
  const done = ops.map((o) => {
    if (o.actorId !== actorId) throw conflict();
    return beginErpAudit(c, o);
  });
  await insertRows(
    c,
    "INSERT INTO audit_logs(actor_id,action,target_type,target_id,metadata)",
    ops.map((o) =>
      auditValues({
        actorId,
        action: "erp." + o.action,
        targetType: "erp",
        targetId: o.targetId,
        metadata: {
          operationId: o.operationId,
          fromRevision: o.fromRevision,
          toRevision: o.toRevision,
        },
      }),
    ),
  );
  for (const finish of done) finish();
}
