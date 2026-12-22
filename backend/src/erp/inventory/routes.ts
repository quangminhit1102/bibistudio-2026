import { Router, json } from "express";
import type { AuthService } from "../../auth/service";
import type { AuthConfig } from "../../config";
import { authenticate, requirePermission } from "../../authorization/middleware";
import { requireBrowserOrigin } from "../../http/security";
import { validate } from "../../http/validation";
import type { EngineContext } from "../contracts";
import { withErpRead } from "../read/context";
import { id, retryKey, save } from "./write";
import { inventory, ledger, documents, detail, lookupOperation } from "./read";

export function inventoryRoutes(ctx: EngineContext, auth: AuthService, config: AuthConfig) {
  const r = Router();
  r.use(
    ["/stock", "/stock-movements", "/stock-receipts", "/stock-adjustments"],
    (_req, res, next) => {
      res.set("Cache-Control", "private, no-store");
      next();
    },
    authenticate(auth),
    requirePermission("stock.view"),
  );
  r.get("/stock/operations/:key", async (req, res) => {
    res.json(
      await withErpRead(ctx, req.auth!, config.jwtSecret, (c) =>
        lookupOperation(c, validate(retryKey, req.params.key), ctx.clock.now()),
      ),
    );
  });
  r.get("/stock", async (req, res) => {
    res.json(await withErpRead(ctx, req.auth!, config.jwtSecret, (c) => inventory(c, req.query)));
  });
  r.get("/stock-movements", async (req, res) => {
    res.json(await withErpRead(ctx, req.auth!, config.jwtSecret, (c) => ledger(c, req.query)));
  });
  for (const kind of ["receipt", "adjustment"] as const) {
    const path = "/stock-" + kind + "s";
    r.get(path, async (req, res) => {
      res.json(
        await withErpRead(ctx, req.auth!, config.jwtSecret, (c) => documents(c, req.query, kind)),
      );
    });
    r.get(path + "/:id/versions", async (req, res) => {
      res.json(
        await withErpRead(ctx, req.auth!, config.jwtSecret, (c) =>
          documents(c, req.query, kind, validate(id, req.params.id)),
        ),
      );
    });
    r.get(path + "/:id", async (req, res) => {
      res.json(
        await withErpRead(ctx, req.auth!, config.jwtSecret, (c) =>
          detail(c, req.query, kind, validate(id, req.params.id)),
        ),
      );
    });
    r.post(
      path,
      requireBrowserOrigin(config),
      json({ limit: "256kb", strict: true }),
      async (req, res) => {
        res.json(await save(ctx, req.auth!, config.jwtSecret, req.body, kind === "receipt"));
      },
    );
  }
  return r;
}
