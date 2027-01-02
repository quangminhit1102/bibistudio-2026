import { codeSort } from "./code-sort";
import { writeCustomerPrices } from "./excel-jobs/bulk-prices";
import { ApiError } from "../http/errors";
import { randomUUID } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { z } from "zod/v4";
import type { AuthPrincipal } from "../auth/service";
import { parseNativePrice } from "./decimal";
import { validate } from "../http/validation";
import type { BusinessId, EngineContext } from "./contracts";
import { readScope, filterDigest } from "./read/context";
import { manualJoin, normalizeSearchName, setPrice } from "./pricing";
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
  size: z.enum(["10", "20", "50"]).default("50"),
  kind: z.enum(["", "individual", "company", "bookstore"]).default(""),
  sort: z.enum(["name", "code", "defaultPrice", "barcode"]).default("name"),
  desc: z.literal("1").optional(),
  export: z.literal("1").optional(),
  focus: z.enum(["customer", "item"]).optional(),
  selected: z.guid().optional(),
  only: z.union([z.literal("first"), z.guid()]).optional(),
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
  const {
    row,
    column,
    q,
    customer,
    status,
    size,
    kind,
    sort,
    desc,
    export: csv,
    focus,
    selected,
    only,
  } = validate(query, raw);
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
  const revision = matrix && csv ? readScope(c, "pricing.export").revision : undefined;
  const limit = focus === "item" ? 1 : Number(size);
  const order = {
    name: "name_search",
    code: codeSort("SP"),
    defaultPrice: "default_price",
    barcode: "barcode",
  }[sort];
  let customerFilter = `WHERE ${erpCustomerScope("customers", false)} AND LOWER(CONCAT_WS(' ',code,name)) LIKE LOWER(?) ESCAPE '=' ${stateSql("active=1")} ${kind ? "AND kind=?" : ""}`;
  const customerArgs = [pattern(customer), ...(kind ? [kind] : [])];
  let itemFilter = `WHERE (legacy_identity IS NULL OR legacy_identity NOT LIKE 'history:%') AND (LOWER(CONCAT_WS(' ',code,name,barcode)) LIKE LOWER(?) ESCAPE '=' OR name_search LIKE ? ESCAPE '=') ${stateSql("active=1 AND archived_at IS NULL AND deleted_at IS NULL")}`;
  const itemArgs = [pattern(q), pattern(normalizeSearchName(q))];
  // Selectors need labels only. Never fetch the entire price matrix for a single axis.
  const choices =
    focus && !row && !column
      ? await rows(
          focus === "customer"
            ? `SELECT id,code,name FROM customers ${customerFilter} ORDER BY ${codeSort("KH")},id LIMIT 1001`
            : `SELECT public_id id,code,name,barcode FROM sales_items ${itemFilter} ORDER BY ${order} ${desc ? "DESC" : "ASC"},id LIMIT 1001`,
          focus === "customer" ? customerArgs : itemArgs,
        )
      : undefined;
  if (focus === "customer" && selected) {
    customerFilter += " AND id=?";
    customerArgs.push(selected);
  }
  if (focus === "item" && selected) {
    itemFilter += " AND public_id=?";
    itemArgs.push(selected);
  }
  const customerLimit = focus === "customer" ? 1 : focus === "item" ? 50 : 10;
  const customers = await rows(
    `SELECT id,code,name,kind,IF(vat_enabled,vat_rate+0e0,0e0) vat FROM customers ${customerFilter} ORDER BY ${codeSort("KH")},id LIMIT ${customerLimit + 1} OFFSET ${column}`,
    customerArgs,
  );
  if (matrix && only) {
    const client = customers.slice(0, customerLimit).find((c) => c.id === only) ?? customers[0];
    if (!client) itemFilter += " AND 0=1";
    else {
      itemFilter += ` AND EXISTS (SELECT 1 FROM price_cells pc ${manualJoin}
        LEFT JOIN customer_prices v ON v.customer_id=pc.customer_id AND v.sales_item_id=pc.sales_item_id
        WHERE pc.sales_item_id=sales_items.id AND pc.customer_id=? AND (manual.id IS NOT NULL OR v.price IS NOT NULL))`;
      itemArgs.push(client.id);
    }
  }
  const items = await rows(
    `SELECT public_id id,code,name,barcode,unit,default_price defaultPrice,CAST(default_revision AS CHAR) defaultRevision,active,archived_at archived,deleted_at deleted,CAST(revision AS CHAR) revision FROM sales_items
${itemFilter} ORDER BY ${order} ${desc ? "DESC" : "ASC"},id LIMIT ${limit + 1} OFFSET ${row}`,
    itemArgs,
  );
  const result = {
    moreCustomers: customers.length > customerLimit,
    moreItems: items.length > limit,
    customers: customers.slice(0, customerLimit),
    items: items.slice(0, limit),
  };
  if (!matrix) return result;
  const ids = result.customers.map((x) => x.id),
    skus = result.items.map((x) => x.id);
  const cells = await priceCells(c, ids, skus);
  const [counts] = await rows(
    `SELECT (SELECT COUNT(*) FROM sales_items ${itemFilter}) itemCount,(SELECT COUNT(*) FROM customers ${customerFilter}) customerCount`,
    [...itemArgs, ...customerArgs],
  );
  return {
    ...result,
    choices,
    cells,
    revision,
    itemCount: Number(counts.itemCount),
    customerCount: Number(counts.customerCount),
  };
}

