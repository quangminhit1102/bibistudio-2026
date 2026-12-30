import { createHash, randomUUID } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { AuthPrincipal } from "../auth/service";
import { writeAudit } from "../audit/repository";
import { ApiError } from "../http/errors";
import type { BusinessId, EngineContext, InternalId } from "./contracts";
import { formatDecimal, parseDecimal, SUBTOTAL } from "./decimal";
import { revenueBuckets, revenueDifference, stockQuantity, type RevenueBucket } from "./revenue";
import { requireErpTransaction, withErpWrite } from "./transaction";

type Options = { chunkSize: number; cancelled: () => boolean; activate?: boolean };
type Cursor = { revision: string; id: string };
type Pinned = {
  runId: BusinessId;
  id: string;
  generation: string;
  active: string;
  publication: string | null;
  base: string;
};
const maxId = "18446744073709551615";
const stale = () => new ApiError(409, "REBUILD_CONTEXT_CHANGED", "Nguồn đối soát đã thay đổi");
const cancelled = () => new ApiError(409, "REBUILD_CANCELLED", "Đã hủy đối soát");

async function insertedId(c: PoolConnection): Promise<string> {
  const [[row]] = await c.query<RowDataPacket[]>("SELECT CAST(LAST_INSERT_ID() AS CHAR) id");
  return row.id;
}

async function shadow(
  c: PoolConnection,
  run: string,
  b: {
    kind: number;
    key: string;
    identity: string;
    month?: string;
    amount: bigint;
    qty: bigint;
    count: bigint;
  },
): Promise<void> {
  const [[old]] = await c.execute<RowDataPacket[]>(
    "SELECT * FROM erp_rebuild_rows WHERE run_id=? AND kind=? AND entity_key=? FOR UPDATE",
    [run, b.kind, b.key],
  );
  const qty = formatDecimal(parseDecimal(old?.qty ?? "0", stockQuantity) + b.qty, 4);
  const customer = formatDecimal(
    parseDecimal(old?.customer_subtotal ?? "0", SUBTOTAL) + (b.kind === 1 ? b.amount : 0n),
    8,
  );
  const product = formatDecimal(
    parseDecimal(old?.line_subtotal ?? "0", SUBTOTAL) + (b.kind === 2 ? b.amount : 0n),
    8,
  );
  const count = BigInt(old?.order_count ?? "0") + b.count;
  if (count < 0n || count > BigInt(maxId)) throw stale();
  parseDecimal(qty, stockQuantity);
  parseDecimal(customer, SUBTOTAL);
  parseDecimal(product, SUBTOTAL);
  await c.execute(
    "INSERT INTO erp_rebuild_rows(run_id,kind,entity_key,customer_id,report_key_id,sales_item_id,month_start,qty,customer_subtotal,line_subtotal,order_count) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE qty=VALUES(qty),customer_subtotal=VALUES(customer_subtotal),line_subtotal=VALUES(line_subtotal),order_count=VALUES(order_count)",
    [
      run,
      b.kind,
      b.key,
      b.kind === 1 ? b.identity : null,
      b.kind === 2 ? b.identity : null,
      b.kind === 0 ? b.identity : null,
      b.month ?? null,
      qty,
      customer,
      product,
      String(count),
    ],
  );
}

async function addRevenue(c: PoolConnection, run: string, values: RevenueBucket[]) {
  for (const value of values) await shadow(c, run, value);
}

async function addStock(c: PoolConnection, run: string, sku: string, qty: string) {
  await shadow(c, run, {
    kind: 0,
    key: sku.padStart(20, "0"),
    identity: sku,
    amount: 0n,
    qty: parseDecimal(qty, stockQuantity),
    count: 0n,
  });
}

async function control(c: PoolConnection, pinned: Pinned) {
  const [[row]] = await c.query<RowDataPacket[]>("SELECT * FROM erp_aggregate_control WHERE id=1");
  if (
    !row ||
    row.active_generation_id !== pinned.active ||
    (row.publication_id ?? null) !== pinned.publication ||
    row.maintenance_job_id !== null
  )
    throw stale();
  return row;
}

