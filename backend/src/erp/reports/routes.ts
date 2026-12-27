import { requireBrowserOrigin, requireBrowserHeaders } from "../../http/security";
import { readWorkbook } from "../import/workbook";
import { invalidFile } from "../import/contracts";
import { onlyKeys, validId, badRead } from "../read/context";
import { withErpWrite } from "../transaction";
import type { BusinessId } from "../contracts";
import { inspectReceipt } from "../import/reconcile";
import { preview, comparison } from "./preview";
import { batches } from "./batches";
import { Router, json } from "express";
import type { AuthService } from "../../auth/service";
import type { AuthConfig } from "../../config";
import { authenticate, requirePermission } from "../../authorization/middleware";
import type { EngineContext } from "../contracts";
import { withErpRead, staleRead, readScope } from "../read/context";
import { annualCustomers, currentReport, dashboardReport } from "./current";
import { exportReport, excelMime } from "./excel";

export function reportRoutes(ctx: EngineContext, auth: AuthService, config: AuthConfig) {
  const r = Router();

  r.use(
    ["/reports", "/reconciliation"],
    (_req, res, next) => {
      res.set("Cache-Control", "private, no-store");
      next();
    },
    authenticate(auth),
  );
  r.get("/reports/years", requirePermission("reports.view"), async (req, res) => {
    res.json(
      await withErpRead(ctx, req.auth!, config.jwtSecret, (c) => annualCustomers(c, req.query)),
    );
  });
  r.get("/reports", requirePermission("reports.view"), async (req, res) => {
    res.json(
      await withErpRead(ctx, req.auth!, config.jwtSecret, (c) =>
        dashboardReport(c, req.query, ctx.clock.now()),
      ),
    );
  });
  r.get(
    "/reports/export",
    requirePermission("reports.view"),
    requirePermission("reports.export"),
    async (req, res) => {
      const { revision, ...input } = req.query;
      const report = await withErpRead(ctx, req.auth!, config.jwtSecret, (c) => {
        readScope(c, "reports.export");
        return currentReport(c, input);
      });
      if (revision !== report.revision) throw staleRead();
      const bytes = exportReport(report);
      await withErpRead(ctx, req.auth!, config.jwtSecret, async (c) => {
        readScope(c, "reports.view");
        readScope(c, "reports.export");
      });
      res
        .type(excelMime)
        .attachment("bao-cao-" + report.from + "-" + report.to + ".xlsx")
        .send(bytes);
    },
  );
  r.use("/reconciliation", requirePermission("imports.reconcile"));
  r.get("/reconciliation", async (req, res) => {
    res.json(await withErpRead(ctx, req.auth!, config.jwtSecret, (c) => batches(c, req.query)));
  });
  r.post(
    "/reconciliation/verify",
    requireBrowserOrigin(config),
    json({ strict: true, limit: "2kb" }),
    async (req, res) => {
      onlyKeys(req.query, []);
      onlyKeys(req.body, ["batchId", "hash"]);
      const { batchId, hash } = req.body;
      if (!validId(batchId) || typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash))
        throw badRead();
      res.json(
        await withErpWrite(ctx, req.auth!, "imports.reconcile", (c) =>
          inspectReceipt(c, batchId as BusinessId, hash),
        ),
      );
    },
  );
  r.post(
    "/reconciliation/preview",
    requirePermission("imports.preview"),
    requirePermission("reports.view"),
    requireBrowserHeaders(config),
    async (req, res) => {
      onlyKeys(req.query, ["year"]);
      const { year } = req.query;
      if (
        typeof year !== "string" ||
        !/^[1-9]\d{3}$/.test(year) ||
        year === "1000" ||
        year === "9999"
      )
        throw badRead();
      await withErpRead(ctx, req.auth!, config.jwtSecret, async (c) => {
        for (const code of ["imports.reconcile", "imports.preview", "reports.view"])
          readScope(c, code);
      });
      const macro = "application/vnd.ms-excel.sheet.macroEnabled.12";
      const mime = req.headers["content-type"]?.toLowerCase();
      if (mime !== excelMime && mime !== macro.toLowerCase()) throw invalidFile();
      const controller = new AbortController();
      res.on("close", () => controller.abort());
      const workbook = await readWorkbook(req, {
        extension: mime === excelMime ? ".xlsx" : ".xlsm",
        contentType: mime === excelMime ? excelMime : macro,
        signal: controller.signal,
      });
      const data = preview(workbook, year);
      res.json(await withErpRead(ctx, req.auth!, config.jwtSecret, (c) => comparison(c, data)));
    },
  );
  return r;
}
