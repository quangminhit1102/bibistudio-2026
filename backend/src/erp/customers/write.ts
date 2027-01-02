import { businessSettings } from "../settings";
import { reserveMasterCodes } from "../business-code";
import { randomUUID } from "node:crypto";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import type { AuthPrincipal } from "../../auth/service";
import { hasPermission } from "../../authorization/permissions";
import { ApiError } from "../../http/errors";
import type { BusinessId, EngineContext } from "../contracts";
import { digest, uuid } from "../import/identity";
import {
  commitOperation,
  findOperation,
  requireErpPermission,
  type AuthorizedErpTransaction,
  type OperationInput,
  requireErpTransaction,
  withErpWrite,
  writeErpAudit,
} from "../transaction";
import { parseIntent, type Intent, type State } from "./contracts";
import { evaluateCustomer, previewCustomer, verifyPreview } from "./preview";
import { erpCustomerScope } from "./scope";

type Result = { id: BusinessId; code: string; revision: number; state: State };
const command = z.strictObject({
  key: z.string().regex(uuid).toLowerCase(),
  intent: z.unknown(),
  token: z.string().min(1),
});

async function createTarget(
  c: PoolConnection,
  actorId: BusinessId,
  key: string,
): Promise<BusinessId> {
  const [[previous]] = await c.execute<RowDataPacket[]>(
    "SELECT target_identity FROM erp_operations WHERE actor_identity=? AND client_key=? FOR UPDATE",
    [actorId, key],
  );
  return previous?.target_identity ?? randomUUID();
}

async function snapshot(c: PoolConnection, id: BusinessId, includeDeleted: boolean) {
  const [[row]] = await c.execute<RowDataPacket[]>(
    `SELECT * FROM customers WHERE id=? AND ${erpCustomerScope("customers", includeDeleted)} FOR UPDATE`,
    [id],
  );
  if (!row) throw new ApiError(404, "CUSTOMER_NOT_FOUND", "Không tìm thấy khách hàng.");
  return row;
}

export function customerValues(
  id: BusinessId,
  code: string,
  intent: Extract<Intent, { action: "create" }>,
) {
  const fields = intent.changes;
  return [
    id,
    code,
    fields.name,
    fields.kind,
    Number(fields.vat),
    fields.vat ? (fields.vatRate ?? 10) : 0,
    fields.phone ?? null,
    fields.email ?? null,
    fields.address ?? null,
    fields.representative ?? null,
    fields.notes ?? null,
    fields.taxCode || fields.companyName || fields.billingAddress || fields.invoiceEmails
      ? JSON.stringify(
          Object.fromEntries(
            Object.entries({
              taxCode: fields.taxCode,
              companyName: fields.companyName,
              billingAddress: fields.billingAddress,
              invoiceEmails: fields.invoiceEmails,
            }).filter(([, v]) => v),
          ),
        )
      : null,
  ];
}
async function persist(
  c: PoolConnection,
  id: BusinessId,
  intent: Intent,
  actorId: BusinessId,
  assignedCode?: string,
) {
  if ("changes" in intent && intent.changes.vat && intent.changes.vatRate === undefined)
    intent = {
      ...intent,
      changes: { ...intent.changes, vatRate: (await businessSettings(c)).rate },
    } as Intent;
  if (intent.action === "create") {
    try {
      await c.execute(
        `INSERT INTO customers(id,code,code_provenance,name,kind,vat_enabled,vat_rate,phone,email,address,representative,notes,extra,active,revision,created_at,updated_at)
         VALUES(?,?,'erp_native',?,?,?,?,?,?,?,?,?,?,1,1,NOW(3),NOW(3))`,
        customerValues(id, assignedCode ?? (await reserveMasterCodes(c, "KH"))[0], intent),
      );
    } catch (error) {
      if ((error as { code?: string }).code === "ER_DUP_ENTRY")
        throw new ApiError(409, "CUSTOMER_CODE_CONFLICT", "Không thể cấp mã khách. Hãy thử lại.");
      throw error;
    }
    return;
  }
  const assignments: string[] = [];
  const values: (string | number | null)[] = [];
  if (intent.action === "update") {
    const fields = intent.changes;
    for (const field of [
      "name",
      "kind",
      "phone",
      "email",
      "address",
      "representative",
      "notes",
    ] as const) {
      const value = fields[field];
      if (value !== undefined) {
        assignments.push(field + "=?");
        values.push(value);
      }
    }
    let expr = "extra";
    for (const key of ["taxCode", "companyName", "billingAddress", "invoiceEmails"] as const) {
      const value = fields[key];
      if (value === undefined) continue;
      if (value === null) expr = "JSON_REMOVE(" + expr + ",'$." + key + "')";
      else {
        expr = "JSON_SET(COALESCE(" + expr + ",JSON_OBJECT()),'$." + key + "',?)";
        values.push(value);
      }
    }
    if (expr !== "extra") assignments.push("extra=" + expr);
    if (fields.vat !== undefined) {
      assignments.push("vat_enabled=?", "vat_rate=?");
      values.push(Number(fields.vat), fields.vat ? (fields.vatRate ?? 10) : 0);
    }
  } else {
    assignments.push("active=?");
    values.push(Number(intent.action === "activate"));
    if (intent.action === "delete") {
      assignments.push("deleted_at=NOW(3)", "deleted_by=?");
      values.push(actorId);
    } else if (intent.action === "restore") {
      assignments.push("deleted_at=NULL", "deleted_by=NULL");
    }
  }
  const [updated] = await c.execute<ResultSetHeader>(
    `UPDATE customers SET ${assignments.join(",")},revision=revision+1,updated_at=NOW(3)
     WHERE id=? AND revision=? AND ${erpCustomerScope("customers", intent.action === "restore")}`,
    [...values, id, intent.expectedRevision],
  );
  if (updated.affectedRows !== 1)
    throw new ApiError(409, "CUSTOMER_REVISION", "Khách đã được cập nhật.");
}