async function checkpoint(c: PoolConnection, p: Pinned, phase: string, cursor: unknown) {
  await c.execute("UPDATE erp_rebuild_runs SET checkpoint=? WHERE id=?", [
    JSON.stringify({ phase, cursor }),
    p.id,
  ]);
}

async function livePage(
  c: PoolConnection,
  kind: number,
  generation: string,
  cursor: string,
  size: number,
): Promise<RowDataPacket[]> {
  const parts = cursor.split("|");
  if (kind === 0) {
    return (
      await c.query<RowDataPacket[]>(
        "SELECT LPAD(CAST(sales_item_id AS CHAR),20,'0') entity_key,on_hand qty,last_operation_id,data_revision FROM erp_stock_balances WHERE generation_id=? AND sales_item_id>? ORDER BY sales_item_id LIMIT ?",
        [generation, cursor ? String(BigInt(cursor)) : "0", size],
      )
    )[0];
  }
  const customer = kind === 1;
  const table = customer ? "erp_customer_month" : "erp_product_month";
  const identity = customer ? "customer_id" : "report_key_id";
  const id = cursor ? (customer ? parts[0] : String(BigInt(parts[0]))) : customer ? "" : "0";
  return (
    await c.query<RowDataPacket[]>(
      `SELECT CONCAT(${customer ? `LOWER(${identity})` : `LPAD(CAST(${identity} AS CHAR),20,'0')`},'|',CAST(month_start AS CHAR)) entity_key,${customer ? "customer_subtotal" : "line_subtotal,qty"},order_count,data_revision FROM ${table} WHERE generation_id=? AND (${identity}>? OR (${identity}=? AND month_start>?)) ORDER BY ${identity},month_start LIMIT ?`,
      [generation, id, id, parts[1] ?? "1000-01-01", size],
    )
  )[0];
}

function amounts(row: RowDataPacket | undefined, kind: number): string[] {
  if (kind === 0) return [formatDecimal(parseDecimal(row?.qty ?? "0", stockQuantity), 4)];
  if (kind === 1)
    return [
      formatDecimal(parseDecimal(row?.customer_subtotal ?? "0", SUBTOTAL), 8),
      String(row?.order_count ?? "0"),
    ];
  return [
    formatDecimal(parseDecimal(row?.line_subtotal ?? "0", SUBTOTAL), 8),
    formatDecimal(parseDecimal(row?.qty ?? "0", stockQuantity), 4),
    String(row?.order_count ?? "0"),
  ];
}

async function lastLedgerOperation(c: PoolConnection, sku: string, revision: string) {
  const [[last]] = await c.execute<RowDataPacket[]>(
    "SELECT o.id,o.data_revision FROM stock_movements m JOIN erp_operations o ON o.id=m.operation_id WHERE m.sales_item_id=? AND o.data_revision<=? ORDER BY o.data_revision DESC,m.id DESC LIMIT 1",
    [sku, revision],
  );
  return last;
}

async function compareGeneration(
  c: PoolConnection,
  p: Pinned,
  generation: string,
  kind: number,
  cursor: string,
  size: number,
  revision: string,
  exactRows = false,
) {
  const [expected] = await c.query<RowDataPacket[]>(
    "SELECT * FROM erp_rebuild_rows WHERE run_id=? AND kind=? AND entity_key>? ORDER BY entity_key LIMIT ?",
    [p.id, kind, cursor, size],
  );
  const actual = await livePage(c, kind, generation, cursor, size);
  const keys = [...new Set([...expected, ...actual].map((r) => String(r.entity_key)))]
    .sort()
    .slice(0, size);
  let errors = 0,
    count = 0;
  const evidence = [];
  for (const key of keys) {
    const e = expected.find((r) => r.entity_key === key),
      a = actual.find((r) => r.entity_key === key);
    const values = amounts(e, kind);
    if (e) count++;
    let invalid =
      JSON.stringify(values) !== JSON.stringify(amounts(a, kind)) ||
      (exactRows && Boolean(e) !== Boolean(a)) ||
      (kind === 0 && Boolean(e) && !a);
    if (a) {
      if (
        exactRows
          ? BigInt(a.data_revision) !== BigInt(revision)
          : BigInt(a.data_revision) > BigInt(revision)
      )
        invalid = true;
      if (kind === 0) {
        const last = await lastLedgerOperation(c, String(BigInt(key)), revision);
        if (
          (a.last_operation_id ?? null) !== (last?.id ?? null) ||
          (last && BigInt(a.data_revision) < BigInt(last.data_revision))
        )
          invalid = true;
      }
    }
    if (invalid) errors++;
    evidence.push([kind, key, values]);
  }
  return { last: keys.at(-1), errors, count, evidence };
}

