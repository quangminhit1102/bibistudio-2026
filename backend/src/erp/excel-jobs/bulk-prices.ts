import type { RowDataPacket, ResultSetHeader } from "mysql2/promise";
import { ApiError } from "../../http/errors";
import { erpCustomerScope, isSelectableCustomer } from "../customers/scope";
import { parseNativePrice, formatDecimal, QUANTITY_PRICE } from "../decimal";
import { manualJoin } from "../pricing";
import { insertRows } from "../batch-rows";
import {
  insertWorkbookOperations,
  auditWorkbookOperations,
  type AuthorizedErpTransaction,
  type OperationInput,
} from "../transaction";

type Cell = {
  customerId: string | null;
  itemId: string;
  price: string;
  generation: number;
  defaultRevision: number;
  op: OperationInput;
};
const conflict = (index: number, current?: string | null) =>
  new ApiError(409, "PRICE_CONFLICT", "Dữ liệu đã thay đổi.", { index, current });
export async function writeCustomerPrices(
  c: AuthorizedErpTransaction,
  cells: Cell[],
  skus: Map<string, RowDataPacket>,
  reason: string,
) {
  const ids = [...new Set(cells.map((r) => r.customerId!))].sort();
  const [people] = await c.query<RowDataPacket[]>(
    "SELECT id,code_provenance,active,deleted_at FROM customers WHERE id IN (?) AND " +
      erpCustomerScope("customers", false) +
      " ORDER BY id LOCK IN SHARE MODE",
    [ids],
  );
  const active = new Set(people.filter((p) => isSelectableCustomer(p)).map((p) => p.id));
  const pairs = cells.map(({ customerId, itemId, defaultRevision }, index) => {
    const sku = skus.get(itemId);
    if (
      !customerId ||
      !active.has(customerId) ||
      !sku ||
      String(defaultRevision) !== sku.defaultRevision
    )
      throw conflict(index);
    parseNativePrice(sku.defaultPrice);
    return [customerId, String(sku.internalId)];
  });
  const tuple = "(?,CAST(? AS UNSIGNED))";
  const [locked] = await c.execute<RowDataPacket[]>(
    `SELECT pc.customer_id,pc.sales_item_id,pc.generation,v.price,manual.id manualId FROM price_cells pc ${manualJoin}
 LEFT JOIN customer_prices v ON v.customer_id=pc.customer_id AND v.sales_item_id=pc.sales_item_id
 WHERE (pc.customer_id,pc.sales_item_id) IN (${pairs.map(() => tuple).join(",")}) ORDER BY pc.customer_id,pc.sales_item_id FOR UPDATE`,
    pairs.flat(),
  );
  const previous = new Map(locked.map((r) => [r.customer_id + ":" + r.sales_item_id, r]));
  const rows = cells.map((cell, index) => {
    const pair = pairs[index],
      old = previous.get(pair.join(":"));
    const value = old?.manualId ? "X" : old?.price;
    if (String(old?.generation ?? 0) !== String(cell.generation) || (cell.price === "0" && !value))
      throw conflict(index, value);
    return {
      pair,
      old,
      cell,
      price:
        cell.price === "0" || cell.price === "X"
          ? null
          : formatDecimal(parseNativePrice(cell.price), QUANTITY_PRICE.scale),
    };
  });
  const fresh = rows.filter((r) => !r.old);
  try {
    await insertRows(
      c,
      "INSERT INTO price_cells(customer_id,sales_item_id,generation)",
      fresh.map((r) => [...r.pair, 1]),
    );
  } catch (e) {
    if ((e as { code?: string }).code === "ER_DUP_ENTRY")
      throw new ApiError(409, "PRICE_CONFLICT", "Dữ liệu đã thay đổi.");
    throw e;
  }
  const updates = rows.filter((r) => r.old);
  if (updates.length) {
    const [changed] = await c.execute<ResultSetHeader>(
      `UPDATE price_cells SET generation=generation+1 WHERE (customer_id,sales_item_id,generation) IN (${updates.map(() => "(?,CAST(? AS UNSIGNED),CAST(? AS UNSIGNED))").join(",")})`,
      updates.flatMap((r) => [...r.pair, r.cell.generation]),
    );
    if (changed.affectedRows !== updates.length) throw conflict(0);
  }
  const clear = rows.filter((r) => r.price === null);
  if (clear.length)
    await c.execute(
      `DELETE FROM customer_prices WHERE (customer_id,sales_item_id) IN (${clear.map(() => tuple).join(",")})`,
      clear.flatMap((r) => r.pair),
    );
  await insertRows(
    c,
    "INSERT INTO customer_prices(customer_id,sales_item_id,price)",
    rows.filter((r) => r.price !== null).map((r) => [...r.pair, r.price]),
    " ON DUPLICATE KEY UPDATE price=VALUES(price)",
  );
  const [[control]] = await c.query<RowDataPacket[]>(
    "SELECT CAST(data_revision AS CHAR) revision FROM erp_aggregate_control WHERE id=1 FOR UPDATE",
  );
  const ops = await insertWorkbookOperations(
    c,
    cells.map((r) => ({
      ...r.op,
      reason,
      dataRevision: control.revision,
      result: () => ({ count: cells.length }),
    })),
  );
  await insertRows(
    c,
    "INSERT INTO customer_price_versions(customer_id,sales_item_id,generation,before_state,after_state,before_price,after_price,reason,actor_id,operation_id)",
    rows.map(({ pair, old, price, cell }, i) => [
      ...pair,
      cell.generation + 1,
      old?.price == null ? 0 : 1,
      price === null ? 0 : 1,
      old?.price ?? null,
      price,
      reason,
      ops[i].actorId,
      ops[i].id,
    ]),
  );
  await auditWorkbookOperations(c, ops);
}
