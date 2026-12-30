import { inStockHistory } from "./inventory/history";
import { randomUUID } from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { ApiError } from "../http/errors";
import type { DirectDetail, DirectTarget } from "./direct-delete";
import type { AuthorizedErpTransaction as DB } from "./transaction";

const changed = () => new ApiError(409, "DELETE_CHANGED", "Dữ liệu đã thay đổi. Vui lòng xem lại.");
const allocations = [
  ["sale", "sales_line_version_id", "order_id"],
  ["receipt", "receipt_line_version_id", "receipt_id"],
  ["adjustment", "adjustment_line_version_id", "adjustment_id"],
] as const;
const maxAllocations = 50000;
const tooMany = "Sản phẩm có quá nhiều liên kết kho để xóa trong một lần.";

async function lockMaster(c: DB, r: DirectTarget) {
  if (r.kind !== "customers" && r.kind !== "items") throw changed();
  // Recheck the requested lifecycle state under lock at preview and confirmation.
  const lifecycle = r.deletedOnly ? "deleted_at IS NOT NULL" : "deleted_at IS NULL";
  const [[row]] = await c.execute<RowDataPacket[]>(
    r.kind === "customers"
      ? `SELECT id,code,name,revision FROM customers WHERE id=? AND code_provenance='erp_native' AND ${lifecycle} FOR UPDATE`
      : `SELECT CAST(id AS CHAR) id,code,name,revision FROM sales_items WHERE public_id=? AND legacy_identity IS NULL AND ${lifecycle} FOR UPDATE`,
    [r.id],
  );
  if (!row)
    throw new ApiError(
      409,
      "PROTECTED_RECORD",
      "Bản ghi không còn hoặc được quản lý bởi nguồn khác.",
    );
  if (Number(row.revision) !== r.revision) throw changed();
  return row;
}

async function dependencies(c: DB, r: DirectTarget, id: string) {
  const customer = r.kind === "customers";
  const field = customer ? "customer_id" : "sales_item_id";
  const [[source]] = await c.execute<RowDataPacket[]>(
    `SELECT 1 linked WHERE EXISTS(SELECT 1 FROM erp_publication_entities WHERE business_id=?)
     OR EXISTS(SELECT 1 FROM legacy_mappings WHERE business_id=? OR ${field}=?)
     OR EXISTS(SELECT 1 FROM erp_master_versions WHERE entity_type=? AND (entity_identity=? OR ${field}=?)
       AND JSON_UNQUOTE(JSON_EXTRACT(after_snapshot,'$.code_provenance'))='excel_import')`,
    [r.id, r.id, id, customer ? 0 : 1, r.id, id],
  );
  if (source) return "Bản ghi thuộc dữ liệu nhập hoặc đối soát.";
  if (!customer) {
    const [[protectedItem]] = await c.execute<RowDataPacket[]>(
      `SELECT 1 linked WHERE EXISTS(SELECT 1 FROM products WHERE sales_item_id=?)
       OR EXISTS(SELECT 1 FROM reconciliation_exceptions WHERE sales_item_id=?)
       OR EXISTS(SELECT 1 FROM erp_report_keys k WHERE k.sales_item_id=? AND
          (k.approval_ref IS NOT NULL OR EXISTS(SELECT 1 FROM legacy_mappings WHERE report_key_id=k.id)
           OR EXISTS(SELECT 1 FROM reconciliation_exceptions WHERE report_key_id=k.id)))
       OR EXISTS(SELECT 1 FROM stock_movements WHERE sales_item_id=? AND source='import')`,
      [id, id, id, id],
    );
    if (protectedItem) return "Sản phẩm đang liên kết với Website hoặc dữ liệu đối soát.";
  }
  const links = customer
    ? [
        "sales_order_versions v JOIN sales_orders o ON o.id=v.order_id WHERE v.customer_id=?",
        "sales_line_versions l JOIN sales_order_versions v ON v.id=l.order_version_id JOIN sales_orders o ON o.id=l.order_id WHERE l.price_customer_id=?",
      ]
    : [
        "sales_line_versions l JOIN sales_order_versions v ON v.id=l.order_version_id JOIN sales_orders o ON o.id=l.order_id WHERE l.sales_item_id=?",
        "receipt_line_versions l JOIN receipt_versions v ON v.id=l.version_id JOIN stock_receipts o ON o.id=l.receipt_id WHERE l.sales_item_id=?",
        "adjustment_line_versions l JOIN adjustment_versions v ON v.id=l.version_id JOIN stock_adjustments o ON o.id=l.adjustment_id WHERE l.sales_item_id=?",
      ];
  const [[draft]] = await c.execute<RowDataPacket[]>(
    "SELECT 1 draft WHERE " +
      links
        .map(
          (from) =>
            `EXISTS(SELECT 1 FROM ${from} AND (o.source=1 OR (v.status=0 AND o.current_version_id=v.id ${from.includes("stock_receipts") ? "AND " + inStockHistory("o.public_id") : ""})))`,
        )
        .join(" OR "),
    links.map(() => id),
  );
  if (draft) return "Còn liên kết với phiếu nháp hoặc chứng từ nhập từ Excel.";
  if (!customer) {
    const [[counts]] = await c.execute<RowDataPacket[]>(
      "SELECT " +
        allocations
          .map(
            ([kind]) => `(SELECT COUNT(*) FROM ${kind}_movement_allocations WHERE sales_item_id=?)`,
          )
          .join("+") +
        " AS n",
      allocations.map(() => id),
    );
    if (Number(counts.n) > maxAllocations) return tooMany;
  }
  return "";
}

