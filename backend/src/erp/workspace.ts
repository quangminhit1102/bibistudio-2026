import { randomUUID } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { z } from "zod/v4";
import type { AuthPrincipal } from "../auth/service";
import { parseNativePrice } from "./decimal";
import { validate } from "../http/validation";
import type { BusinessId, EngineContext } from "./contracts";
import { readScope, filterDigest, staleRead } from "./read/context";
import { normalizeSearchName, setPrice } from "./pricing";
import { listCustomers } from "./customers/read";
import { listItems } from "./items/read";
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
  if (page === "items")
    return { ...(await listItems(c, raw)), customers: [], moreCustomers: false };
  if (page === "customers")
    return { ...(await listCustomers(c, raw)), items: [], moreItems: false };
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
  const customerLimit = 10;
  const customers = await rows(
    `SELECT id,code,name FROM customers
WHERE ${erpCustomerScope("customers", false)} AND CONCAT_WS(' ',code,name) LIKE ? ESCAPE '=' ${stateSql("active=1")} ORDER BY code,id LIMIT ${customerLimit + 1} OFFSET ${column}`,
    [pattern(customer)],
  );
  const items = await rows(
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
          `SELECT c.id customerId,s.public_id itemId,CAST(p.generation AS CHAR) generation,v.price FROM price_cells p JOIN customers c ON c.id=p.customer_id JOIN sales_items s ON s.id=p.sales_item_id LEFT JOIN customer_prices v ON v.customer_id=p.customer_id AND v.sales_item_id=p.sales_item_id WHERE p.customer_id IN (${ids.map(() => "?")}) AND s.public_id IN (${skus.map(() => "?")})`,
          [...ids, ...skus],
        )
      : [];
  return { ...result, cells };
}

const historyQuery = z.strictObject({ itemId: z.guid(), customerId: z.guid().optional(), offset });
export async function priceHistory(c: PoolConnection, raw: unknown) {
  for (const p of [...views.prices, "pricing.history"]) readScope(c, p);
  const { itemId, customerId, offset: start } = validate(historyQuery, raw);
  const sql = customerId
    ? `
    SELECT s.name,s.barcode,s.code skuCode,c.code,c.name customerName,h.before_price beforePrice,
      h.after_price afterPrice,CASE WHEN o.action='imports.publish' OR (h.operation_id IS NULL AND h.reason LIKE 'excel-origin:%')
      THEN 'Nhập từ Excel' ELSE h.reason END reason,h.created_at created,u.display_name actor
    FROM customer_price_versions h JOIN sales_items s ON s.id=h.sales_item_id
    JOIN customers c ON c.id=h.customer_id LEFT JOIN users u ON u.id=h.actor_id
    LEFT JOIN erp_operations o ON o.id=h.operation_id
    WHERE s.public_id=? AND c.id=? AND ${erpCustomerScope("c", false)}
    ORDER BY h.created_at DESC,h.generation DESC`
    : `
    SELECT s.name,s.barcode,s.code skuCode,NULL code,NULL customerName,
      JSON_UNQUOTE(JSON_EXTRACT(h.before_snapshot,'$.defaultPrice')) beforePrice,
      JSON_UNQUOTE(JSON_EXTRACT(h.after_snapshot,'$.defaultPrice')) afterPrice,
      CASE WHEN h.reason LIKE 'excel-origin:%' AND NOT EXISTS (
        SELECT 1 FROM erp_operations o WHERE o.target_identity=h.entity_identity
        AND o.action='pricing.default' AND o.state=1 AND o.to_revision=JSON_UNQUOTE(JSON_EXTRACT(h.after_snapshot,'$.defaultRevision'))
      ) THEN 'Nhập từ Excel' ELSE h.reason END reason,h.created_at created,u.display_name actor
    FROM erp_master_versions h JOIN sales_items s ON s.id=h.sales_item_id LEFT JOIN users u ON u.id=h.actor_id
    WHERE s.public_id=? AND h.entity_type=1 AND JSON_EXTRACT(h.before_snapshot,'$.defaultPrice') IS NOT NULL
      AND JSON_EXTRACT(h.after_snapshot,'$.defaultPrice') IS NOT NULL
    ORDER BY h.created_at DESC,h.id DESC`;
  const [rows] = await c.execute<RowDataPacket[]>(
    sql + ` LIMIT 51 OFFSET ${start}`,
    customerId ? [itemId, customerId] : [itemId],
  );
  return { history: rows.slice(0, 50), more: rows.length > 50 };
}

