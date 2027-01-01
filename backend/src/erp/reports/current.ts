import { totals } from "../sales/words";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { ApiError } from "../../http/errors";
import { formatDecimal, parseDecimal } from "../decimal";
import { validId, badRead, dateValue, onlyKeys, readScope, staleRead } from "../read/context";

export const units = (value: string, scale = 8) => parseDecimal(value, { precision: 65, scale });
export const money = (v: bigint) => formatDecimal(v, 8);
export const quantity = (v: bigint) => formatDecimal(v, 4);
export type ReportLine = {
  itemType?: string;
  price?: string;
  key: string;
  name: string;
  sku: string | null;
  policy: "mapped" | "only" | "unknown";
  qty: string;
  amount: string;
};
export type ReportOrder = {
  vat?: boolean;
  total?: string;
  code: string;
  day: string;
  version: string;
  origin: string;
  customer: string;
  c: string;
  lines: ReportLine[];
};
export function period(input: Record<string, unknown>) {
  onlyKeys(input, ["from", "to"]);
  const { from, to } = input;
  if (
    typeof from !== "string" ||
    typeof to !== "string" ||
    from.length !== 10 ||
    to.length !== 10 ||
    from > to ||
    from < "1001-01-01" ||
    to > "9998-12-31"
  )
    throw badRead();
  dateValue(from);
  dateValue(to);
  if ((Date.parse(to) - Date.parse(from)) / 86400000 >= 366)
    throw new ApiError(400, "REPORT_RANGE", "Chọn tối đa 366 ngày cho mỗi báo cáo.");
  return { from, to };
}
const empty = () => Array<bigint>(12).fill(0n);
function bucket(key: string, name: string) {
  return { key, name, months: empty(), quantities: empty(), amount: 0n, qty: 0n };
}
type Product = ReturnType<typeof bucket> & Pick<ReportLine, "sku" | "policy">;
function finish(row: ReturnType<typeof bucket>) {
  return {
    ...row,
    months: row.months.map(money),
    quantities: row.quantities.map(quantity),
    amount: money(row.amount),
    qty: quantity(row.qty),
  };
}
const byAmount = (a: ReturnType<typeof bucket>, b: ReturnType<typeof bucket>) =>
  a.amount === b.amount ? a.key.localeCompare(b.key, "vi") : a.amount > b.amount ? -1 : 1;

// One header per current order, not per line. Excel comparison groups by the
// historical name, whereas the live customer matrix keeps distinct customers.
export function summarize(
  source: ReportOrder[],
  customerIds?: string[],
  customerCodes?: Map<string, string>,
) {
  const customers = new Map<string, ReturnType<typeof bucket>>(),
    products = new Map<string, Product>();
  const monthlyC = empty(),
    monthlyD = empty(),
    monthlyQty = empty();
  let c = 0n,
    d = 0n,
    qty = 0n,
    onlyQty = 0n,
    onlyAmount = 0n;
  const orders = source.map((order, index) => {
    const month = Number(order.day.slice(5, 7)) - 1,
      value = units(order.c);
    const id = customerIds?.[index] ?? order.customer.trim();
    const customer = customers.get(id) ?? bucket(customerIds ? order.customer : id, order.customer);
    customers.set(id, customer);
    customer.months[month] += value;
    customer.amount += value;
    monthlyC[month] += value;
    c += value;
    let subtotal = 0n;
    for (const line of order.lines) {
      const product = products.get(line.key) ?? {
        ...bucket(line.key, line.name),
        sku: line.sku,
        policy: line.policy,
      };
      if (product.sku !== line.sku || product.policy !== line.policy) throw staleRead();
      products.set(line.key, product);
      const amount = units(line.amount),
        q = units(line.qty, 4);
      product.months[month] += amount;
      product.quantities[month] += q;
      product.qty += q;
      product.amount += amount;
      monthlyD[month] += amount;
      monthlyQty[month] += q;
      subtotal += amount;
      qty += q;
      if (line.policy === "only") {
        onlyQty += q;
        onlyAmount += amount;
      }
    }
    d += subtotal;
    return { ...order, d: money(subtotal), difference: money(value - subtotal) };
  });
  return {
    c: money(c),
    d: money(d),
    difference: money(c - d),
    qty: quantity(qty),
    onlyQty: quantity(onlyQty),
    onlyAmount: money(onlyAmount),
    monthlyC: monthlyC.map(money),
    monthlyD: monthlyD.map(money),
    monthlyQty: monthlyQty.map(quantity),
    customers: [...customers.entries()]
      .sort(([, a], [, b]) => byAmount(a, b))
      .map(([id, row]) => ({
        ...finish(row),
        ...(customerCodes ? { code: customerCodes.get(id) ?? "" } : {}),
      })),
    products: [...products.values()]
      .sort(byAmount)
      .map((row) => ({ ...finish(row), sku: row.sku, policy: row.policy })),
    orders,
  };
}

