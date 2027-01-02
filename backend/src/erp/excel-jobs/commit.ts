import { batchCustomerMatches } from "../customers/preview";
import { randomUUID } from "node:crypto";
import { review, selectedRows } from "./review";
import { updateExcelCustomer } from "../customers/write";
import { updateExcelItem } from "../items/write";
import { writeMasters } from "./bulk-masters";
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
  selection?: string;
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
        const saved = job.receipt as { selection?: string; reviewToken?: string };
        if (
          saved.selection !== command.selection ||
          (saved.selection && saved.reviewToken !== command.previewVersion)
        )
          throw stale();
        return job.receipt;
      }
      allow(job.kind, job.total);
      if (
        !principal ||
        (command.selection
          ? !["ready", "invalid"].includes(job.state)
          : job.state !== "ready" ||
            job.errorCount ||
            !job.total ||
            job.previewVersion !== command.previewVersion)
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
      let grid = await loadGrid(c, job);
      let selectedResult: { count: number } | undefined;
      let stats = {};
      let skipped: Set<string> | undefined;
      if (command.selection) {
        const plan = await review(c, job, grid, principal);
        if (plan.token !== command.previewVersion) throw stale();
        const selected = selectedRows(plan.rows, command.selection, job.kind === "sales");
        const chosen = new Set(selected.map((e) => e.row));
        const excluded = grid.rows.filter((r) => !chosen.has(r.row)).map((r) => r.values[0]);
        if (job.kind === "sales") skipped = new Set(excluded.map((x) => x.toUpperCase()));
        grid = { ...grid, rows: grid.rows.filter((r) => chosen.has(r.row)), errors: [] };
        const edits = selected.filter((e) => e.action === "update");
        stats = {
          selection: command.selection,
          reviewToken: plan.token,
          selected: selected.length,
          updated: edits.length,
        };
        if (job.kind === "customers" || job.kind === "items") {
          const adds = grid.rows.filter((r) => !plan.updates.has(r.row));
          if (adds.length) {
            const checked = await checkJob(c, job.kind, { ...grid, rows: adds }, principal, {
              actor: actorId,
              secret: command.secret,
              company: command.company,
            });
            if (checked.errors.length) throw stale();
            await writeMasters(c, job.kind, adds, excluded);
          }
          const matches =
            job.kind === "customers" && edits.length > 1
              ? await batchCustomerMatches(c)
              : undefined;
          for (const e of edits) {
            const data = plan.updates.get(e.row);
            if (!data) throw stale();
            if (job.kind === "customers")
              await updateExcelCustomer(
                c,
                { ...actor, principal },
                { action: "update", ...data, reason: "Nhập Excel dòng " + e.row },
                matches,
              );
            else
              await updateExcelItem(c, {
                action: "update",
                key: randomUUID(),
                id: data.id,
                expectedRevision: data.expectedRevision,
                ...data.changes,
              });
          }
          selectedResult = { count: selected.length };
        }
      }
      const settings = { actor: actorId, secret: command.secret, company: command.company };
      let result: { count: number; ids?: string[] };
      if (selectedResult) result = selectedResult;
      else if (job.kind === "stock") {
        const target = validateStockTarget(job.target);
        const checked = await checkStock(c, grid, target);
        if (checked.errors.length) throw stale();
        const ids = await applyStockJob(c, grid, checked, target, job.id);
        result = { count: checked.changed, ids };
      } else {
        const checked = await checkJob(c, job.kind, grid, principal, settings);
        if (
          checked.errors.length ||
          (!command.selection && checked.changed !== job.summary?.changed) ||
          !checked.changed
        )
          throw stale();
        result = await applyJob(c, job.kind, grid, checked, settings, job.id, skipped);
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
        ...stats,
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
