import { views } from "../workspace";
import { previewPrices, readPrices } from "./prices";
import { priceTemplate, examples } from "./sheet";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { Router, json } from "express";
import type { RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import type { AuthService } from "../../auth/service";
import type { AuthConfig } from "../../config";
import { authenticate, requirePermission } from "../../authorization/middleware";
import { requireBrowserOrigin } from "../../http/security";
import { ApiError } from "../../http/errors";
import { validate } from "../../http/validation";
import type { EngineContext } from "../contracts";
import { readScope, withErpRead } from "../read/context";
import { excelMime, xlsx } from "../reports/excel";
import {
  commitOperation,
  findOperation,
  requireErpPermission,
  requireErpTransaction,
  withErpWrite,
  writeErpAudit,
  type AuthorizedErpTransaction,
} from "../transaction";
import { parseSheet, templates, type Kind } from "./sheet";
import { stableId } from "./identity";
import { checkSheet, writeSheet } from "./write";

const hex = z.string().regex(/^[0-9a-f]{64}$/);
const upload = z.strictObject({ file: z.string().min(1).max(1398104).base64() });
const commit = upload.extend({ token: hex });
const recovery = z.strictObject({ hash: hex });
function signature(secret: string, actor: string, kind: Kind, hash: string, revision: string) {
  return createHmac("sha256", secret)
    .update(JSON.stringify(["sheet/v1", actor, kind, hash, revision]))
    .digest("hex");
}
// Bind retries to one signed preview. A new preview after deletion can reuse the same file.
function attempt(hash: string, token: string) {
  return createHash("sha256")
    .update(hash + token)
    .digest("hex");
}
function identity(kind: Kind, hash: string) {
  return {
    action: "sheet." + kind,
    key: "sheet:" + kind + ":" + hash,
    payloadHash: hash,
    targetId: stableId("sheet/" + kind, hash),
  };
}
async function saved(c: AuthorizedErpTransaction, kind: Kind, hash: string) {
  const { actorId } = await requireErpTransaction(c);
  const op = identity(kind, hash);
  const previous = await findOperation(c, actorId, op.key, hash, op);
  if (!previous) return null;
  const { permissions, count } = previous.result as { permissions: string[]; count: number };
  for (const code of permissions) await requireErpPermission(c, code);
  return { count };
}

export function sheetRoutes(
  ctx: EngineContext,
  auth: AuthService,
  config: AuthConfig,
  company: string,
) {
  const r = Router();
  r.use((_req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    next();
  }, authenticate(auth));
  const priceRights = [...views.prices, "pricing.update"];
  r.use("/prices", ...priceRights.map((p) => requirePermission(p)));
  r.get("/prices/template", async (req, res) => {
    await withErpRead(ctx, req.auth!, config.jwtSecret, async (c) => {
      for (const p of priceRights) readScope(c, p);
    });
    res
      .type(excelMime)
      .attachment("prices.xlsx")
      .send(
        xlsx({
          [priceTemplate.sheet]: [
            priceTemplate.headers,
            ["DEMO-SP01", "", "25000"],
            ["DEMO-SP01", "DEMO-KH01", "X"],
          ],
        }),
      );
  });
  // Price writes continue through the versioned pricing endpoint, including conflict checks.
  r.post(
    "/prices/preview",
    requireBrowserOrigin(config),
    json({ limit: "1400kb", strict: true }),
    async (req, res) => {
      const { file } = validate(upload, req.body);
      const grid = await readPrices(Buffer.from(file, "base64"));
      res.json(
        await withErpRead(ctx, req.auth!, config.jwtSecret, async (c) => {
          for (const p of priceRights) readScope(c, p);
          return previewPrices(c, grid);
        }),
      );
    },
  );
  for (const kind of Object.keys(templates) as Kind[]) {
    const resource = kind === "items" ? "sales_items" : kind;
    const permission = resource + ".import";
    const permissions = [resource + ".view", resource + ".create"];
    const path = "/" + kind;
    r.use(path, ...[permission, ...permissions].map((p) => requirePermission(p)));
    const secret = config.jwtSecret;
    r.get(path + "/template", async (req, res) => {
      await withErpRead(ctx, req.auth!, secret, async (c) => {
        for (const p of [permission, ...permissions]) readScope(c, p);
      });
      const { sheet, headers } = templates[kind];
      res
        .type(excelMime)
        .attachment(kind + ".xlsx")
        .send(xlsx({ [sheet]: [headers, ...examples[kind]] }));
    });
    r.use(path, requireBrowserOrigin(config), json({ limit: "1400kb", strict: true }));
    r.post(path + "/reconcile", async (req, res) => {
      const { hash } = validate(recovery, req.body);
      res.json({
        saved: await withErpWrite(ctx, req.auth!, permission, (c) => saved(c, kind, hash), {
          permissions,
        }),
      });
    });
    r.post(path + "/preview", async (req, res) => {
      const { file } = validate(upload, req.body);
      const sheet = await parseSheet(kind, Buffer.from(file, "base64"));
      const { rows, headers, count, hash } = sheet;
      const result = await withErpRead(ctx, req.auth!, secret, async (c) => {
        for (const p of permissions) readScope(c, p);
        const { principal, revision } = readScope(c, permission);
        const { errors, cleanup } = await checkSheet(c, sheet, principal, {
          actor: principal.id,
          secret,
          company,
        });
        const token = signature(secret, principal.id, kind, hash, revision);
        return {
          ...(principal.fullAccess && cleanup?.length ? { cleanup } : {}),
          rows,
          headers,
          count,
          hash: attempt(hash, token),
          errors,
          token: errors.length ? null : token,
        };
      });
      res.json(result);
    });
    r.post(path + "/commit", async (req, res) => {
      const { file, token } = validate(commit, req.body);
      const sheet = await parseSheet(kind, Buffer.from(file, "base64"));
      const { hash, count } = sheet;
      res.json(
        await withErpWrite(
          ctx,
          req.auth!,
          permission,
          async (c) => {
            const key = attempt(hash, token);
            const previous = await saved(c, kind, key);
            if (previous) return { ...previous, replayed: true };
            const { actorId, principal } = await requireErpTransaction(c);
            const [[control]] = await c.query<RowDataPacket[]>(
              "SELECT CAST(data_revision AS CHAR) revision,maintenance_job_id FROM erp_aggregate_control WHERE id=1 FOR UPDATE",
            );
            if (
              !principal ||
              !control ||
              control.maintenance_job_id != null ||
              !timingSafeEqual(
                Buffer.from(token),
                Buffer.from(signature(secret, actorId, kind, hash, control.revision)),
              )
            )
              throw new ApiError(409, "STALE_SHEET", "Dữ liệu đã thay đổi. Hãy kiểm tra lại tệp.");
            const settings = { actor: actorId, secret, company };
            const { errors, drafts } = await checkSheet(c, sheet, principal, settings);
            if (errors.length)
              throw new ApiError(422, "INVALID_SHEET", "Tệp có lỗi. Hãy kiểm tra lại.", errors);
            const ids = await writeSheet(c, sheet, drafts, settings);
            const op = { ...identity(kind, key), actorId, fromRevision: 0, toRevision: 1 };
            const result = {
              count,
              ...(ids ? { ids } : {}),
              permissions: (await requireErpTransaction(c)).permissions,
            };
            const operationId = await commitOperation(c, { ...op, result });
            await writeErpAudit(c, { ...op, operationId });
            return { count, replayed: false };
          },
          { permissions },
        ),
      );
    });
  }
  return r;
}