export async function currentReport(
  c: PoolConnection,
  input: Record<string, unknown>,
  comparisonKeys: string[] = [],
) {
  const { customerId, ...dates } = input;
  if (customerId !== undefined && !validId(customerId)) throw badRead();
  const scope = readScope(c, "reports.view"),
    { from, to } = period(dates);
  const stamp = (day: string, offset: number) =>
    new Date(Date.parse(day) + (offset * 24 - 7) * 3600000)
      .toISOString()
      .slice(0, 23)
      .replace("T", " ");
  const bounds = [stamp(from, 0), stamp(to, 1)];
  const periodClause = "o.occurred_at>=? AND o.occurred_at<?";
  const [options] = await c.execute<RowDataPacket[]>(
    `SELECT o.customer_id id,MAX(JSON_UNQUOTE(JSON_EXTRACT(v.customer_snapshot,'$.code'))) code,MAX(COALESCE(JSON_UNQUOTE(JSON_EXTRACT(v.customer_snapshot,'$.name')),JSON_UNQUOTE(JSON_EXTRACT(v.customer_snapshot,'$.value')))) name
 FROM erp_order_current o JOIN sales_order_versions v ON v.id=o.current_version_id
 WHERE ((o.status=1 AND o.visible=1) OR o.status=2) AND ${periodClause} AND o.customer_id IS NOT NULL GROUP BY o.customer_id ORDER BY name,o.customer_id LIMIT 10001`,
    bounds,
  );
  const customerClause = customerId ? " AND o.customer_id=?" : "";
  if (typeof customerId === "string") bounds.push(customerId);
  const [[counts]] = await c.execute<RowDataPacket[]>(
    `SELECT COUNT(*) total FROM erp_order_current o WHERE o.status=2 AND ${periodClause}${customerClause}`,
    bounds,
  );
  const range = "o.status=1 AND o.visible=1 AND " + periodClause + customerClause;
  const [headers] = await c.execute<RowDataPacket[]>(
    `SELECT o.order_id,h.code,h.source,o.revision,o.customer_id,v.customer_snapshot,o.occurred_at,o.customer_subtotal,o.line_subtotal,v.grand_total,v.vat_rate,v.field_provenance,v.words_rule_version,v.vat_amount,v.vat_enabled,v.legacy_stored_subtotal
 FROM erp_order_current o JOIN sales_orders h ON h.id=o.order_id
 JOIN sales_order_versions v ON v.id=o.current_version_id
 WHERE ${range} ORDER BY o.occurred_at DESC,o.order_id DESC LIMIT 10001`,
    bounds,
  );
  const tooLarge = () =>
    new ApiError(
      413,
      "REPORT_LIMIT",
      "Báo cáo vượt 10.000 phiếu hoặc 50.000 dòng. Hãy chia kỳ nhỏ hơn.",
    );
  if (headers.length > 10000) throw tooLarge();
  const [lines] = await c.execute<RowDataPacket[]>(
    `SELECT o.order_id,k.raw_identity,s.public_id sku_public_id,JSON_UNQUOTE(JSON_EXTRACT(l.field_provenance,'$.itemType')) itemType,l.raw_key,l.name_snapshot,l.sales_item_id,l.stock_policy,l.qty,l.unit_price,l.line_total
 FROM erp_order_current o JOIN sales_line_versions l ON l.order_version_id=o.current_version_id
 JOIN erp_report_keys k ON k.id=l.report_key_id LEFT JOIN sales_items s ON s.id=l.sales_item_id WHERE ${range} ORDER BY o.order_id,l.line_no LIMIT 50001`,
    bounds,
  );
  if (lines.length > 50000) throw tooLarge();
  // Match the generator in sales/prepare, not a prefix: genuine Excel keys can also start with native:.
  const reserved = new Set<string>();
  for (const l of lines) {
    if (l.raw_key !== null || !l.sku_public_id || l.raw_identity !== "native:" + l.sku_public_id)
      reserved.add(l.raw_identity);
  }
  const occupied = new Set([...reserved, ...comparisonKeys]);
  const labels = new Map<string, string>();
  let next = 1;
  for (const l of lines) {
    if (reserved.has(l.raw_identity) || labels.has(l.raw_identity)) continue;
    let label: string;
    do {
      label = "Mã ERP " + next++;
    } while (occupied.has(label));
    labels.set(l.raw_identity, label);
  }
  const grouped = new Map<string, ReportLine[]>(),
    skuLabels = new Map<string, string>();
  for (const l of lines) {
    const group = grouped.get(l.order_id) ?? [];
    grouped.set(l.order_id, group);
    if (l.sales_item_id && !skuLabels.has(l.sales_item_id))
      skuLabels.set(l.sales_item_id, "SKU " + (skuLabels.size + 1));
    group.push({
      key: labels.get(l.raw_identity) ?? l.raw_identity,
      itemType: l.itemType ?? undefined,
      name: l.name_snapshot,
      sku: skuLabels.get(l.sales_item_id) ?? null,
      policy: Number(l.stock_policy) === 0 ? "mapped" : "only",
      price: l.unit_price == null ? undefined : quantity(units(l.unit_price, 4)),
      qty: quantity(units(l.qty, 4)),
      amount: money(units(l.line_total)),
    });
  }
  const orders = headers.map((h) => {
    const snap =
      typeof h.customer_snapshot === "string"
        ? JSON.parse(h.customer_snapshot)
        : h.customer_snapshot;
    const lines = grouped.get(h.order_id);
    if (
      !lines?.length ||
      lines.reduce((v, l) => v + units(l.amount), 0n) !== units(h.line_subtotal)
    )
      throw staleRead();
    return {
      code: h.code,
      vat: Number(h.vat_enabled) === 1,
      total:
        h.words_rule_version && h.grand_total != null && h.vat_amount != null
          ? formatDecimal(units(h.grand_total, 10), 10)
          : totals(
              String(h.line_subtotal),
              Number(h.vat_enabled) === 1,
              (typeof h.field_provenance === "string"
                ? JSON.parse(h.field_provenance)
                : h.field_provenance
              )?.orderVatPercent ?? Math.round(Number(h.vat_rate ?? 0.08) * 100),
            ).grand_total,
      day: new Date(Date.parse(h.occurred_at.replace(" ", "T") + "Z") + 7 * 3600000)
        .toISOString()
        .slice(0, 10),
      version: String(h.revision),
      origin:
        Number(h.source) === 0
          ? "ERP"
          : h.legacy_stored_subtotal !== null
            ? "Excel"
            : "Excel → ERP",
      customerKind: snap?.kind,
      customerKey: h.customer_id,
      customer: snap?.name ?? snap?.value ?? "Chưa xác định",
      c: money(units(h.customer_subtotal)),
      lines,
    };
  });
  return {
    from,
    to,
    voidCount: Number(counts.total),
    customerOptions: options,
    customerId: typeof customerId === "string" ? customerId : undefined,
    basis: { customer: "legacy_customer_C", product: "product_D", versions: "current_versions" },
    revision: scope.revision,
    timezone: "Asia/Ho_Chi_Minh",
    ...summarize(
      orders,
      headers.map((h) => h.customer_id),
      new Map(options.map((o) => [o.id, o.code])),
    ),
  };
}

