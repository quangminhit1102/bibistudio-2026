import { z } from "zod";
import { businessSettings, setVat } from "./settings";
import { excelRoutes } from "./excel-jobs/routes";
import { directDelete } from "./direct-delete";
import { changeRecords, trashList } from "./deletion";
import type { RowDataPacket } from "mysql2/promise";
import { withErpWrite, requireErpTransaction } from "./transaction";
import { recoveryRequest } from "./sales/contracts";
import { validate } from "../http/validation";
import { reportRoutes } from "./reports/routes";
import { sheetRoutes } from "./sheet-import/routes";
import { inventoryRoutes } from "./inventory/routes";
import { salesRoutes } from "./sales/routes";
import { Router, json } from "express";
import type { AuthService } from "../auth/service";
import type { AuthConfig } from "../config";
import { authenticate, requirePermission } from "../authorization/middleware";
import { requireBrowserOrigin } from "../http/security";
import { customerDetail } from "./customers/read";
import { parseIntent } from "./customers/contracts";
import { previewCustomer } from "./customers/preview";
import { saveCustomer } from "./customers/write";
import { saveItem } from "./items/write";
import { customerTab, tabGrants, type Tab } from "./customers/tabs";
import type { BusinessId, EngineContext } from "./contracts";
import { readScope, withErpRead } from "./read/context";
import { priceLookup } from "./price-lookup";
import { views, workspace, changePrice, priceHistory } from "./workspace";
import { erpReady } from "../content/capability";
import { hasPermission } from "../authorization/permissions";
import { ApiError } from "../http/errors";

const customerEditorLimit = "64kb";

