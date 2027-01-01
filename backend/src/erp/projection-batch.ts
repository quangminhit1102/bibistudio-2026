import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { ApiError } from "../http/errors";

const fields = {
  erp_operations: "public_id",
  sales_orders: "id",
  stock_receipts: "id",
  stock_adjustments: "id",
  sales_order_versions: "id",
  receipt_versions: "id",
  adjustment_versions: "id",
  sales_line_versions: "order_version_id",
  receipt_line_versions: "version_id",
  adjustment_line_versions: "version_id",
  erp_order_current: "order_id",
  erp_receipt_current: "receipt_id",
  erp_aggregate_control: "id",
} as const;
type Table = keyof typeof fields;
export type ProjectionValue = string | number | boolean | Date | null;
type Batch = {
  nativeReceipt: boolean;
  reads: Map<Table, Map<string, RowDataPacket[]>>;
  monthly: Map<string, RowDataPacket>;
  balances: Map<string, RowDataPacket>;
  priorStock: Set<string>;
  writes: Map<string, { keys: string[]; rows: Map<string, ProjectionValue[]>; upsert: boolean }>;
};
const batches = new WeakMap<PoolConnection, Batch>();
export function projectionBalance(
  c: PoolConnection,
  generation: string,
  sku: string,
): RowDataPacket | undefined {
  const batch = batches.get(c);
  if (!batch) return undefined;
  if (batch.priorStock.has(sku))
    throw new ApiError(
      409,
      "STOCK_REBUILD_REQUIRED",
      "Thiếu số dư cho SKU đã có lịch sử kho; cần đối soát",
    );
  return batch.balances.get(`${generation}:${sku}`) ?? ({ on_hand: "0" } as RowDataPacket);
}
export function queueImportMovement(c: PoolConnection, row: Record<string, ProjectionValue>) {
  const batch = batches.get(c);
  if (!batch) return false;
  if (batch.nativeReceipt) {
    if (row.source !== "receipt" || !row.receipt_id) throw invalid();
    return queueProjection(
      c,
      "stock_movements",
      Object.keys(row),
      Object.values(row),
      String(row.id),
      false,
    );
  }
  const keys = [
    "id",
    "product_name",
    "sales_item_id",
    "order_id",
    "receipt_id",
    "adjustment_id",
    "operation_id",
    "event_key",
    "delta",
    "stock_before",
    "stock_after",
    "reason",
    "source",
    "import_subtype",
    "actor_id",
    "actor_name",
    "created_at",
    "occurred_at",
    "posted_at",
  ];
  return queueProjection(
    c,
    "stock_movements",
    keys,
    keys.map((k) =>
      k === "source"
        ? "import"
        : k === "import_subtype"
          ? row.order_id != null
            ? 0
            : 1
          : (row[k] ?? null),
    ),
    String(row.id),
    false,
  );
}
const invalid = () =>
  new ApiError(409, "PROJECTION_BATCH_CONFLICT", "Bằng chứng projection không khớp");