// Separate aggregate avoids loading the order/line detail for each calendar year.
export async function annualCustomers(c: PoolConnection, query: Record<string, unknown>) {
  readScope(c, "reports.view");
  onlyKeys(query, ["first", "last"]);
  const { first, last } = query;
  if (
    typeof first !== "string" ||
    typeof last !== "string" ||
    !/^\d{4}$/.test(first) ||
    !/^\d{4}$/.test(last) ||
    +first < 1001 ||
    +last > 9998 ||
    +last < +first ||
    +last - +first >= 10
  )
    throw badRead();
  const [rows] = await c.execute<RowDataPacket[]>(
    `SELECT o.customer_id buyer,
 YEAR(DATE_ADD(o.occurred_at,INTERVAL 7 HOUR)) yr,
 MAX(JSON_UNQUOTE(JSON_EXTRACT(v.customer_snapshot,'$.code'))) code,
 MAX(COALESCE(JSON_UNQUOTE(JSON_EXTRACT(v.customer_snapshot,'$.name')),JSON_UNQUOTE(JSON_EXTRACT(v.customer_snapshot,'$.value')))) name,
 CAST(SUM(o.customer_subtotal) AS CHAR) amount
 FROM erp_order_current o JOIN sales_order_versions v ON v.id=o.current_version_id
 WHERE o.status=1 AND o.visible=1 AND o.occurred_at>=? AND o.occurred_at<?
 GROUP BY o.customer_id,yr ORDER BY yr,o.customer_id LIMIT 50001`,
    [+first - 1 + "-12-31 17:00:00", last + "-12-31 17:00:00"],
  );
  if (rows.length > 50000) throw new ApiError(400, "REPORT_RANGE", "Hãy chọn ít năm hơn.");
  const years = Array.from({ length: +last - +first + 1 }, (_, i) => +first + i);
  const customers = new Map<
    string,
    { id: string; name: string; code: string; amounts: string[] }
  >();
  for (const r of rows) {
    const id = String(r.buyer ?? "");
    const row = customers.get(id) ?? { id, name: "", code: "", amounts: years.map(() => "0") };
    row.name = id ? r.name || "Chưa có tên" : "Chưa xác định khách";
    row.code = r.code ?? "";
    row.amounts[Number(r.yr) - Number(first)] = money(units(r.amount));
    customers.set(id, row);
  }
  return { years, customers: [...customers.values()] };
}

