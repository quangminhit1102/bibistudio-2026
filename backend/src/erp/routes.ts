import { Router, json } from "express";
import type { AuthService } from "../auth/service";
import type { AuthConfig } from "../config";
import { authenticate, requirePermission } from "../authorization/middleware";
import { requireBrowserOrigin } from "../http/security";
import type { EngineContext } from "./contracts";
import { withErpRead } from "./read/context";
import { views, workspace, changePrice } from "./workspace";
export function erpRoutes(ctx: EngineContext, auth: AuthService, config: AuthConfig) {
  const r = Router();
  for (const page of Object.keys(views) as (keyof typeof views)[]) {
    r.get(
      "/erp/" + page,
      authenticate(auth),
      ...views[page].map((p) => requirePermission(p)),
      async (req, res) => {
        res
          .set("Cache-Control", "no-store")
          .json(
            await withErpRead(ctx, req.auth!, config.jwtSecret, (c) =>
              workspace(c, page, req.query),
            ),
          );
      },
    );
  }
  r.post(
    "/erp/prices",
    authenticate(auth),
    requirePermission("pricing.update"),
    ...views.prices.map((p) => requirePermission(p)),
    requireBrowserOrigin(config),
    json({ limit: "8kb" }),
    async (req, res) => {
      res.json(await changePrice(ctx, req.auth!, req.body));
    },
  );
  return r;
}
