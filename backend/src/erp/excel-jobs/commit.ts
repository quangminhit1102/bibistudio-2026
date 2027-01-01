import type { RowDataPacket } from "mysql2/promise";
import type { AuthPrincipal } from "../../auth/service";
import { ApiError } from "../../http/errors";
import type { EngineContext, BusinessId } from "../contracts";
import {
  withErpWrite,
  requireErpTransaction,
  requireErpPermission,
  commitOperation,
  writeErpAudit,
} from "../transaction";
import { getJob, type Job } from "./store";
import { loadGrid } from "./staging";
import { checkJob } from "./validate";
import { applyJob } from "./adapters";
import { checkStock, applyStockJob, validateStockTarget } from "./stock";
import { allow, rights } from "./policy";

export type CommitJob = {
  job: Job;
  key: string;
  previewVersion: string;
  company: string;
  secret: string;
};
const stale = () =>
  new ApiError(409, "STALE_SHEET", "Dữ liệu đã thay đổi. Hãy kiểm tra lại toàn bộ tệp.");
export async function commitJob(ctx: EngineContext, actor: AuthPrincipal, command: CommitJob) {
  const [permission, ...permissions] = rights(command.job);
  return withErpWrite(
    ctx,
    actor,
    permission,
    async (c) => {
      const { actorId, principal } = await requireErpTransaction(c);
      const job = await getJob(c, command.job.id, actorId, true);
      if (job.state === "committed" && job.receipt) {
        for (const p of rights(job)) await requireErpPermission(c, p);
        return job.receipt;
      }
      allow(job.kind, job.total);
      if (
        !principal ||
        job.state !== "ready" ||
        job.errorCount ||
        !job.total ||
        job.previewVersion !== command.previewVersion
      )
        throw stale();
      const [[control]] = await c.query<RowDataPacket[]>(
        "SELECT CAST(data_revision AS CHAR) revision,maintenance_job_id FROM erp_aggregate_control WHERE id=1 FOR UPDATE",
      );
      if (
        !control ||
        control.maintenance_job_id != null ||
        String(job.revision) !== control.revision
      )
        throw stale();
      const grid = await loadGrid(c, job);
      const settings = { actor: actorId, secret: command.secret, company: command.company };
      let result: { count: number; ids?: string[] };
      if (job.kind === "stock") {
        const target = validateStockTarget(job.target);
        const checked = await checkStock(c, grid, target);
        if (checked.errors.length) throw stale();
        const ids = await applyStockJob(c, grid, checked, target, job.id);
        result = { count: checked.changed, ids };
      } else {
        const checked = await checkJob(c, job.kind, grid, principal, settings);
        if (checked.errors.length || checked.changed !== job.summary?.changed || !checked.changed)
          throw stale();
        result = await applyJob(c, job.kind, grid, checked, settings, job.id);
      }
      // Keep the operation small. The job receipt carries every created document id.
      const operation = {
        actorId,
        key: "excel:" + job.id,
        action: "excel." + job.kind,
        targetId: job.id as BusinessId,
        payloadHash: command.previewVersion,
        fromRevision: 0,
        toRevision: 1,
      };
      const operationId = await commitOperation(c, {
        ...operation,
        result: { count: result.count },
      });
      await writeErpAudit(c, { ...operation, operationId });
      const receipt = {
        permissions: (await requireErpTransaction(c)).permissions,
        jobId: job.id,
        operationId,
        total: job.total,
        ...result,
      };
      await c.execute("INSERT INTO excel_receipts(job_id,commit_key,payload) VALUES (?,?,?)", [
        job.id,
        command.key,
        JSON.stringify(receipt),
      ]);
      await c.execute(
        "UPDATE excel_jobs SET state='committed',version=version+1,lease_until=NULL WHERE id=?",
        [job.id],
      );
      return receipt;
    },
    { permissions },
  );
}
