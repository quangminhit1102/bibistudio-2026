import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { writeAudit } from "../audit/repository";
import { ApiError } from "../http/errors";
import type { Id } from "./contracts";
import { beginErpAudit, requireErpTransaction } from "./transaction";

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
  const [rows] = await c.execute<RowDataPacket[]>(
    "SELECT actor_identity,target_identity,action,CAST(from_revision AS CHAR) from_revision,CAST(to_revision AS CHAR) to_revision FROM erp_operations WHERE public_id=? AND state=1",
    [input.operationId],
  );
  const row = rows[0];
  if (
    !row ||
    row.actor_identity !== input.actorId ||
    row.target_identity !== input.targetId ||
    row.action !== input.action ||
    row.from_revision !== String(input.fromRevision) ||
    row.to_revision !== String(input.toRevision)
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