export function erpRoutes(ctx: EngineContext, auth: AuthService, config: AuthConfig, company = "") {
  const r = Router();
  r.get(
    "/erp/settings",
    authenticate(auth),
    requirePermission("settings.view"),
    async (req, res) => {
      res
        .set("Cache-Control", "no-store")
        .json(await withErpRead(ctx, req.auth!, config.jwtSecret, businessSettings));
    },
  );
  r.post(
    "/erp/settings",
    authenticate(auth),
    requirePermission("settings.update"),
    requireBrowserOrigin(config),
    json({ limit: "2kb", strict: true }),
    async (req, res) => {
      const v = validate(
        z.strictObject({ rate: z.int().min(0).max(100), revision: z.int().nonnegative() }),
        req.body,
      );
      res.json(
        await withErpWrite(ctx, req.auth!, "settings.update", (c) => setVat(c, v), {
          permissions: ["settings.view"],
        }),
      );
    },
  );
  r.post(
    "/erp/records/direct",
    authenticate(auth),
    requireBrowserOrigin(config),
    json({ limit: "16kb", strict: true }),
    async (req, res) => {
      res
        .set("Cache-Control", "no-store")
        .json(await directDelete(ctx, req.auth!, config.jwtSecret, req.body));
    },
  );
  r.post(
    "/erp/records/change",
    authenticate(auth),
    requireBrowserOrigin(config),
    json({ limit: "16kb", strict: true }),
    async (req, res) => {
      res
        .set("Cache-Control", "no-store")
        .json(await changeRecords(ctx, req.auth!, config.jwtSecret, req.body));
    },
  );
  r.post(
    "/erp/records/trash",
    authenticate(auth),
    requireBrowserOrigin(config),
    json({ limit: "16kb", strict: true }),
    async (req, res) => {
      res.set("Cache-Control", "no-store").json(await trashList(ctx, req.auth!, req.body));
    },
  );
  for (const kind of ["items", "prices"] as const) {
    const grants = views[kind];
    r.post(
      "/erp/" + kind + "/reconcile",
      authenticate(auth),
      requireBrowserOrigin(config),
      ...grants.map((p) => requirePermission(p)),
      async (req, res) => {
        const { key } = validate(recoveryRequest, req.body);
        res.set("Cache-Control", "private, no-store");
        res.json(
          await withErpWrite(
            ctx,
            req.auth!,
            grants[0],
            async (c) => {
              const { actorId } = await requireErpTransaction(c);
              const [[row]] = await c.execute<RowDataPacket[]>(
                "SELECT action FROM erp_operations WHERE actor_identity=? AND client_key=? AND state=1 FOR UPDATE",
                [actorId, key],
              );
              return {
                saved:
                  !!row && row.action.startsWith(kind === "items" ? "sales_items." : "pricing."),
              };
            },
            { permissions: grants.slice(1) },
          ),
        );
      },
    );
  }
  r.use("/erp/excel-jobs", excelRoutes(ctx, auth, config, company));
  r.use("/erp/sheet-import", sheetRoutes(ctx, auth, config, company));
  r.use("/erp", reportRoutes(ctx, auth, config));
  r.use("/erp", inventoryRoutes(ctx, auth, config));
  r.use("/erp/sales-orders", salesRoutes(ctx, auth, config, company));
  r.get("/erp/availability", authenticate(auth), async (req, res) => {
    res.set("Cache-Control", "no-store");
    const allowed =
      hasPermission(req.auth!.principal, "stock.view") ||
      hasPermission(req.auth!.principal, "reports.view") ||
      hasPermission(req.auth!.principal, "imports.reconcile") ||
      hasPermission(req.auth!.principal, "sales.view") ||
      Object.values(views).some((codes) =>
        codes.every((code) => hasPermission(req.auth!.principal, code)),
      );
    const site = req.query.site === "1";
    const cutover = (allowed || site) && (await erpReady(ctx.pool, ctx.contentCapability));
    res.json({ ready: allowed && cutover, ...(site ? { cutover } : {}) });
  });
  r.use("/erp/customers", (_req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    next();
  });
  for (const page of Object.keys(views) as (keyof typeof views)[]) {
    r.get(
      "/erp/" + page,
      authenticate(auth),
      ...views[page].map((p) => requirePermission(p)),
      async (req, res) => {
        if (page !== "customers") res.set("Cache-Control", "no-store");
        res.json(
          await withErpRead(ctx, req.auth!, config.jwtSecret, (c) => workspace(c, page, req.query)),
        );
      },
    );
  }
  r.get(
    "/erp/customers/:id",
    authenticate(auth),
    requirePermission("customers.view"),
    async (req, res) => {
      res.json(
        await withErpRead(ctx, req.auth!, config.jwtSecret, (c) =>
          customerDetail(c, req.params.id as BusinessId),
        ),
      );
    },
  );
  for (const tab of Object.keys(tabGrants) as Tab[]) {
    r.get(
      "/erp/customers/:id/" + tab,
      authenticate(auth),
      requirePermission("customers.view"),
      ...tabGrants[tab].map((p) => requirePermission(p)),
      async (req, res) => {
        res.json(
          await withErpRead(ctx, req.auth!, config.jwtSecret, (c) =>
            customerTab(c, req.params.id as BusinessId, tab, req.query, ctx.clock.now()),
          ),
        );
      },
    );
  }
  r.post(
    "/erp/items",
    authenticate(auth),
    requirePermission("sales_items.view"),
    requireBrowserOrigin(config),
    async (req, res) => {
      res.set("Cache-Control", "private, no-store");
      res.json(await saveItem(ctx, req.auth!, req.body));
    },
  );
  r.post(
    "/erp/customers/preview",
    authenticate(auth),
    requirePermission("customers.view"),
    requireBrowserOrigin(config),
    json({ limit: customerEditorLimit, strict: true }),
    async (req, res) => {
      const intent = parseIntent(req.body);
      res.json(
        await withErpRead(ctx, req.auth!, config.jwtSecret, (c) => {
          const { principal } = readScope(c, "customers.view");
          return previewCustomer(c, { ...req.auth!, principal }, intent, config.jwtSecret);
        }),
      );
    },
  );
  for (const action of [
    "create",
    "update",
    "deactivate",
    "activate",
    "delete",
    "restore",
  ] as const) {
    const create = action === "create";
    const method = action === "update" ? "patch" : "post";
    const path = create ? "" : action === "update" ? "/:id" : "/:id/" + action;
    r[method](
      "/erp/customers" + path,
      authenticate(auth),
      requirePermission("customers.view"),
      requirePermission("customers." + action),
      requireBrowserOrigin(config),
      json({ limit: create || action === "update" ? customerEditorLimit : "32kb", strict: true }),
      async (req, res) => {
        const intent = req.body?.intent;
        if (
          intent?.action !== action ||
          (!create &&
            (typeof intent.id !== "string" ||
              intent.id.toLowerCase() !== String(req.params.id).toLowerCase()))
        )
          throw new ApiError(400, "INVALID_CUSTOMER_ACTION", "Thao tác không hợp lệ.");
        res
          .status(create ? 201 : 200)
          .json(await saveCustomer(ctx, req.auth!, req.body, config.jwtSecret));
      },
    );
  }
  r.get(
    "/erp/prices/history",
    authenticate(auth),
    ...views.prices.map((p) => requirePermission(p)),
    requirePermission("pricing.history"),
    async (req, res) => {
      res.set("Cache-Control", "private, no-store");
      res.json(
        await withErpRead(ctx, req.auth!, config.jwtSecret, (c) => priceHistory(c, req.query)),
      );
    },
  );
  r.post(
    "/erp/prices/lookup",
    authenticate(auth),
    requirePermission("pricing.update"),
    ...views.prices.map((p) => requirePermission(p)),
    requireBrowserOrigin(config),
    json({ limit: "256kb" }),
    async (req, res) => {
      res.set("Cache-Control", "private, no-store");
      res.json(
        await withErpRead(ctx, req.auth!, config.jwtSecret, (c) => priceLookup(c, req.body)),
      );
    },
  );
  r.post(
    "/erp/prices",
    authenticate(auth),
    requirePermission("pricing.update"),
    ...views.prices.map((p) => requirePermission(p)),
    requireBrowserOrigin(config),
    json({ limit: "256kb" }),
    async (req, res) => {
      res.json(await changePrice(ctx, req.auth!, req.body));
    },
  );
  return r;
}