export async function inspectMaster(c: DB, r: DirectTarget): Promise<DirectDetail> {
  const { id, name, code } = await lockMaster(c, r);
  const block = await dependencies(c, r, id);
  const [[count]] = await c.execute<RowDataPacket[]>(
    r.kind === "customers"
      ? "SELECT COUNT(*) orders FROM sales_orders WHERE customer_id=?"
      : "SELECT COUNT(DISTINCT o.id) orders FROM sales_line_versions l JOIN sales_orders o ON o.current_version_id=l.order_version_id WHERE l.sales_item_id=?",
    [id],
  );
  const detail: DirectDetail = { ...r, name, code, block, orders: Number(count.orders) };
  if (r.kind === "items") {
    const [[balance]] = await c.execute<RowDataPacket[]>(
      `SELECT CAST(b.on_hand AS CHAR) stock FROM erp_stock_balances b JOIN erp_aggregate_control a ON a.active_generation_id=b.generation_id WHERE a.id=1 AND b.sales_item_id=? FOR UPDATE`,
      [id],
    );
    detail.stock = balance?.stock ?? "0";
    if (r.deletedOnly && !detail.block) {
      const [[ledger]] = await c.execute<RowDataPacket[]>(
        "SELECT COUNT(*) entries, COALESCE(SUM(delta),0)=0 balanced FROM stock_movements WHERE sales_item_id=?",
        [id],
      );
      if (
        Number(detail.stock) !== 0 ||
        !Number(ledger.balanced) ||
        (!balance && Number(ledger.entries))
      )
        detail.block = "Cần đối soát số dư và sổ kho về 0 trước khi dọn sản phẩm đã xóa.";
    }
  }
  return detail;
}