export async function priceCells(c: PoolConnection, ids: string[], skus: string[]) {
  return ids.length && skus.length
    ? (
        await c.execute<RowDataPacket[]>(
          `SELECT c.id customerId,s.public_id itemId,CAST(pc.generation AS CHAR) generation,CASE WHEN manual.id IS NOT NULL THEN 'X' ELSE CAST(v.price AS CHAR) END price FROM price_cells pc JOIN customers c ON c.id=pc.customer_id JOIN sales_items s ON s.id=pc.sales_item_id ${manualJoin} LEFT JOIN customer_prices v ON v.customer_id=pc.customer_id AND v.sales_item_id=pc.sales_item_id WHERE pc.customer_id IN (${ids.map(() => "?")}) AND s.public_id IN (${skus.map(() => "?")})`,
          [...ids, ...skus],
        )
      )[0]
    : [];
}
const historyQuery = z.strictObject({
  itemId: z.guid().optional(),
  customerId: z.guid().optional(),
  offset,
  q: z.string().max(100).default(""),
  actor: z.string().max(100).default(""),
  day: z.iso.date().optional(),
});
export async function priceHistory(c: PoolConnection, raw: unknown) {
  for (const p of [...views.prices, "pricing.history"]) readScope(c, p);
  const { itemId, customerId, offset: start, q, actor, day } = validate(historyQuery, raw);
  const custom = `
    SELECT s.name,s.barcode,s.code skuCode,c.code,c.name customerName,
    CASE WHEN prev.action='pricing.manual' THEN 'X' ELSE CAST(h.before_price AS CHAR) END beforePrice,
    CASE WHEN o.action='pricing.manual' THEN 'X' ELSE CAST(h.after_price AS CHAR) END afterPrice,
    CASE WHEN o.action='imports.publish' OR (h.operation_id IS NULL AND h.reason LIKE 'excel-origin:%')
      THEN 'Nhập từ Excel' ELSE h.reason END reason,h.created_at created,u.display_name actor,
      o.data_revision batch,h.generation seq,s.id skuId,c.id clientId
    FROM customer_price_versions h JOIN sales_items s ON s.id=h.sales_item_id
    JOIN customers c ON c.id=h.customer_id LEFT JOIN users u ON u.id=h.actor_id
    LEFT JOIN erp_operations o ON o.id=h.operation_id
    LEFT JOIN customer_price_versions prior ON prior.sales_item_id=h.sales_item_id AND prior.customer_id=h.customer_id AND prior.generation=h.generation-1
    LEFT JOIN erp_operations prev ON prev.id=prior.operation_id
    WHERE ${erpCustomerScope("c", false)} ${itemId ? "AND s.public_id=?" : ""} ${customerId ? "AND c.id=?" : ""}`;
  const defaults = `
    SELECT s.name,s.barcode,s.code skuCode,NULL code,NULL customerName,
      JSON_UNQUOTE(JSON_EXTRACT(h.before_snapshot,'$.defaultPrice')) beforePrice,
      JSON_UNQUOTE(JSON_EXTRACT(h.after_snapshot,'$.defaultPrice')) afterPrice,
      CASE WHEN h.reason LIKE 'excel-origin:%' AND o.id IS NULL THEN 'Nhập từ Excel' ELSE h.reason END reason,h.created_at created,u.display_name actor,
      o.data_revision batch,h.id seq,s.id skuId,NULL clientId
    FROM erp_master_versions h JOIN sales_items s ON s.id=h.sales_item_id LEFT JOIN users u ON u.id=h.actor_id
    LEFT JOIN erp_operations o ON o.target_identity=h.entity_identity AND o.action='pricing.default' AND o.state=1 AND o.to_revision=JSON_UNQUOTE(JSON_EXTRACT(h.after_snapshot,'$.defaultRevision'))
    WHERE h.entity_type=1 AND JSON_EXTRACT(h.before_snapshot,'$.defaultPrice') IS NOT NULL
      AND JSON_EXTRACT(h.after_snapshot,'$.defaultPrice') IS NOT NULL
      AND JSON_UNQUOTE(JSON_EXTRACT(h.before_snapshot,'$.defaultRevision'))<>JSON_UNQUOTE(JSON_EXTRACT(h.after_snapshot,'$.defaultRevision'))
      ${itemId ? "AND s.public_id=?" : ""}`;
  const sql = customerId ? custom : itemId ? defaults : custom + " UNION ALL " + defaults;
  const [rows] = await c.execute<RowDataPacket[]>(
    `SELECT name,barcode,skuCode,code,customerName,beforePrice,afterPrice,reason,created,actor,CAST(batch AS CHAR) batch
 FROM (${sql}) changes WHERE LOWER(CONCAT_WS(' ',name,barcode,skuCode,code,customerName,reason)) LIKE LOWER(?) ESCAPE '=' AND LOWER(COALESCE(actor,'')) LIKE LOWER(?) ESCAPE '='
 ${day ? "AND DATE(created + INTERVAL 7 HOUR)=?" : ""}
 ORDER BY created DESC,seq DESC,skuId,clientId LIMIT 51 OFFSET ${start}`,
    [
      ...(itemId ? [itemId] : []),
      ...(customerId ? [customerId] : []),
      pattern(q),
      pattern(actor),
      ...(day ? [day] : []),
    ],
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
  price: z.literal("X").or(z.string().regex(/^(0|[1-9][0-9]{0,9})(?:\.[0-9]{1,4})?$/)),
};
const reset = (price: string) => /^0(?:\.0+)?$/.test(price);
function validCell(x: z.infer<typeof rawCell>) {
  return x.customerId !== null
    ? !reset(x.price) || x.generation > 0
    : x.price !== "X" && !reset(x.price) && x.generation === 0;
}
const rawCell = z.strictObject(fields);
const key = z.uuid(),
  reason = z.string().trim().min(1).max(1000);
const change = z.union([
  z.strictObject({ key, ...fields, reason }).refine(validCell),
  z
    .strictObject({ key, reason, changes: z.array(rawCell.refine(validCell)).min(1).max(1000) })
    .refine(
      ({ changes }) =>
        new Set(changes.map((x) => (x.itemId + ":" + x.customerId).toLowerCase())).size ===
        changes.length,
    ),
]);

export async function changePrice(ctx: EngineContext, actor: AuthPrincipal, raw: unknown) {
  const input = validate(change, raw);
  return withErpWrite(ctx, actor, "pricing.update", (c) => applyPrices(c, input), {
    permissions: views.prices,
  });
}
export async function applyPrices(
  c: import("./transaction").AuthorizedErpTransaction,
  input: z.infer<typeof change>,
  workbook = false,
) {
  const { key, reason } = input;
  const payloadHash = filterDigest(input);
  const cells = "changes" in input ? input.changes : [input];
  const entries = cells.map((cell, index) => {
    const { customerId, itemId, defaultRevision, generation } = cell;
    const fromRevision = customerId ? generation : defaultRevision;
    const price = reset(cell.price) ? "0" : cell.price;
    if (price !== "0" && price !== "X") parseNativePrice(price);
    // Each version needs its own operation for Excel reconciliation. The first
    // key binds the whole transaction, including order, reason and all revisions.
    const op = {
      action:
        price === "X" ? "pricing.manual" : customerId ? "pricing.customer" : "pricing.default",
      targetId: itemId as BusinessId,
      key: index === 0 ? key : key + ":" + index,
      payloadHash,
      fromRevision,
      toRevision: fromRevision + 1,
    };
    return { ...cell, price, op };
  });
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
  if (workbook && entries.every((e) => e.customerId)) {
    await writeCustomerPrices(c, entries, skus, reason);
    return result;
  }
  // Reuse only within this transaction while the shared lock is held.
  const lockedCustomers = new Map<string, RowDataPacket>();
  for (const [
    index,
    { itemId, customerId, price, generation, defaultRevision, op },
  ] of entries.entries()) {
    const conflict = (current?: string | null) =>
      new ApiError(409, "PRICE_CONFLICT", "Dữ liệu đã thay đổi.", { index, current });
    const sku = skus.get(itemId);
    if (!sku) throw conflict();
    const stale = sku.defaultRevision !== String(defaultRevision);
    if (customerId) {
      let customer = lockedCustomers.get(customerId);
      if (!customer) {
        const [[record]] = await c.execute<RowDataPacket[]>(
          `SELECT id,code_provenance,active,deleted_at FROM customers WHERE id=? AND ${erpCustomerScope("customers", false)} LOCK IN SHARE MODE`,
          [customerId],
        );
        if (!record || !isSelectableCustomer(record)) throw conflict();
        customer = record;
        lockedCustomers.set(customerId, record);
      }
      const [[current]] = await c.execute<RowDataPacket[]>(
        `SELECT pc.generation,v.price,manual.id manualId FROM price_cells pc ${manualJoin}
 LEFT JOIN customer_prices v ON v.customer_id=pc.customer_id AND v.sales_item_id=pc.sales_item_id WHERE pc.customer_id=? AND pc.sales_item_id=? FOR UPDATE`,
        [customer.id, sku.internalId],
      );
      const value = current?.manualId ? "X" : current?.price;
      if (
        stale ||
        String(current?.generation ?? 0) !== String(generation) ||
        (price === "0" && !value)
      )
        throw conflict(value ?? sku.defaultPrice);
      await setPrice(
        c,
        { customerId: customer.id as BusinessId, salesItemId: sku.internalId },
        price === "0" || price === "X" ? null : price,
        generation,
      );
    } else {
      if (stale) throw conflict(sku.defaultPrice);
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
}