async function compareCurrent(
  c: PoolConnection,
  kind: "order" | "receipt",
  after: string,
  size: number,
  revision: string,
) {
  const sale = kind === "order";
  const header = sale ? "sales_orders" : "stock_receipts";
  const versions = sale ? "sales_order_versions" : "receipt_versions";
  const doc = sale ? "order_id" : "receipt_id";
  const to = sale ? "to_order_version_id" : "to_receipt_version_id";
  const [headers] = await c.query<RowDataPacket[]>(
    `SELECT id,public_id,current_version_id,revision FROM ${header} WHERE id>? ORDER BY id LIMIT ?`,
    [after, size],
  );
  let mismatches = 0;
  for (const h of headers) {
    const [[op]] = await c.execute<RowDataPacket[]>(
      `SELECT * FROM erp_operations WHERE ${doc}=? AND data_revision<=? ORDER BY data_revision DESC,id DESC LIMIT 1`,
      [h.id, revision],
    );
    const [[current]] = await c.execute<RowDataPacket[]>(
      `SELECT * FROM erp_${kind}_current WHERE ${doc}=?`,
      [h.id],
    );
    if (!op) {
      if (current || h.current_version_id !== null) mismatches++;
      continue;
    }
    const [[v]] = await c.execute<RowDataPacket[]>(
      `SELECT * FROM ${versions} WHERE id=? AND ${doc}=?`,
      [op[to], h.id],
    );
    if (
      !v ||
      !current ||
      op.target_identity !== h.public_id ||
      v.operation_id !== op.id ||
      h.current_version_id !== v.id ||
      String(h.revision) !== String(v.revision)
    ) {
      mismatches++;
      continue;
    }
    const expected = {
      current_version_id: v.id,
      status: v.status,
      occurred_at: v.occurred_at,
      revision: v.revision,
      data_revision: op.data_revision,
      ...(sale
        ? {
            customer_id: v.customer_id === null ? null : String(v.customer_id).toLowerCase(),
            visible: v.visible,
            customer_subtotal: v.customer_subtotal,
            line_subtotal: v.line_subtotal,
          }
        : {}),
    };
    if (
      Object.entries(expected).some(
        ([key, value]) =>
          (key === "customer_id" && current[key] !== null
            ? String(current[key]).toLowerCase()
            : String(current[key])) !== String(value),
      )
    )
      mismatches++;
  }
  return { mismatches, last: headers.at(-1)?.id as string | undefined };
}

