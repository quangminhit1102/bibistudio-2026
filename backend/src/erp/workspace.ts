import { randomUUID } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { z } from "zod/v4";
import type { AuthPrincipal } from "../auth/service";
import { validate } from "../http/validation";
import type { BusinessId, EngineContext } from "./contracts";
import { readScope, filterDigest, staleRead } from "./read/context";
import { normalizeSearchName, setPrice } from "./pricing";
import { erpCustomerScope, isSelectableCustomer } from "./customers/scope";
import {
  withErpWrite,
  requireErpTransaction,
  findOperation,
  commitOperation,
  writeErpAudit,
} from "./transaction";

export const views = {
  customers: ["customers.view"],
  items: ["sales_items.view"],
  prices: ["pricing.view", "customers.view", "sales_items.view"],
};
const offset = z.coerce.number().int().min(0).max(10000000).default(0);
const query = z.strictObject({
  row: offset,
  column: offset,
  q: z.string().max(100).default(""),
  customer: z.string().max(100).default(""),
  status: z.enum(["all", "active", "hidden"]).default("all"),
});
const pattern = (s: string) => "%" + s.replace(/[=%_]/g, "=$&") + "%";
export async function workspace(c: PoolConnection, page: keyof typeof views, raw: unknown) {
  for (const permission of views[page]) readScope(c, permission);
  const { row, column, q, customer, status } = validate(query, raw);
  const matrix = page === "prices";
  const state = matrix ? "active" : status;
  const stateSql = (active: string) =>
    state === "all"
      ? ""
      : state === "active"
        ? " AND (" + active + ")"
        : " AND NOT (" + active + ")";
  const rows = async (sql: string, args: string[] = []) =>
    (await c.execute<RowDataPacket[]>(sql, args))[0];
  const customerLimit = matrix ? 10 : 50;
  const customers =
    page === "items"
      ? []
      : await rows(
          `SELECT id,code,name${matrix ? "" : ",address,phone,email,representative,vat_enabled vat,active,deleted_at deleted,revision"} FROM customers
WHERE ${erpCustomerScope("customers", false)} AND CONCAT_WS(' ',code,name${matrix ? "" : ",address,phone"}) LIKE ? ESCAPE '=' ${stateSql("active=1")} ORDER BY code,id LIMIT ${customerLimit + 1} OFFSET ${matrix ? column : row}`,
          [pattern(matrix ? customer : q)],
        );
  const items =
    page === "customers"
      ? []
      : await rows(
          `SELECT public_id id,code,name,barcode,unit,default_price defaultPrice,CAST(default_revision AS CHAR) defaultRevision,active,archived_at archived,deleted_at deleted,CAST(revision AS CHAR) revision FROM sales_items
WHERE (CONCAT_WS(' ',code,name,barcode) LIKE ? ESCAPE '=' OR name_search LIKE ? ESCAPE '=') ${stateSql("active=1 AND archived_at IS NULL AND deleted_at IS NULL")} ORDER BY name_search,id LIMIT 51 OFFSET ${row}`,
          [pattern(q), pattern(normalizeSearchName(q))],
        );
  const result = {
    moreCustomers: customers.length > customerLimit,
    moreItems: items.length > 50,
    customers: customers.slice(0, customerLimit),
    items: items.slice(0, 50),
  };
  if (!matrix) return result;
  const ids = result.customers.map((x) => x.id),
    skus = result.items.map((x) => x.id);
  const cells =
    ids.length && skus.length
      ? await rows(
          `SELECT p.customer_id customerId,s.public_id itemId,CAST(p.generation AS CHAR) generation,v.price FROM price_cells p JOIN sales_items s ON s.id=p.sales_item_id LEFT JOIN customer_prices v ON v.customer_id=p.customer_id AND v.sales_item_id=p.sales_item_id WHERE p.customer_id IN (${ids.map(() => "?")}) AND s.public_id IN (${skus.map(() => "?")})`,
          [...ids, ...skus],
        )
      : [];
  const history =
    await rows(`SELECT s.name,s.barcode,c.code,h.before_price beforePrice,h.after_price afterPrice,h.reason,h.created_at created FROM customer_price_versions h JOIN sales_items s ON s.id=h.sales_item_id JOIN customers c ON c.id=h.customer_id WHERE ${erpCustomerScope("c", false)}
UNION ALL SELECT s.name,s.barcode,NULL,JSON_UNQUOTE(JSON_EXTRACT(h.before_snapshot,'$.defaultPrice')),JSON_UNQUOTE(JSON_EXTRACT(h.after_snapshot,'$.defaultPrice')),h.reason,h.created_at FROM erp_master_versions h JOIN sales_items s ON s.id=h.sales_item_id WHERE h.before_snapshot IS NOT NULL AND JSON_EXTRACT(h.after_snapshot,'$.defaultPrice') IS NOT NULL ORDER BY created DESC LIMIT 50`);
  return { ...result, cells, history };
}