export function projectionMonth(value: string | Date) {
  const date =
    value instanceof Date
      ? value
      : new Date(value.replace(" ", "T") + (/[Zz]|[+-]\d\d:\d\d$/.test(value) ? "" : "Z"));
  return new Date(+date + 7 * 3600000).toISOString().slice(0, 7) + "-01";
}
export async function projectionRows(
  c: PoolConnection,
  table: Table,
  id: string,
  lock = false,
): Promise<RowDataPacket[]> {
  const batch = batches.get(c);
  if (batch) return batch.reads.get(table)?.get(id) ?? [];
  const [rows] = await c.execute<RowDataPacket[]>(
    `SELECT * FROM ${table} WHERE ${fields[table]}=?${lock ? " FOR UPDATE" : ""}`,
    [id],
  );
  return rows;
}
function monthlyKey(table: string, identity: string, month: string) {
  return `${table}:${identity.toLowerCase()}:${month.slice(0, 10)}`;
}
export function monthlyProjection(
  c: PoolConnection,
  table: string,
  identity: string,
  month: string,
): RowDataPacket | undefined {
  const batch = batches.get(c);
  if (!batch) return undefined;
  return (
    batch.monthly.get(monthlyKey(table, identity, month)) ??
    ({ customer_subtotal: "0", line_subtotal: "0", qty: "0", order_count: "0" } as RowDataPacket)
  );
}
export function queueProjection(
  c: PoolConnection,
  table: string,
  keys: string[],
  values: ProjectionValue[],
  identity: string,
  upsert = true,
): boolean {
  const batch = batches.get(c);
  if (!batch) return false;
  const target = batch.writes.get(table) ?? {
    keys,
    rows: new Map<string, ProjectionValue[]>(),
    upsert,
  };
  if (target.keys.join() !== keys.join() || target.upsert !== upsert) throw invalid();
  if (!upsert && target.rows.has(identity)) throw invalid();
  target.rows.set(identity, values);
  batch.writes.set(table, target);
  if (table === "erp_stock_balances") {
    const row = Object.fromEntries(keys.map((k, i) => [k, values[i]])) as RowDataPacket;
    batch.balances.set(`${row.generation_id}:${row.sales_item_id}`, row);
  }
  if (table === "erp_customer_month" || table === "erp_product_month") {
    const row = Object.fromEntries(keys.map((k, i) => [k, values[i]])) as RowDataPacket;
    batch.monthly.set(
      monthlyKey(table, String(row.customer_id ?? row.report_key_id), String(row.month_start)),
      row,
    );
  }
  return true;
}
export async function withProjectionBatch<T>(
  c: PoolConnection,
  operationIds: string[],
  work: () => Promise<T>,
  mode: "import" | "drafts" | "receipt" = "import",
): Promise<T> {
  if (batches.has(c) || operationIds.length > 1000) throw invalid();
  const draftsOnly = mode === "drafts";
  const batch: Batch = {
    nativeReceipt: mode === "receipt",
    reads: new Map(),
    monthly: new Map(),
    writes: new Map(),
    balances: new Map(),
    priorStock: new Set(),
  };
  const load = async (table: Table, ids: string[]) => {
    const unique = [...new Set(ids)],
      index = new Map<string, RowDataPacket[]>();
    for (let start = 0; start < unique.length; start += 200) {
      const part = unique.slice(start, start + 200),
        [rows] = await c.execute<RowDataPacket[]>(
          `SELECT * FROM ${table} WHERE ${fields[table]} IN (${part.map(() => "?").join(",")}) ORDER BY ${fields[table]} FOR UPDATE`,
          part,
        );
      for (const row of rows) {
        const key = String(row[fields[table]]),
          group = index.get(key) ?? [];
        group.push(row);
        index.set(key, group);
      }
    }
    batch.reads.set(table, index);
    return [...index.values()].flat();
  };
  const ops = await load("erp_operations", operationIds);
  if (ops.length !== operationIds.length) throw invalid();
  const documents = new Set<string>();
  for (const op of ops) {
    const key = op.order_id != null ? `sale:${op.order_id}` : `receipt:${op.receipt_id}`;
    if (
      (draftsOnly
        ? op.action !== "create" || op.order_id == null || op.receipt_id != null
        : mode === "receipt"
          ? op.action !== "receipt_create" || op.receipt_id == null || op.order_id != null
          : op.action !== "imports.document") ||
      String(op.state) !== "1" ||
      String(op.from_revision) !== "0" ||
      String(op.to_revision) !== "1" ||
      op.from_order_version_id != null ||
      op.from_receipt_version_id != null ||
      op.adjustment_id != null ||
      documents.has(key)
    )
      throw invalid();
    documents.add(key);
  }
  for (const [doc, header, version, lines, current, from, to] of [
    [
      "order_id",
      "sales_orders",
      "sales_order_versions",
      "sales_line_versions",
      "erp_order_current",
      "from_order_version_id",
      "to_order_version_id",
    ],
    [
      "receipt_id",
      "stock_receipts",
      "receipt_versions",
      "receipt_line_versions",
      "erp_receipt_current",
      "from_receipt_version_id",
      "to_receipt_version_id",
    ],
    [
      "adjustment_id",
      "stock_adjustments",
      "adjustment_versions",
      "adjustment_line_versions",
      null,
      "from_adjustment_version_id",
      "to_adjustment_version_id",
    ],
  ] as const) {
    const selected = ops.filter((o) => o[doc] != null),
      ids = selected.map((o) => String(o[doc])),
      versions = selected.flatMap((o) => [o[from], o[to]].filter((v) => v != null).map(String));
    await load(header, ids);
    const headers = await load(version, versions);
    if (draftsOnly && headers.some((v) => String(v.status) !== "0")) throw invalid();
    const children = draftsOnly ? [] : await load(lines, versions);
    if (current) await load(current, ids);
    if (doc === "order_id") {
      if (draftsOnly) {
        // New draft orders have no movements or monthly revenue.
        await load("erp_aggregate_control", ["1"]);
        continue;
      }
      const customerKeys = new Map<string, [string, string]>(),
        productKeys = new Map<string, [string, string]>(),
        byVersion = new Map(headers.map((h) => [String(h.id), h]));
      for (const h of headers)
        if (h.customer_id != null) {
          const month = projectionMonth(h.occurred_at);
          customerKeys.set(`${h.customer_id}|${month}`, [
            String(h.customer_id).toLowerCase(),
            month,
          ]);
        }
      for (const line of children) {
        const h = byVersion.get(String(line.order_version_id));
        if (!h) throw invalid();
        const month = projectionMonth(h.occurred_at);
        productKeys.set(`${line.report_key_id}|${month}`, [String(line.report_key_id), month]);
      }
      const controls = await load("erp_aggregate_control", ["1"]);
      if (controls.length !== 1) throw invalid();
      for (const [table, field, keys] of [
        ["erp_customer_month", "customer_id", [...customerKeys.values()]],
        ["erp_product_month", "report_key_id", [...productKeys.values()]],
      ] as const) {
        for (let start = 0; start < keys.length; start += 200) {
          const part = keys.slice(start, start + 200),
            [rows] = await c.execute<RowDataPacket[]>(
              `SELECT * FROM ${table} WHERE generation_id=? AND (${field},month_start) IN (${part.map(() => `(${field === "report_key_id" ? "CAST(? AS UNSIGNED)" : "?"},?)`).join(",")}) ORDER BY ${field},month_start FOR UPDATE`,
              [controls[0].active_generation_id, ...part.flat()],
            );
          for (const row of rows)
            batch.monthly.set(monthlyKey(table, String(row[field]), String(row.month_start)), row);
        }
      }
    }
  }
  const skus = [
    ...new Set(
      [...batch.reads.entries()]
        .filter(([table]) => ["sales_line_versions", "receipt_line_versions"].includes(table))
        .flatMap(([, rows]) => [...rows.values()].flat())
        .filter((row) => row.sales_item_id != null)
        .map((row) => String(row.sales_item_id)),
    ),
  ].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
  const generation = String(
    batch.reads.get("erp_aggregate_control")!.get("1")![0].active_generation_id,
  );
  for (let start = 0; start < skus.length; start += 200) {
    const part = skus.slice(start, start + 200),
      [rows] = await c.execute<RowDataPacket[]>(
        `SELECT sales_item_id,on_hand FROM erp_stock_balances WHERE generation_id=? AND sales_item_id IN (${part.map(() => "?").join(",")}) ORDER BY sales_item_id FOR UPDATE`,
        [generation, ...part],
      );
    for (const row of rows) batch.balances.set(`${generation}:${row.sales_item_id}`, row);
    const missing = part.filter((id) => !batch.balances.has(`${generation}:${id}`));
    if (missing.length) {
      const [prior] = await c.execute<RowDataPacket[]>(
        `SELECT DISTINCT sales_item_id FROM stock_movements WHERE sales_item_id IN (${missing.map(() => "?").join(",")}) LOCK IN SHARE MODE`,
        missing,
      );
      for (const row of prior) batch.priorStock.add(String(row.sales_item_id));
    }
  }
  batches.set(c, batch);
  try {
    const result = await work();
    for (const [table, target] of batch.writes) {
      const rows = [...target.rows.values()];
      let part: ProjectionValue[][] = [],
        bytes = 0;
      const flush = async () => {
        if (!part.length) return;
        await c.execute(
          `INSERT INTO ${table}(${target.keys.join(",")}) VALUES ${part.map(() => `(${target.keys.map(() => "?").join(",")})`).join(",")}${
            target.upsert
              ? " ON DUPLICATE KEY UPDATE " +
                target.keys
                  .slice(1)
                  .map((k) => `${k}=VALUES(${k})`)
                  .join(",")
              : ""
          }`,
          part.flat(),
        );
        part = [];
        bytes = 0;
      };
      for (const row of rows) {
        const size = Buffer.byteLength(JSON.stringify(row));
        if (part.length && (part.length === 200 || bytes + size > 1048576)) await flush();
        part.push(row);
        bytes += size;
      }
      await flush();
    }
    return result;
  } finally {
    batches.delete(c);
  }
}