export async function saveCustomer(
  ctx: EngineContext,
  actor: AuthPrincipal,
  raw: unknown,
  secret: string,
): Promise<Result> {
  const parsed = command.safeParse(raw);
  if (!parsed.success)
    throw new ApiError(400, "INVALID_CUSTOMER_COMMAND", "Lệnh lưu khách hàng không hợp lệ.");
  const { key, token } = parsed.data;
  const intent = parseIntent(parsed.data.intent);
  const action = "customers." + intent.action;
  const payloadHash = digest(intent);
  const fromRevision = intent.action === "create" ? 0 : intent.expectedRevision;
  return withErpWrite(
    ctx,
    actor,
    action,
    async (c) => {
      const { actorId, principal } = await requireErpTransaction(c);
      if (!principal) throw new ApiError(403, "FORBIDDEN", "Không có quyền.");
      const targetId = intent.action === "create" ? await createTarget(c, actorId, key) : intent.id;
      const op = {
        actorId,
        action,
        key,
        targetId,
        payloadHash,
        fromRevision,
        toRevision: fromRevision + 1,
      };
      const previous = await findOperation(c, actorId, key, payloadHash, op);
      if (previous) return previous.result as Result;

      const before =
        intent.action === "create"
          ? null
          : await snapshot(c, targetId, hasPermission(principal, "customers.restore"));
      const current = await previewCustomer(c, { ...actor, principal }, intent, secret);
      verifyPreview(token, current);
      const [blocker] = current.blockers;
      if (blocker) throw new ApiError(409, blocker.code, blocker.message);
      if (current.duplicates.length && !("keepSeparate" in intent && intent.keepSeparate))
        throw new ApiError(409, "CUSTOMER_DUPLICATE", "Xác nhận lưu riêng khách hàng.");

      return recordCustomer(c, op, intent, before);
    },
    { permissions: ["customers.view"] },
  );
}

export async function createImportedCustomer(
  c: AuthorizedErpTransaction,
  code: string,
  intent: Extract<Intent, { action: "create" }>,
  key: string,
  assignedCode: string,
) {
  for (const p of ["customers.view", "customers.create", "customers.import"])
    await requireErpPermission(c, p);
  const { actorId } = await requireErpTransaction(c);
  return recordCustomer(
    c,
    {
      actorId,
      key,
      targetId: randomUUID() as BusinessId,
      action: "customers.create",
      payloadHash: digest({ code, intent }),
      fromRevision: 0,
      toRevision: 1,
    },
    intent,
    null,
    code,
    assignedCode,
  );
}

async function recordCustomer(
  c: AuthorizedErpTransaction,
  op: OperationInput & { actorId: BusinessId },
  intent: Intent,
  before: RowDataPacket | null,
  code?: string,
  assignedCode?: string,
) {
  const { actorId, targetId } = op;
  await persist(c, targetId, intent, actorId, assignedCode);
  const after = await snapshot(c, targetId, intent.action === "delete");
  const result: Result = {
    id: targetId,
    code: after.code,
    revision: after.revision,
    state: after.deleted_at ? "deleted" : after.active ? "active" : "inactive",
  };
  await c.execute(
    `INSERT INTO erp_master_versions(public_id,entity_type,entity_identity,customer_id,revision,before_snapshot,after_snapshot,actor_id,reason)
       VALUES(?,0,?,?,?,?,?,?,?)`,
    [
      randomUUID(),
      targetId,
      targetId,
      result.revision,
      before ? JSON.stringify(before) : null,
      JSON.stringify(code ? { ...after, sheetCode: code } : after),
      actorId,
      intent.reason,
    ],
  );
  const operationId = await commitOperation(c, { ...op, result });
  await c.query("UPDATE erp_aggregate_control SET data_revision=data_revision+1 WHERE id=1");
  await c.execute(
    "UPDATE erp_operations SET reason=?,data_revision=(SELECT data_revision FROM erp_aggregate_control WHERE id=1) WHERE public_id=?",
    [intent.reason, operationId],
  );
  await writeErpAudit(c, { ...op, operationId });
  return result;
}

export async function updateExcelCustomer(
  c: AuthorizedErpTransaction,
  actor: AuthPrincipal,
  raw: unknown,
  batch: Parameters<typeof evaluateCustomer>[3],
) {
  await requireErpPermission(c, "customers.update");
  const intent = parseIntent(raw);
  if (intent.action !== "update") throw new ApiError(400, "INVALID_INPUT", "Cần lệnh cập nhật.");
  const before = await snapshot(c, intent.id, false);
  const current = await evaluateCustomer(c, actor, intent, batch);
  const problem = current.blockers[0];
  if (problem) throw new ApiError(409, problem.code, problem.message);
  if (current.duplicates.length)
    throw new ApiError(
      409,
      "CUSTOMER_DUPLICATE",
      "Khách hàng trùng thông tin. Hãy kiểm tra riêng hồ sơ " + before.code + ".",
    );
  return recordCustomer(
    c,
    {
      actorId: (await requireErpTransaction(c)).actorId,
      key: randomUUID(),
      action: "customers.update",
      targetId: intent.id,
      payloadHash: digest(intent),
      fromRevision: intent.expectedRevision,
      toRevision: intent.expectedRevision + 1,
    },
    intent,
    before,
  );
}