const change = z
  .strictObject({
    key: z.uuid(),
    itemId: z.guid(),
    customerId: z.guid().nullable(),
    defaultRevision: z
      .number()
      .int()
      .positive()
      .max(Number.MAX_SAFE_INTEGER - 1),
    generation: z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER - 1),
    price: z
      .string()
      .regex(/^(0|[1-9][0-9]{0,9})$/)
      .refine((x) => Number(x) <= 1000000000),
    reason: z.string().trim().min(1).max(1000),
  })
  .refine((x) =>
    x.customerId !== null
      ? x.price !== "0" || x.generation > 0
      : x.price !== "0" && x.generation === 0,
  );
export async function changePrice(ctx: EngineContext, actor: AuthPrincipal, raw: unknown) {
  const input = validate(change, raw);
  const { customerId, itemId, defaultRevision, generation, key, reason, price } = input;
  const fromRevision = customerId ? generation : defaultRevision;
  const op = {
    action: customerId ? "pricing.customer" : "pricing.default",
    targetId: itemId as BusinessId,
    key,
    payloadHash: filterDigest(input),
    fromRevision,
    toRevision: fromRevision + 1,
  };
  return withErpWrite(
    ctx,
    actor,
    "pricing.update",
    async (c) => {
      const { actorId } = await requireErpTransaction(c);
      const previous = await findOperation(c, actorId, key, op.payloadHash, op);
      if (previous) return previous.result;
      const [[sku]] = await c.execute<RowDataPacket[]>(
        "SELECT CAST(id AS CHAR) internalId,public_id id,name,code,barcode,unit,default_price defaultPrice,CAST(default_revision AS CHAR) defaultRevision,CAST(revision AS CHAR) revision FROM sales_items WHERE public_id=? AND active=1 AND archived_at IS NULL AND deleted_at IS NULL FOR UPDATE",
        [itemId],
      );
      if (!sku || sku.defaultRevision !== String(defaultRevision)) throw staleRead();
      const result = { revision: op.toRevision };
      if (customerId) {
        const [[customer]] = await c.execute<RowDataPacket[]>(
          `SELECT code_provenance,active,deleted_at FROM customers WHERE id=? AND ${erpCustomerScope("customers", false)} LOCK IN SHARE MODE`,
          [customerId],
        );
        if (!customer || !isSelectableCustomer(customer)) throw staleRead();
        if (price === "0") {
          const [current] = await c.execute<RowDataPacket[]>(
            "SELECT price FROM customer_prices WHERE customer_id=? AND sales_item_id=? FOR UPDATE",
            [customerId, sku.internalId],
          );
          if (!current.length) throw staleRead();
        }
        await setPrice(
          c,
          { customerId: customerId as BusinessId, salesItemId: sku.internalId },
          price === "0" ? null : price,
          generation,
        );
      } else {
        await c.execute(
          "UPDATE sales_items SET default_price=?,default_revision=default_revision+1,revision=revision+1,updated_at=NOW(3) WHERE id=?",
          [price, sku.internalId],
        );
        const { internalId, ...before } = sku;
        const revision = String(BigInt(sku.revision) + 1n);
        await c.execute(
          "INSERT INTO erp_master_versions(public_id,entity_type,entity_identity,sales_item_id,revision,before_snapshot,after_snapshot,actor_id,reason) VALUES(?,1,?,?,?,?,?,?,?)",
          [
            randomUUID(),
            itemId,
            internalId,
            revision,
            JSON.stringify(before),
            JSON.stringify({
              ...before,
              revision,
              defaultPrice: price,
              defaultRevision: String(op.toRevision),
            }),
            actorId,
            reason,
          ],
        );
      }
      const operationId = await commitOperation(c, { ...op, actorId, result });
      await c.query("UPDATE erp_aggregate_control SET data_revision=data_revision+1 WHERE id=1");
      await c.execute(
        "UPDATE erp_operations SET reason=?,data_revision=(SELECT data_revision FROM erp_aggregate_control WHERE id=1) WHERE public_id=?",
        [reason, operationId],
      );
      if (customerId)
        await c.execute(
          "UPDATE customer_price_versions SET actor_id=?,reason=?,operation_id=(SELECT id FROM erp_operations WHERE public_id=?) WHERE customer_id=? AND sales_item_id=? AND generation=?",
          [actorId, reason, operationId, customerId, sku.internalId, op.toRevision],
        );
      await writeErpAudit(c, { ...op, actorId, operationId });
      return result;
    },
    { permissions: views.prices },
  );
}
