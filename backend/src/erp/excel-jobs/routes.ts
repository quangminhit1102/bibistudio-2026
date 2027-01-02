import { scheduleCleanup } from "./scheduler";
import { Router, json, raw, type Request } from "express";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import type { AuthService } from "../../auth/service";
import type { AuthConfig } from "../../config";
import { authenticate } from "../../authorization/middleware";
import { assertPermission, hasPermission } from "../../authorization/permissions";
import { requireBrowserHeaders, requireBrowserOrigin } from "../../http/security";
import { validate } from "../../http/validation";
import { ApiError } from "../../http/errors";
import { assertErpReady } from "../../content/capability";
import type { EngineContext } from "../contracts";
import { transaction, openJob, getJob, listJobs, cancelJob, partSize, type Job } from "./store";
import { assertExcelSchema } from "./schema";
import { kinds, limits, rights, allow, maxBytes } from "./policy";
import { savePart } from "./parts";
import { validateStockTarget } from "./stock";
import { review, staleReview } from "./review";
import { withErpRead, readScope } from "../read/context";
import { validateNext, loadGrid } from "./staging";
import { commitJob } from "./commit";
import { exportIssues, issues } from "./export";
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const create = z.strictObject({
  kind: z.enum(kinds),
  size: z.number().int().positive().max(maxBytes),
  key: z.uuid(),
  sha256: hex,
  target: z.record(z.string(), z.unknown()).nullish(),
  repeat: z.boolean().optional(),
});
const confirm = z.strictObject({
  key: z.uuid(),
  previewVersion: hex,
  selection: z
    .string()
    .regex(/^[0-9a-f]{1,12500}$/)
    .optional(),
});
const offset = z.coerce.number().int().min(0).max(1000000).default(0);
const principal = (req: Request) => req.auth!.principal;
function verify(req: Request, job: Job) {
  for (const p of rights(job.receipt ? job : { ...job, total: 0 }))
    assertPermission(principal(req), p);
  return job;
}
export function excelRoutes(
  ctx: EngineContext,
  auth: AuthService,
  config: AuthConfig,
  company: string,
) {
  const r = Router();
  scheduleCleanup(ctx.writerPool ?? ctx.pool);
  const origin = requireBrowserOrigin(config);
  const pool = ctx.writerPool ?? ctx.pool;
  async function use<T>(work: (c: PoolConnection) => Promise<T>) {
    const c = await pool.getConnection();
    try {
      return await work(c);
    } finally {
      c.release();
    }
  }
  r.use(authenticate(auth), async (_req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    if (Object.keys(limits()).length) {
      await assertErpReady(pool, ctx.contentCapability);
      await use(assertExcelSchema);
    }
    next();
  });
  r.get("/limits", (_req, res) => {
    res.json({ limits: limits(), partSize, maxBytes, rowSelection: true });
  });
  r.use((_req, _res, next) => {
    if (!Object.keys(limits()).length)
      throw new ApiError(404, "EXCEL_DISABLED", "Chưa bật nhập Excel theo lô.");
    next();
  });
  r.get("/", async (req, res) => {
    const actor = principal(req);
    const jobs = await use((c) => listJobs(c, actor.id));
    res.json(
      jobs.filter(
        (j) =>
          limits()[j.kind] &&
          rights(j.receipt ? j : { ...j, total: 0 }).every((p) => hasPermission(actor, p)),
      ),
    );
  });
  r.post("/", origin, json({ limit: "256kb", strict: true }), async (req, res) => {
    const input = validate(create, req.body);
    allow(input.kind);
    const target = input.kind === "stock" ? validateStockTarget(input.target) : null;
    for (const p of rights({ kind: input.kind, target, total: 0 }))
      assertPermission(principal(req), p);
    res.json(
      verify(req, await use((c) => openJob(c, { ...input, actor: principal(req).id, target }))),
    );
  });
  r.use("/:id", async (req, res, next) => {
    const id = validate(z.uuid(), req.params.id);
    // A reconciliation read must wait for an in-flight commit to release the job lock.
    const job = verify(
      req,
      await use((c) => transaction(c, () => getJob(c, id, principal(req).id, true))),
    );
    if (!job.receipt) allow(job.kind);
    res.locals.excel = job;
    next();
  });
  r.get("/:id", (_req, res) => {
    res.json(res.locals.excel);
  });
  r.put(
    "/:id/parts/:index",
    requireBrowserHeaders(config),
    raw({ type: "application/octet-stream", limit: partSize, inflate: false }),
    async (req, res) => {
      const job: Job = res.locals.excel;
      if (!Buffer.isBuffer(req.body))
        throw new ApiError(415, "EXCEL_BINARY", "Phần tải lên phải là dữ liệu nhị phân.");
      const index = validate(z.coerce.number().int().min(0).max(100), req.params.index);
      const hash = validate(hex, req.query.sha256);
      res.json(await use((c) => savePart(c, job.id, job.actor, index, req.body, hash)));
    },
  );
  r.post("/:id/cancel", origin, async (_req, res) => {
    const job: Job = res.locals.excel;
    res.json(await use((c) => cancelJob(c, job.id, job.actor)));
  });
  r.post("/:id/validate", origin, async (req, res) => {
    res.json(await validateNext(ctx, req.auth!, res.locals.excel, config.jwtSecret, company));
  });
  r.get("/:id/review", async (req, res) => {
    const job: Job = res.locals.excel;
    allow(job.kind, job.total);
    res.json(
      await withErpRead(ctx, req.auth!, config.jwtSecret, async (c) => {
        const permissions = rights(job);
        for (const grant of permissions) readScope(c, grant);
        const { revision, principal } = readScope(c, permissions[0]);
        if (revision !== String(job.revision)) throw staleReview();
        const current = await getJob(c, job.id, job.actor);
        if (current.version !== job.version || !["ready", "invalid"].includes(current.state))
          throw staleReview();
        const { rows, token, vat } = await review(
          c,
          current,
          await loadGrid(c, current),
          principal,
        );
        return { rows, token, vat };
      }),
    );
  });
  r.post("/:id/commit", origin, async (req, res) => {
    const input = validate(confirm, req.body);
    try {
      res.json(
        await commitJob(ctx, req.auth!, {
          ...input,
          job: res.locals.excel,
          secret: config.jwtSecret,
          company,
        }),
      );
    } catch (e) {
      if (e instanceof ApiError && e.code === "STALE_SHEET") {
        await pool.execute(
          "UPDATE excel_jobs SET state='stale',preview_version=NULL,version=version+1 WHERE id=? AND state='ready' AND preview_version=?",
          [res.locals.excel.id, input.previewVersion],
        );
      }
      throw e;
    }
  });
  r.get("/:id/rows", async (req, res) => {
    const job: Job = res.locals.excel;
    const start = validate(offset, req.query.offset);
    const [rows] = await pool.query<RowDataPacket[]>(
      "SELECT payload FROM excel_rows WHERE job_id=? AND row_num>0 ORDER BY row_num LIMIT 50 OFFSET ?",
      [job.id, start],
    );
    res.json({
      rows: rows.map((r) => {
        const { row, values } = JSON.parse(r.payload);
        return { row, values };
      }),
      total: job.total,
    });
  });
  r.get("/:id/errors", async (req, res) => {
    const job: Job = res.locals.excel;
    res.json({
      rows: await issues(pool, job.id, validate(offset, req.query.offset)),
      total: job.errorCount,
    });
  });
  r.get("/:id/errors.xlsx", async (_req, res) => {
    await exportIssues(pool, res.locals.excel, res);
  });
  return r;
}