// Keep the year and catalogue figures in the same authorized snapshot as the selected period.
export async function dashboardReport(
  c: PoolConnection,
  input: Record<string, unknown>,
  now: Date,
) {
  const report = await currentReport(c, input);
  const year = new Date(now.getTime() + 7 * 3600000).getUTCFullYear();
  const [[catalogue]] = await c.execute<RowDataPacket[]>(
    "SELECT COUNT(*) total FROM sales_items WHERE active=1 AND deleted_at IS NULL AND archived_at IS NULL",
  );
  let revenue = report.c;
  if (report.from !== year + "-01-01" || report.to !== year + "-12-31") {
    const [[annual]] = await c.execute<RowDataPacket[]>(
      `SELECT CAST(COALESCE(SUM(customer_subtotal),0) AS CHAR) total
       FROM erp_order_current WHERE status=1 AND visible=1 AND occurred_at>=? AND occurred_at<?
       ${report.customerId ? "AND customer_id=?" : ""}`,
      [
        year - 1 + "-12-31 17:00:00",
        year + "-12-31 17:00:00",
        ...(report.customerId ? [report.customerId] : []),
      ],
    );
    revenue = money(units(annual.total));
  }
  return { ...report, overview: { year, revenue, activeProducts: Number(catalogue.total) } };
}
