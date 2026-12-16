import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { BusinessId, InternalId } from "./contracts";
import { formatDecimal, parseDecimal, SUBTOTAL } from "./decimal";
import { requireErpTransaction } from "./transaction";
import { ApiError } from "../http/errors";
import {
  projectionRows,
  projectionMonth,
  monthlyProjection,
  queueProjection,
} from "./projection-batch";

export type RevenueBucket = {
  kind: 1 | 2;
  key: string;
  identity: string;
  month: string;
  amount: bigint;
  qty: bigint;
  count: bigint;
};
export const stockQuantity = { precision: 38, scale: 4 };
const conflict = () =>
  new ApiError(409, "AGGREGATE_CONFLICT", "Dữ liệu tổng hợp không khớp phiên bản");

export const businessMonth = projectionMonth;

export async function revenueBuckets(
  c: PoolConnection,
  versionId: string | null,
): Promise<RevenueBucket[]> {
  if (versionId === null) return [];
  const [v] = await projectionRows(c, "sales_order_versions", versionId);
  if (!v) throw conflict();
  if (String(v.status) !== "1" || String(v.visible) !== "1") return [];
  const month = businessMonth(v.occurred_at);
  const buckets: RevenueBucket[] = [];
  if (v.customer_id !== null)
    buckets.push({
      kind: 1,
      key: `${String(v.customer_id).toLowerCase()}|${month}`,
      identity: String(v.customer_id).toLowerCase(),
      month,
      amount: parseDecimal(v.customer_subtotal, SUBTOTAL),
      qty: 0n,
      count: 1n,
    });
  const lines = await projectionRows(c, "sales_line_versions", versionId);
  const products = new Map<string, RevenueBucket>();
  for (const line of lines) {
    const id = String(line.report_key_id);
    let b = products.get(id);
    if (!b) {
      b = {
        kind: 2,
        key: `${id.padStart(20, "0")}|${month}`,
        identity: id,
        month,
        amount: 0n,
        qty: 0n,
        count: 1n,
      };
      products.set(id, b);
    }
    b.amount += parseDecimal(line.line_total, SUBTOTAL);
    b.qty += parseDecimal(line.qty, stockQuantity);
  }
  return [...buckets, ...products.values()];
}