const fields = {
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
  price: z.string().regex(/^(0|[1-9][0-9]{0,9})(?:\.[0-9]{1,4})?$/),
};
const reset = (price: string) => /^0(?:\.0+)?$/.test(price);
function validCell(x: z.infer<typeof rawCell>) {
  return x.customerId !== null
    ? !reset(x.price) || x.generation > 0
    : !reset(x.price) && x.generation === 0;
}
const rawCell = z.strictObject(fields);
const key = z.uuid(),
  reason = z.string().trim().min(1).max(1000);
const change = z.union([
  z.strictObject({ key, ...fields, reason }).refine(validCell),
  z
    .strictObject({ key, reason, changes: z.array(rawCell.refine(validCell)).min(1).max(50) })
    .refine(
      ({ changes }) =>
        new Set(changes.map((x) => (x.itemId + ":" + x.customerId).toLowerCase())).size ===
        changes.length,
    ),
]);

export async function changePrice(ctx: EngineContext, actor: AuthPrincipal, raw: unknown) {
  const input = validate(change, raw);
  const { key, reason } = input;
  const payloadHash = filterDigest(input);
  const cells = "changes" in input ? input.changes : [input];
  const entries = cells.map((cell, index) => {
    const { customerId, itemId, defaultRevision, generation } = cell;
    const fromRevision = customerId ? generation : defaultRevision;
    const price = reset(cell.price) ? "0" : cell.price;
    if (price !== "0") parseNativePrice(price);
    // Each version needs its own operation for Excel reconciliation. The first
    // key binds the whole transaction, including order, reason and all revisions.
    const op = {
      action: customerId ? "pricing.customer" : "pricing.default",
      targetId: itemId as BusinessId,
      key: index === 0 ? key : key + ":" + index,
      payloadHash,
      fromRevision,
      toRevision: fromRevision + 1,
    };
    return { ...cell, price, op };
  });
  return withErpWrite(
    ctx,
    actor,
    "pricing.update",
    async (c) => {
      const { actorId } = await requireErpTransaction(c);
      const previous = await findOperation(c, actorId, key, payloadHash, entries[0].op);
      if (previous) return previous.result;
      const ids = [...new Set(entries.map((x) => x.itemId))];
      const [locked] = await c.execute<RowDataPacket[]>(
        `SELECT CAST(id AS CHAR) internalId,public_id id,name,code,barcode,unit,default_price defaultPrice,CAST(default_revision AS CHAR) defaultRevision,CAST(revision AS CHAR) revision FROM sales_items WHERE public_id IN (${ids.map(() => "?")}) AND active=1 AND archived_at IS NULL AND deleted_at IS NULL ORDER BY id FOR UPDATE`,
        ids,
      );
      const skus = new Map(locked.map((s) => [s.id, s]));
      const result =
        "changes" in input ? { count: entries.length } : { revision: entries[0].op.toRevision };
      await c.query("UPDATE erp_aggregate_control SET data_revision=data_revision+1 WHERE id=1");
      for (const { itemId, customerId, price, generation, defaultRevision, op } of entries) {
        const sku = skus.get(itemId);
        if (!sku || sku.defaultRevision !== String(defaultRevision)) throw staleRead();
        if (customerId) {
          const [[customer]] = await c.execute<RowDataPacket[]>(
            `SELECT id,code_provenance,active,deleted_at FROM customers WHERE id=? AND ${erpCustomerScope("customers", false)} LOCK IN SHARE MODE`,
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
            { customerId: customer.id as BusinessId, salesItemId: sku.internalId },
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
      }
      return result;
    },
    { permissions: views.prices },
  );
}
