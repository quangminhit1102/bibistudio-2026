import { manualJoin } from "../pricing";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import type { BusinessId } from "../contracts";
import {
  filterDigest,
  openCustomerCursor,
  readScope,
  sealCustomerCursor,
  staleRead,
} from "../read/context";
import { invalidFilter, readSnapshot, visibleCustomer } from "./read";
import type { Action } from "./contracts";

export const tabGrants = {
  prices: ["pricing.view", "sales_items.view"],
  orders: ["sales.view", "sales.history"],
  history: ["customers.history"],
};
export type Tab = keyof typeof tabGrants;
const page = z.strictObject({ cursor: z.string().min(1).max(4096).optional() });
const orders = page.extend({ from: z.iso.date().optional(), to: z.iso.date().optional() });

function orderRange({ from, to }: z.output<typeof orders>, now: Date) {
  if (from && (!to || from > to)) throw invalidFilter("to");
  if (to && !from) throw invalidFilter("from");
  const local = new Date(+now + 7 * 3600000);
  const monthStart = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1));
  const nextMonth = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 1));
  const start = from ?? monthStart.toISOString().slice(0, 10);
  const end = to ? new Date(Date.parse(to) + 86400000) : nextMonth;
  if (start < "1000-01-02") throw invalidFilter("from");
  if (end.getUTCFullYear() > 9999) throw invalidFilter("to");
  const midnight = (day: string) =>
    new Date(day + "T00:00:00+07:00").toISOString().replace("T", " ").slice(0, -1);
  return { from: midnight(start), to: midnight(end.toISOString().slice(0, 10)) };
}