export function revenueDifference(
  before: RevenueBucket[],
  after: RevenueBucket[],
): RevenueBucket[] {
  const buckets = new Map<string, RevenueBucket>();
  for (const [values, sign] of [
    [before, -1n],
    [after, 1n],
  ] as const)
    for (const value of values) {
      const key = `${value.kind}:${value.key}`;
      const b = buckets.get(key) ?? { ...value, amount: 0n, qty: 0n, count: 0n };
      b.amount += value.amount * sign;
      b.qty += value.qty * sign;
      b.count += value.count * sign;
      buckets.set(key, b);
    }
  return [...buckets.values()]
    .filter((b) => b.amount !== 0n || b.qty !== 0n || b.count !== 0n)
    .sort((a, b) => a.kind - b.kind || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

export async function applyRevenueChange(
  c: PoolConnection,
  input: { operationId: BusinessId; oldVersionId: InternalId | null; newVersionId: InternalId },
): Promise<void> {
  const { actorId } = await requireErpTransaction(c);
  const [op] = await projectionRows(c, "erp_operations", input.operationId, true);
  if (!op || op.actor_identity !== actorId || op.data_revision == null) throw conflict();
  const sale = op.order_id != null;
  if (!sale && op.receipt_id == null) {
    if (
      op.adjustment_id == null ||
      op.to_adjustment_version_id !== input.newVersionId ||
      (op.from_adjustment_version_id ?? null) !== input.oldVersionId
    )
      throw conflict();
    return;
  }
  const table = sale ? "erp_order_current" : "erp_receipt_current";
  const doc = sale ? "order_id" : "receipt_id";
  const version = sale ? "sales_order_versions" : "receipt_versions";
  if (
    op[sale ? "to_order_version_id" : "to_receipt_version_id"] !== input.newVersionId ||
    (op[sale ? "from_order_version_id" : "from_receipt_version_id"] ?? null) !== input.oldVersionId
  )
    throw conflict();
  const [v] = await projectionRows(c, version, input.newVersionId);
  const [current] = await projectionRows(c, table, String(op[doc]), true);
  const [header] = await projectionRows(
    c,
    sale ? "sales_orders" : "stock_receipts",
    String(op[doc]),
  );
  if (
    !v ||
    v[doc] !== op[doc] ||
    v.operation_id !== op.id ||
    String(v.revision) !== String(op.to_revision) ||
    !header ||
    header.public_id !== op.target_identity
  )
    throw conflict();
  if (input.oldVersionId === null) {
    if (String(op.from_revision) !== "0") throw conflict();
  } else {
    const [old] = await projectionRows(c, version, input.oldVersionId);
    if (!old || old[doc] !== op[doc] || String(old.revision) !== String(op.from_revision))
      throw conflict();
  }
  if (current?.current_version_id === input.newVersionId) return;
  if (current && current.current_version_id !== input.oldVersionId) throw conflict();
  if (sale) {
    const changes = revenueDifference(
      await revenueBuckets(c, input.oldVersionId),
      await revenueBuckets(c, input.newVersionId),
    );
    if (
      !current &&
      input.oldVersionId !== null &&
      (await revenueBuckets(c, input.oldVersionId)).length
    )
      throw conflict();
    const [control] = await projectionRows(c, "erp_aggregate_control", "1");
    if (!control) throw conflict();
    for (const customer of [true, false]) {
      const target = customer ? "erp_customer_month" : "erp_product_month";
      const identity = customer ? "customer_id" : "report_key_id";
      const amount = customer ? "customer_subtotal" : "line_subtotal";
      const buckets = changes.filter((b) => (b.kind === 1) === customer);
      for (let start = 0; start < buckets.length; start += 200) {
        const part = buckets.slice(start, start + 200),
          keys = part.flatMap((b) => [control.active_generation_id, b.identity, b.month]);
        let rows: RowDataPacket[];
        const cached = part.map((b) => monthlyProjection(c, target, b.identity, b.month));
        if (cached.every((r) => r !== undefined))
          rows = cached.map(
            (r, i) =>
              ({ ...r, [identity]: part[i].identity, month_start: part[i].month }) as RowDataPacket,
          );
        else {
          await c.execute(
            `INSERT IGNORE INTO ${target}(generation_id,${identity},month_start,${amount},order_count,data_revision${customer ? "" : ",qty"}) VALUES ${part.map(() => `(?,?,?,0,0,0${customer ? "" : ",0"})`).join(",")}`,
            keys,
          );
          [rows] = await c.execute<RowDataPacket[]>(
            `SELECT * FROM ${target} WHERE generation_id=? AND (${identity},month_start) IN (${part.map(() => `(${customer ? "?" : "CAST(? AS UNSIGNED)"},?)`).join(",")}) ORDER BY ${identity},month_start FOR UPDATE`,
            [control.active_generation_id, ...part.flatMap((b) => [b.identity, b.month])],
          );
        }
        const byKey = new Map(
          rows.map((row) => [`${row[identity]}|${String(row.month_start).slice(0, 10)}`, row]),
        );
        const values = part.flatMap((b) => {
          const row = byKey.get(`${b.identity}|${b.month}`);
          if (!row) throw conflict();
          const count = BigInt(row.order_count) + b.count;
          if (count < 0n || count > 18446744073709551615n) throw conflict();
          const total = formatDecimal(parseDecimal(row[amount], SUBTOTAL) + b.amount, 8);
          parseDecimal(total, SUBTOTAL);
          const qty = customer
            ? null
            : formatDecimal(parseDecimal(row.qty, stockQuantity) + b.qty, 4);
          if (qty !== null) parseDecimal(qty, stockQuantity);
          return [
            control.active_generation_id,
            b.identity,
            b.month,
            total,
            String(count),
            op.data_revision,
            ...(customer ? [] : [qty]),
          ];
        });
        const columns = [
          "generation_id",
          identity,
          "month_start",
          amount,
          "order_count",
          "data_revision",
          ...(customer ? [] : ["qty"]),
        ];
        const queued = part.map((b, i) =>
          queueProjection(
            c,
            target,
            columns,
            values.slice(i * columns.length, (i + 1) * columns.length),
            `${control.active_generation_id}:${b.identity}:${b.month}`,
          ),
        );
        if (!queued.every(Boolean))
          await c.execute(
            `INSERT INTO ${target}(${columns.join(",")}) VALUES ${part.map(() => `(${columns.map(() => "?").join(",")})`).join(",")} ON DUPLICATE KEY UPDATE ${[amount, "order_count", "data_revision", ...(customer ? [] : ["qty"])].map((key) => `${key}=VALUES(${key})`).join(",")}`,
            values,
          );
      }
    }
  }
  const keys = sale
    ? [
        doc,
        "current_version_id",
        "customer_id",
        "status",
        "visible",
        "occurred_at",
        "customer_subtotal",
        "line_subtotal",
        "revision",
        "data_revision",
      ]
    : [doc, "current_version_id", "status", "occurred_at", "revision", "data_revision"];
  const values: (string | number | Date | null)[] = sale
    ? [
        op[doc],
        v.id,
        v.customer_id === null ? null : String(v.customer_id).toLowerCase(),
        v.status,
        v.visible,
        v.occurred_at,
        v.customer_subtotal,
        v.line_subtotal,
        v.revision,
        op.data_revision,
      ]
    : [op[doc], v.id, v.status, v.occurred_at, v.revision, op.data_revision];
  if (!queueProjection(c, table, keys, values, String(op[doc])))
    await c.execute(
      `INSERT INTO ${table}(${keys.join(",")}) VALUES(${keys.map(() => "?").join(",")}) ON DUPLICATE KEY UPDATE ${keys
        .slice(1)
        .map((k) => `${k}=VALUES(${k})`)
        .join(",")}`,
      values,
    );
}