// Both parents of each allocation embed the SKU in their composite keys.
// Save only the non-generated columns until both parent keys have moved.
async function detachAllocations(c: DB, id: string) {
  const batches: { table: string; columns: string[]; rows: RowDataPacket[] }[] = [];
  let remaining = maxAllocations;
  for (const [kind, line, document] of allocations) {
    const table = kind + "_movement_allocations";
    const columns = [
      "movement_id",
      line,
      "version_id",
      document,
      "operation_id",
      "version_role",
      "allocated_delta",
    ];
    const [rows] = await c.execute<RowDataPacket[]>(
      `SELECT ${columns.join(",")} FROM ${table} WHERE sales_item_id=? LIMIT ${remaining + 1} FOR UPDATE`,
      [id],
    );
    remaining -= rows.length;
    if (remaining < 0) throw new ApiError(409, "DELETE_LIMIT", tooMany);
    if (!rows.length) continue;
    const [result] = await c.execute<ResultSetHeader>(
      `DELETE FROM ${table} WHERE sales_item_id=?`,
      [id],
    );
    if (result.affectedRows !== rows.length) throw changed();
    batches.push({ table, columns, rows });
  }
  return async (historyId: string) => {
    for (const { table, columns, rows } of batches)
      for (let start = 0; start < rows.length; start += 500) {
        const values = rows
          .slice(start, start + 500)
          .map((row) => [historyId, ...columns.map((k) => row[k])]);
        await c.query(`INSERT INTO ${table}(sales_item_id,${columns.join(",")}) VALUES ?`, [
          values,
        ]);
      }
  };
}

async function historyKey(c: DB, id: string, customer: boolean) {
  const key = randomUUID();
  if (customer) {
    await c.execute(
      `INSERT INTO customers(id,code,code_provenance,name,kind,vat_enabled,vat_rate,active,deleted_at,created_at,updated_at)
       SELECT ?,?,'erp_history',name,kind,vat_enabled,vat_rate,0,NOW(3),NOW(3),NOW(3) FROM customers WHERE id=?`,
      [key, "history:" + key, id],
    );
    return key;
  }
  await c.execute(
    `INSERT INTO sales_items(public_id,legacy_identity,name,name_search,unit,default_price,active,archived_at,deleted_at)
     SELECT ?,?,name,name_search,unit,default_price,0,NOW(3),NOW(3) FROM sales_items WHERE id=?`,
    [key, "history:" + key, id],
  );
  const [[item]] = await c.execute<RowDataPacket[]>(
    "SELECT CAST(id AS CHAR) id FROM sales_items WHERE public_id=?",
    [key],
  );
  return item.id as string;
}

export async function deleteMaster(c: DB, d: DirectDetail): Promise<void> {
  if (d.block) throw changed();
  const { id } = await lockMaster(c, d);
  const customer = d.kind === "customers";
  const field = customer ? "customer_id" : "sales_item_id";
  const other = customer ? "sales_item_id" : "customer_id";
  const tables = customer
    ? ["sales_orders", "sales_order_versions", "erp_order_current", "erp_customer_month"]
    : [
        "sales_line_versions",
        "receipt_line_versions",
        "adjustment_line_versions",
        "erp_report_keys",
        "stock_movements",
        "erp_stock_balances",
      ];
  const refs = [...tables, "erp_rebuild_rows", "erp_master_versions"].map((t) => [t, field]);
  if (customer) refs.push(["sales_line_versions", "price_customer_id"]);
  const checks = [...refs, ["price_cells", field]];
  const [[needed]] = await c.execute<RowDataPacket[]>(
    "SELECT 1 needed WHERE " +
      checks.map(([t, k]) => `EXISTS(SELECT 1 FROM ${t} WHERE ${k}=?)`).join(" OR "),
    checks.map(() => id),
  );
  if (needed) {
    const next = await historyKey(c, id, customer);
    const restore = customer ? null : await detachAllocations(c, id);
    // Create the new composite price key before moving either child.
    await c.execute(
      `INSERT INTO price_cells(${field},${other},generation) SELECT ?,${other},generation FROM price_cells WHERE ${field}=?`,
      [next, id],
    );
    for (const [table, key] of [
      ...refs,
      ["customer_prices", field],
      ["customer_price_versions", field],
    ])
      await c.execute(`UPDATE ${table} SET ${key}=? WHERE ${key}=?`, [next, id]);
    await c.execute(`DELETE FROM price_cells WHERE ${field}=?`, [id]);
    if (restore) await restore(next);
  }
  const [result] = await c.execute<ResultSetHeader>(
    `DELETE FROM ${customer ? "customers" : "sales_items"} WHERE id=? AND revision=?`,
    [id, d.revision],
  );
  if (result.affectedRows !== 1) throw changed();
}