function snapshot(value: unknown) {
  const row = typeof value === "string" ? JSON.parse(value) : value;
  // MariaDB stores nested JSON as text in historical snapshots.
  let taxCode: unknown;
  let billing: Record<string, unknown> = {};
  try {
    billing = readSnapshot(row?.extra) ?? {};
    taxCode = billing.taxCode;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  const text = (key: string) => (typeof row?.[key] === "string" ? (row[key] as string) : null);
  return {
    code: text("code"),
    name: text("name"),
    kind: text("kind"),
    phone: text("phone"),
    email: text("email"),
    representative: text("representative"),
    address: text("address"),
    notes: text("notes"),
    companyName: typeof billing.companyName === "string" ? billing.companyName : null,
    billingAddress: typeof billing.billingAddress === "string" ? billing.billingAddress : null,
    invoiceEmails: typeof billing.invoiceEmails === "string" ? billing.invoiceEmails : null,
    taxCode: typeof taxCode === "string" ? taxCode : null,
    vat: row?.vat_enabled == null ? null : Boolean(Number(row.vat_enabled)),
    vatRate: row?.vat_rate == null ? null : Number(row.vat_rate),
    state: row?.deleted_at
      ? "deleted"
      : row?.active == null
        ? null
        : Number(row.active)
          ? "active"
          : "inactive",
  };
}
function historyRow(row: RowDataPacket) {
  const before = snapshot(row.before_snapshot);
  const after = snapshot(row.after_snapshot);
  let action: Action = "update";
  if (!row.before_snapshot) action = "create";
  else if (before.state !== after.state) {
    if (after.state === "deleted") action = "delete";
    else if (before.state === "deleted") action = "restore";
    else if (after.state) action = after.state === "active" ? "activate" : "deactivate";
  }
  const changes = (Object.keys(after) as (keyof typeof after)[]).flatMap((field) =>
    before[field] === after[field] ? [] : [{ field, before: before[field], after: after[field] }],
  );
  return { createdAt: row.atKey, actor: row.actor, action, reason: row.reason, changes };
}

export async function customerTab(
  c: PoolConnection,
  id: BusinessId,
  tab: Tab,
  raw: unknown,
  now = new Date(),
) {
  const scope = readScope(c, "customers.view");
  if (!Object.hasOwn(tabGrants, tab)) throw invalidFilter("tab");
  for (const grant of tabGrants[tab]) readScope(c, grant);
  const parsed = (tab === "orders" ? orders : page).safeParse(raw);
  if (!parsed.success) throw invalidFilter(String(parsed.error.issues[0].path[0] ?? "query"));
  const range = tab === "orders" ? orderRange(parsed.data, now) : null;
  const customer = await visibleCustomer(c, id);
  const filter = filterDigest({
    id: customer.id,
    tab,
    range,
    ...(tab === "history" ? { order: "revision" } : {}),
  });
  const binding = {
    kind: "customer-tab",
    filter,
    revision: scope.revision,
    publication: scope.publication,
    customerRevision: customer.revision,
  };
  let cursor = null;
  if (parsed.data.cursor) {
    try {
      cursor = openCustomerCursor(c, parsed.data.cursor);
    } catch {
      throw invalidFilter("cursor");
    }
  }
  if (cursor) {
    if (
      cursor.kind !== binding.kind ||
      cursor.filter !== filter ||
      typeof cursor.at !== "string" ||
      typeof cursor.id !== "string"
    )
      throw invalidFilter("cursor");
    if (
      cursor.revision !== scope.revision ||
      cursor.publication !== scope.publication ||
      cursor.customerRevision !== customer.revision
    )
      throw staleRead();
  }
  const tail = cursor ? [String(cursor.at), String(cursor.at), String(cursor.id)] : [];
  let rows: RowDataPacket[];
  if (tab === "prices") {
    [rows] = await c.execute<RowDataPacket[]>(
      `SELECT s.name_search atKey,CAST(s.id AS CHAR) cursorId,
      s.code,s.barcode,s.name,s.unit,s.default_price defaultPrice,CASE WHEN manual.id IS NOT NULL THEN 'X' ELSE CAST(p.price AS CHAR) END price
      FROM price_cells pc JOIN sales_items s ON s.id=pc.sales_item_id ${manualJoin}
      LEFT JOIN customer_prices p ON p.customer_id=pc.customer_id AND p.sales_item_id=pc.sales_item_id
      WHERE pc.customer_id=? AND (p.price IS NOT NULL OR manual.id IS NOT NULL) ${cursor ? "AND (s.name_search>? OR (s.name_search=? AND s.id>?))" : ""}
      ORDER BY s.name_search,s.id LIMIT 21`,
      [id, ...tail],
    );
  } else if (range) {
    [rows] = await c.execute<RowDataPacket[]>(
      `SELECT o.occurred_at atKey,CAST(o.order_id AS CHAR) cursorId,
      h.code,v.status,v.visible,v.customer_subtotal customerSubtotal,v.line_subtotal lineSubtotal,
      CAST(IF(v.words_rule_version IS NULL,v.line_subtotal*IF(v.vat_enabled=1,1.08,1),v.grand_total) AS DECIMAL(46,10)) grandTotal FROM erp_order_current o
      JOIN sales_orders h ON h.id=o.order_id AND h.current_version_id=o.current_version_id
      JOIN sales_order_versions v ON v.id=o.current_version_id AND v.customer_id=o.customer_id
      WHERE o.customer_id=? AND o.occurred_at>=? AND o.occurred_at<?
      ${cursor ? "AND (o.occurred_at<? OR (o.occurred_at=? AND o.order_id<?))" : ""}
      ORDER BY o.occurred_at DESC,o.order_id DESC LIMIT 21`,
      [id, range.from, range.to, ...tail],
    );
  } else {
    [rows] = await c.execute<RowDataPacket[]>(
      `SELECT h.created_at atKey,CAST(h.revision AS CHAR) cursorId,
      CASE WHEN JSON_UNQUOTE(JSON_EXTRACT(h.before_snapshot,'$.code_provenance')) IN ('excel_import','erp_native')
        THEN h.before_snapshot ELSE NULL END before_snapshot,
      h.after_snapshot,
      CASE WHEN h.revision=(
        SELECT v.revision FROM erp_master_versions v
        WHERE v.entity_type=0 AND v.customer_id=?
          AND JSON_UNQUOTE(JSON_EXTRACT(v.after_snapshot,'$.code_provenance'))='excel_import'
        ORDER BY v.revision LIMIT 1
      ) THEN 'Nhập từ Excel' ELSE h.reason END reason,u.display_name actor
      FROM erp_master_versions h LEFT JOIN users u ON u.id=h.actor_id
      WHERE h.entity_type=0 AND h.customer_id=? AND JSON_UNQUOTE(JSON_EXTRACT(h.after_snapshot,'$.code_provenance')) IN ('excel_import','erp_native')
      ${cursor ? "AND h.revision<?" : ""}
      ORDER BY h.revision DESC LIMIT 21`,
      [id, id, ...(cursor ? [String(cursor.id)] : [])],
    );
  }
  const items = rows.slice(0, 20).map((row) => {
    if (tab === "history") return historyRow(row);
    if (tab === "orders")
      return {
        code: row.code,
        occurredAt: row.atKey,
        status: row.status,
        visible: Boolean(row.visible),
        grandTotal: row.grandTotal,
        customerSubtotal: row.customerSubtotal,
        lineSubtotal: row.lineSubtotal,
      };
    return {
      code: row.code,
      barcode: row.barcode,
      name: row.name,
      unit: row.unit,
      defaultPrice: row.defaultPrice,
      price: row.price,
    };
  });
  const last = rows[19];
  return {
    items,
    nextCursor:
      rows.length > 20
        ? sealCustomerCursor(c, { ...binding, at: last.atKey, id: last.cursorId })
        : null,
  };
}