export async function rebuildErp(
  ctx: EngineContext,
  actor: AuthPrincipal,
  options: Options,
): Promise<{ runId: BusinessId; mismatches: number; dataRevision: InternalId }> {
  if (
    !options ||
    !Number.isSafeInteger(options.chunkSize) ||
    options.chunkSize < 1 ||
    options.chunkSize > 1000 ||
    (options.activate !== undefined && typeof options.activate !== "boolean") ||
    typeof options.cancelled !== "function"
  )
    throw new ApiError(400, "INVALID_REBUILD", "Kích thước lô không hợp lệ");
  actor = structuredClone(actor);
  const size = options.chunkSize;
  const activate = options.activate === true;
  const p = await withErpWrite(ctx, actor, "imports.reconcile", async (c) => {
    const { actorId, now } = await requireErpTransaction(c);
    const [[ctl]] = await c.query<RowDataPacket[]>(
      "SELECT * FROM erp_aggregate_control WHERE id=1 FOR UPDATE",
    );
    if (!ctl || ctl.maintenance_job_id !== null) throw stale();
    const runId = randomUUID() as BusinessId;
    await c.execute(
      "INSERT INTO erp_aggregate_generations(public_id,state,base_data_revision) VALUES(?,0,?)",
      [randomUUID(), ctl.data_revision],
    );
    const generation = await insertedId(c);
    await c.execute(
      "INSERT INTO erp_rebuild_runs(public_id,generation_id,owner_id,pinned_publication_id,base_data_revision,tail_data_revision,created_at) VALUES(?,?,?,?,?,?,?)",
      [runId, generation, actorId, ctl.publication_id, ctl.data_revision, ctl.data_revision, now],
    );
    const id = await insertedId(c);
    await writeAudit(c, {
      actorId,
      action: "erp.rebuild.start",
      targetType: "erp_rebuild",
      targetId: runId,
    });
    return {
      runId,
      id,
      generation,
      active: ctl.active_generation_id as string,
      publication: ctl.publication_id as string | null,
      base: ctl.data_revision as string,
    };
  });
  const step = async <T>(work: (c: PoolConnection) => Promise<T>) => {
    const checkCancelled = () => {
      if (options.cancelled()) throw cancelled();
    };
    checkCancelled();
    return withErpWrite(
      ctx,
      actor,
      "imports.reconcile",
      async (c) => {
        checkCancelled();
        const { actorId } = await requireErpTransaction(c);
        const [[run]] = await c.execute<RowDataPacket[]>(
          "SELECT owner_id,state FROM erp_rebuild_runs WHERE id=? FOR UPDATE",
          [p.id],
        );
        if (!run || run.owner_id !== actorId || String(run.state) !== "0") throw stale();
        await control(c, p);
        return work(c);
      },
      { beforeCommit: checkCancelled },
    );
  };
  try {
    let order = "0";
    for (;;) {
      const last = await step(async (c) => {
        const [rows] = await c.query<RowDataPacket[]>(
          "SELECT v.id,v.order_id FROM sales_order_versions v JOIN erp_operations o ON o.id=v.operation_id AND o.to_order_version_id=v.id WHERE v.order_id>? AND o.data_revision<=? AND NOT EXISTS(SELECT 1 FROM erp_operations n WHERE n.order_id=v.order_id AND n.data_revision<=? AND (n.data_revision>o.data_revision OR (n.data_revision=o.data_revision AND n.id>o.id))) ORDER BY v.order_id LIMIT ?",
          [order, p.base, p.base, size],
        );
        for (const row of rows) await addRevenue(c, p.id, await revenueBuckets(c, row.id));
        await checkpoint(c, p, "orders", rows.at(-1)?.order_id ?? order);
        return rows.at(-1)?.order_id as string | undefined;
      });
      if (!last) break;
      order = last;
    }
    let movement = "";
    for (;;) {
      const last = await step(async (c) => {
        const [rows] = await c.query<RowDataPacket[]>(
          "SELECT m.id,m.sales_item_id,m.delta FROM stock_movements m JOIN erp_operations o ON o.id=m.operation_id WHERE m.sales_item_id IS NOT NULL AND o.data_revision<=? AND m.id>? ORDER BY m.id LIMIT ?",
          [p.base, movement, size],
        );
        for (const row of rows) await addStock(c, p.id, String(row.sales_item_id), row.delta);
        await checkpoint(c, p, "stock", rows.at(-1)?.id ?? movement);
        return rows.at(-1)?.id as string | undefined;
      });
      if (!last) break;
      movement = last;
    }
    let tail: Cursor = { revision: p.base, id: maxId };
    for (;;) {
      let candidate: string;
      for (;;) {
        const page = await step(async (c) => {
          const ctl = await control(c, p);
          const [ops] = await c.query<RowDataPacket[]>(
            "SELECT * FROM erp_operations WHERE (data_revision>? OR (data_revision=? AND id>?)) AND data_revision<=? ORDER BY data_revision,id LIMIT ?",
            [tail.revision, tail.revision, tail.id, ctl.data_revision, size],
          );
          for (const op of ops) {
            if (op.order_id !== null)
              await addRevenue(
                c,
                p.id,
                revenueDifference(
                  await revenueBuckets(c, op.from_order_version_id),
                  await revenueBuckets(c, op.to_order_version_id),
                ),
              );
            const [stock] = await c.execute<RowDataPacket[]>(
              "SELECT sales_item_id,delta FROM stock_movements WHERE operation_id=? AND sales_item_id IS NOT NULL",
              [op.id],
            );
            for (const row of stock) await addStock(c, p.id, String(row.sales_item_id), row.delta);
          }
          const last = ops.at(-1);
          const next = last
            ? { revision: String(last.data_revision), id: String(last.id) }
            : { revision: String(ctl.data_revision), id: maxId };
          await checkpoint(c, p, "tail", next);
          await c.execute("UPDATE erp_rebuild_runs SET tail_data_revision=? WHERE id=?", [
            next.revision,
            p.id,
          ]);
          return { next, empty: ops.length === 0 };
        });
        tail = page.next;
        if (page.empty) {
          candidate = tail.revision;
          break;
        }
      }
      let mismatches = 0,
        rowCount = 0,
        changed = false;
      const digest = createHash("sha256");
      for (const kind of [0, 1, 2]) {
        let cursor = "";
        for (;;) {
          const page = await step(async (c) => {
            if (String((await control(c, p)).data_revision) !== candidate) return null;
            return compareGeneration(c, p, p.active, kind, cursor, size, candidate);
          });
          if (page === null) {
            changed = true;
            break;
          }
          mismatches += page.errors;
          rowCount += page.count;
          for (const row of page.evidence) digest.update(JSON.stringify(row) + "\n");
          if (!page.last) break;
          cursor = page.last;
        }
        if (changed) break;
      }
      if (changed) continue;
      for (const kind of ["order", "receipt"] as const) {
        let after = "0";
        for (;;) {
          const page = await step(async (c) => {
            if (String((await control(c, p)).data_revision) !== candidate) return null;
            return compareCurrent(c, kind, after, size, candidate);
          });
          if (page === null) {
            changed = true;
            break;
          }
          mismatches += page.mismatches;
          if (!page.last) break;
          after = page.last;
        }
        if (changed) break;
      }
      if (changed) continue;
      if (activate && mismatches === 0) {
        for (const kind of [0, 1, 2]) {
          let cursor = "";
          for (;;) {
            const page = await step(async (c) => {
              if (String((await control(c, p)).data_revision) !== candidate) return null;
              const [rows] = await c.query<RowDataPacket[]>(
                "SELECT * FROM erp_rebuild_rows WHERE run_id=? AND kind=? AND entity_key>? ORDER BY entity_key LIMIT ?",
                [p.id, kind, cursor, size],
              );
              for (const row of rows) {
                if (kind === 0) {
                  if (parseDecimal(row.qty, stockQuantity) < 0n)
                    throw new ApiError(
                      409,
                      "STOCK_CONFLICT",
                      "Sổ kho có số dư âm. Cần đối soát trước khi kích hoạt.",
                    );
                  const last = await lastLedgerOperation(c, row.sales_item_id, candidate);
                  await c.execute(
                    "INSERT INTO erp_stock_balances(generation_id,sales_item_id,on_hand,last_operation_id,data_revision) VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE on_hand=VALUES(on_hand),last_operation_id=VALUES(last_operation_id),data_revision=VALUES(data_revision)",
                    [p.generation, row.sales_item_id, row.qty, last?.id ?? null, candidate],
                  );
                } else if (kind === 1) {
                  await c.execute(
                    "INSERT INTO erp_customer_month(generation_id,customer_id,month_start,customer_subtotal,order_count,data_revision) VALUES(?,?,?,?,?,?) ON DUPLICATE KEY UPDATE customer_subtotal=VALUES(customer_subtotal),order_count=VALUES(order_count),data_revision=VALUES(data_revision)",
                    [
                      p.generation,
                      row.customer_id,
                      row.month_start,
                      row.customer_subtotal,
                      row.order_count,
                      candidate,
                    ],
                  );
                } else {
                  await c.execute(
                    "INSERT INTO erp_product_month(generation_id,report_key_id,month_start,line_subtotal,qty,order_count,data_revision) VALUES(?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE line_subtotal=VALUES(line_subtotal),qty=VALUES(qty),order_count=VALUES(order_count),data_revision=VALUES(data_revision)",
                    [
                      p.generation,
                      row.report_key_id,
                      row.month_start,
                      row.line_subtotal,
                      row.qty,
                      row.order_count,
                      candidate,
                    ],
                  );
                }
              }
              await checkpoint(c, p, "materialize", {
                kind,
                cursor: rows.at(-1)?.entity_key ?? cursor,
              });
              return { last: rows.at(-1)?.entity_key as string | undefined };
            });
            if (page === null) {
              changed = true;
              break;
            }
            if (!page.last) break;
            cursor = page.last;
          }
          if (changed) break;
        }
        if (changed) continue;
        for (const kind of [0, 1, 2]) {
          let cursor = "";
          for (;;) {
            const page = await step(async (c) => {
              if (String((await control(c, p)).data_revision) !== candidate) return null;
              return compareGeneration(c, p, p.generation, kind, cursor, size, candidate, true);
            });
            if (page === null) {
              changed = true;
              break;
            }
            mismatches += page.errors;
            if (!page.last) break;
            cursor = page.last;
          }
          if (changed) break;
        }
        if (changed) continue;
      }
      const hash = digest.digest("hex");
      const certified = await step(async (c) => {
        if (String((await control(c, p)).data_revision) !== candidate) return false;
        const { actorId, now } = await requireErpTransaction(c);
        if (options.cancelled()) throw cancelled();
        const activating = activate && mismatches === 0;
        await c.execute(
          "UPDATE erp_aggregate_generations SET state=?,certified_data_revision=?,activated_at=? WHERE id=?",
          [
            mismatches ? 3 : activating ? 1 : 2,
            mismatches ? null : candidate,
            activating ? now : null,
            p.generation,
          ],
        );
        if (activating) {
          await c.execute("UPDATE erp_aggregate_generations SET state=2 WHERE id=?", [p.active]);
          await c.execute("UPDATE erp_aggregate_control SET active_generation_id=? WHERE id=1", [
            p.generation,
          ]);
        }
        await c.execute(
          "UPDATE erp_rebuild_runs SET state=?,tail_data_revision=?,digest=?,row_count=?,mismatch_count=?,evidence=?,certified_at=?,activated_at=? WHERE id=?",
          [
            mismatches ? 2 : 1,
            candidate,
            hash,
            rowCount,
            mismatches,
            JSON.stringify({
              verifyOnly: !activate,
              activeGeneration: p.active,
              publication: p.publication,
              dataRevision: candidate,
            }),
            mismatches ? null : now,
            activating ? now : null,
            p.id,
          ],
        );
        await writeAudit(c, {
          actorId,
          action: mismatches
            ? "erp.rebuild.mismatch"
            : activating
              ? "erp.rebuild.activate"
              : "erp.rebuild.certify",
          targetType: "erp_rebuild",
          targetId: p.runId,
          metadata: {
            reason: activating ? "explicit-clean-activation" : "verify-only",
            changedFields: [
              "stock",
              "customer_month",
              "product_month",
              "order_current",
              "receipt_current",
            ],
          },
        });
        return true;
      });
      if (certified) return { runId: p.runId, mismatches, dataRevision: candidate as InternalId };
    }
  } catch (error) {
    try {
      await withErpWrite(ctx, actor, "imports.reconcile", async (c) => {
        const { actorId } = await requireErpTransaction(c);
        await c.execute(
          "UPDATE erp_rebuild_runs SET state=?,certified_at=NULL WHERE id=? AND state=0",
          [(error as { code?: string }).code === "REBUILD_CANCELLED" ? 3 : 4, p.id],
        );
        await c.execute("UPDATE erp_aggregate_generations SET state=3 WHERE id=? AND state=0", [
          p.generation,
        ]);
        await writeAudit(c, {
          actorId,
          action: "erp.rebuild.stop",
          targetType: "erp_rebuild",
          targetId: p.runId,
        });
      });
    } catch {
      /* An unavailable authorization/connection cannot certify private work. */
    }
    throw error;
  }
}
