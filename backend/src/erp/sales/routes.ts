import type { RowDataPacket } from "mysql2/promise";
import { Router, json } from "express";
import type { AuthService } from "../../auth/service";
import type { AuthConfig } from "../../config";
import { authenticate, requirePermission } from "../../authorization/middleware";
import { requireBrowserOrigin } from "../../http/security";
import { validate } from "../../http/validation";
import type { EngineContext } from "../contracts";
import { readScope, withErpRead } from "../read/context";
import { withErpWrite } from "../transaction";
import { filterDigest } from "../read/context";
import type { BusinessId } from "../contracts";
import { reconcileSale, applySaleInTransaction, salePermission } from "../transitions";
import { statusBatch, command, id, recoveryRequest, quoteRequest, versionQuery } from "./contracts";
import { customers, items, quotes, sign, marks } from "./quotes";
import { list, detail } from "./read";
import { prepare, save } from "./prepare";

export function salesRoutes(
  ctx: EngineContext,
  auth: AuthService,
  config: AuthConfig,
  company: string,
) {
  const r = Router();
  r.use(
    (_req, res, next) => {
      res.set("Cache-Control", "private, no-store");
      next();
    },
    authenticate(auth),
    requirePermission("sales.view"),
  );
  const body = [requireBrowserOrigin(config), json({ limit: "2mb", strict: true })];
  for (const kind of ["customers", "customer-options", "items", "orders", "history"] as const) {
    const path = kind === "orders" ? "/" : kind === "history" ? "/:id/versions" : "/" + kind;
    r.get(path, async (req, res) => {
      res.json(
        await withErpRead(ctx, req.auth!, config.jwtSecret, (c) =>
          list(c, req.query, kind, kind === "history" ? validate(id, req.params.id) : undefined),
        ),
      );
    });
  }
  for (const print of [false, true])
    r.get(print ? "/:id/print" : "/:id", async (req, res) => {
      const revision =
        print || Object.keys(req.query).length
          ? validate(versionQuery, req.query).revision
          : undefined;
      res.json(
        await withErpRead(ctx, req.auth!, config.jwtSecret, (c) =>
          detail(c, validate(id, req.params.id), revision, print),
        ),
      );
    });
  r.post("/reconcile", ...body, async (req, res) => {
    const { key } = validate(recoveryRequest, req.body);
    res.json(await reconcileSale(ctx, req.auth!, key));
  });
  r.post("/quotes", ...body, async (req, res) => {
    const { customerId, itemIds } = validate(quoteRequest, req.body);
    res.json(
      await withErpRead(ctx, req.auth!, config.jwtSecret, async (c) => {
        const { principal } = readScope(c, "sales.view");
        const customer = (await customers(c, [customerId], false)).get(customerId);
        const catalog = await items(c, [...new Set(itemIds)], false);
        const prices = await quotes(
          c,
          customer!,
          itemIds.map((i) => catalog.get(i)!),
        );
        const [balances] = await c.execute<RowDataPacket[]>(
          `SELECT s.public_id,b.on_hand FROM sales_items s JOIN erp_stock_balances b ON b.sales_item_id=s.id JOIN erp_aggregate_control a ON a.id=1 AND a.active_generation_id=b.generation_id WHERE s.public_id IN (${marks(itemIds)})`,
          itemIds,
        );
        const stock = new Map(balances.map((r) => [r.public_id, String(r.on_hand)]));
        return {
          rows: prices.map((q) => ({
            onHand: stock.get(q.itemId) ?? "0",
            ...q,
            token:
              q.source === "manual"
                ? undefined
                : sign({ secret: config.jwtSecret, actor: principal.id }, q),
          })),
        };
      }),
    );
  });
  for (const preview of [true, false]) {
    r.post(preview ? "/batch/preview" : "/batch", ...body, async (req, res) => {
      const batch = validate(statusBatch, req.body);
      const settings = { secret: config.jwtSecret, actor: req.auth!.principal.id, company };
      const commands = batch.rows.map((row) =>
        validate(command, {
          ...row,
          action: batch.action,
          reason: batch.reason,
          allowNegative: !!row.negativeReview,
        }),
      );
      if (preview) {
        res.json(
          await withErpRead(ctx, req.auth!, config.jwtSecret, async (c) => {
            // Later orders must see the remaining stock after earlier orders in this selection.
            const projected = new Map<string, bigint>();
            const rows = [];
            for (const cmd of commands) {
              const { preview: data } = await prepare(c, cmd, settings, false, projected);
              rows.push({
                negativeReview: data.negativeReview,
                status: data.status,
                visible: data.visible,
                stock: data.stock
                  .filter((s) => s.requiresOverride)
                  .map(({ name, shortage }) => ({ name, shortage })),
              });
            }
            return { rows };
          }),
        );
        return;
      }
      // Bind every replay key to the entire ordered batch. One failed transition rolls back all.
      const payloadHash = filterDigest(["sale-status/v1", batch]);
      res.json(
        await withErpWrite(
          ctx,
          req.auth!,
          salePermission(batch.action),
          async (c) => {
            for (const [index, cmd] of commands.entries()) {
              const row = batch.rows[index];
              await applySaleInTransaction(
                c,
                {
                  kind: "sale",
                  action: batch.action,
                  key: row.key,
                  documentId: row.id as BusinessId,
                  expectedRevision: row.revision,
                  payloadHash,
                  reason: batch.reason,
                },
                (tx) => prepare(tx, cmd, settings, true),
              );
            }
            return { count: commands.length };
          },
          { shared: true, permissions: ["sales.view"] },
        ),
      );
    });
  }
  for (const preview of [false, true])
    r.post(preview ? "/preview" : "/", ...body, async (req, res) => {
      const cmd = validate(command, req.body);
      const settings = { secret: config.jwtSecret, actor: req.auth!.principal.id, company };
      if (preview)
        res.json(
          await withErpRead(ctx, req.auth!, config.jwtSecret, async (c) => {
            if (req.query.print === "1") readScope(c, "sales.print");
            return (await prepare(c, cmd, settings, false)).preview;
          }),
        );
      else res.json(await save(ctx, req.auth!, cmd, settings));
    });
  return r;
}
