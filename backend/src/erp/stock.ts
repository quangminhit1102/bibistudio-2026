import { issuedBySku, saleDelta } from "./stock-floor";
import { randomUUID } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { resolvePrincipal, type UserRow } from "../auth/repository";
import { hasPermission } from "../authorization/permissions";
import { ApiError } from "../http/errors";
import type { BusinessId, Effect, InternalId } from "./contracts";
import { formatDecimal, parseDecimal } from "./decimal";
import { requireErpPermission, requireErpTransaction } from "./transaction";
import {
  projectionRows,
  queueProjection,
  projectionBalance,
  queueImportMovement,
  type ProjectionValue,
} from "./projection-batch";

const stockSpec = { precision: 38, scale: 4 };
const fail = () =>
  new ApiError(409, "STOCK_ALLOCATION_CONFLICT", "Phân bổ kho không khớp thao tác");
type Allocation = {
  id: string;
  version: string;
  sku: string;
  qty: bigint;
  role: number;
  name: string;
};

export type ExpectedNegative = { itemId: string; before: string; after: string; shortage?: string };
export async function applyStockDelta(
  c: PoolConnection,
  operationId: BusinessId,
  deltas: Effect[],
  allowNegative = true,
  expectedNegatives?: readonly ExpectedNegative[],
): Promise<Effect[]> {
  const { actorId, now, principal: authorizedPrincipal } = await requireErpTransaction(c);
  const [op] = await projectionRows(c, "erp_operations", operationId, true);
  if (!op || op.actor_identity !== actorId || !op.data_revision) throw fail();
  const types = [
    {
      doc: "order_id",
      from: "from_order_version_id",
      to: "to_order_version_id",
      version: "sales_order_versions",
      lines: "sales_line_versions",
      parent: "order_version_id",
      alloc: "sale_movement_allocations",
      line: "sales_line_version_id",
      source: "sale",
      header: "sales_orders",
    },
    {
      doc: "receipt_id",
      from: "from_receipt_version_id",
      to: "to_receipt_version_id",
      version: "receipt_versions",
      lines: "receipt_line_versions",
      parent: "version_id",
      alloc: "receipt_movement_allocations",
      line: "receipt_line_version_id",
      source: "receipt",
      header: "stock_receipts",
    },
    {
      doc: "adjustment_id",
      from: "from_adjustment_version_id",
      to: "to_adjustment_version_id",
      version: "adjustment_versions",
      lines: "adjustment_line_versions",
      parent: "version_id",
      alloc: "adjustment_movement_allocations",
      line: "adjustment_line_version_id",
      source: "adjust",
      header: "stock_adjustments",
    },
  ] as const;
  const matches = types.filter((t) => op[t.doc] != null);
  if (matches.length !== 1) throw fail();
  const t = matches[0];
  if (!op[t.to]) throw fail();
  const [header] = await projectionRows(c, t.header, String(op[t.doc]));
  if (
    !header ||
    header.public_id !== op.target_identity ||
    (op[t.from] == null && String(op.from_revision) !== "0")
  )
    throw fail();
  const allocations: Allocation[] = [];
  let occurredAt: string | Date = now;
  for (const [role, version] of [
    [0, op[t.from]],
    [1, op[t.to]],
  ]) {
    if (!version) continue;
    const [v] = await projectionRows(c, t.version, String(version));
    if (!v || v[t.doc] !== op[t.doc]) throw fail();
    if (
      String(v.revision) !== String(role === 0 ? op.from_revision : op.to_revision) ||
      (role === 1 && v.operation_id !== op.id)
    )
      throw fail();
    if (role === 1) occurredAt = v.occurred_at;
    if (
      String(v.status) !== "1" ||
      (t.source === "sale" && String(v.visible) !== "1") ||
      String(v.non_posting) === "1"
    )
      continue;
    const lines = await projectionRows(c, t.lines, String(version));
    for (const line of lines) {
      if (line.sales_item_id == null || String(line.non_posting) === "1") continue;
      const sign =
        t.source === "sale" || (t.source === "adjust" && String(v.direction) === "0") ? -1n : 1n;
      const qty = parseDecimal(line.qty, stockSpec) * sign * (role === 0 ? -1n : 1n);
      if (qty !== 0n)
        allocations.push({
          id: String(line.id),
          version: String(version),
          sku: String(line.sales_item_id),
          qty,
          role: Number(role),
          name: line.name_snapshot,
        });
    }
  }
  const expected = new Map<string, bigint>();
  for (const a of allocations) expected.set(a.sku, (expected.get(a.sku) ?? 0n) + a.qty);
  for (const [sku, qty] of expected) if (qty === 0n) expected.delete(sku);
  const actual = new Map<string, bigint>();
  for (const d of deltas) {
    if (actual.has(d.salesItemId)) throw fail();
    const qty = parseDecimal(d.qty, stockSpec);
    if (qty === 0n) throw fail();
    actual.set(d.salesItemId, qty);
  }
  if (actual.size !== expected.size || [...expected].some(([sku, qty]) => actual.get(sku) !== qty))
    throw fail();
  const [control] = await projectionRows(c, "erp_aggregate_control", "1");
  if (!control) throw fail();
  let principal = authorizedPrincipal;
  if (!principal) {
    const [users] = await c.execute<UserRow[]>("SELECT * FROM users WHERE id=?", [actorId]);
    principal = await resolvePrincipal(c, users[0]);
  }
  // A historical reference is not a destination for returned inventory.
  if (op[t.from] != null && expected.size) {
    const [[archived]] = await c.query<RowDataPacket[]>(
      "SELECT id FROM sales_items WHERE id IN (?) AND deleted_at IS NOT NULL AND legacy_identity LIKE 'history:%' LIMIT 1 FOR UPDATE",
      [[...expected.keys()]],
    );
    if (archived)
      throw new ApiError(
        409,
        "STOCK_HISTORY_ONLY",
        "Sản phẩm đã xóa. Không thể thay đổi tồn kho của sản phẩm này.",
      );
  }
  const issued =
    t.source === "sale" && op[t.from] != null
      ? await issuedBySku(c, op.order_id)
      : new Map<string, bigint>();
  const posted: Effect[] = [];
  const reviewed = new Map(expectedNegatives?.map((row) => [row.itemId, row]));
  if (expectedNegatives && reviewed.size !== expectedNegatives.length) throw fail();
  for (const sku of [...expected.keys()].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1))) {
    let balance = projectionBalance(c, String(control.active_generation_id), sku);
    if (!balance) {
      [[balance]] = await c.execute<RowDataPacket[]>(
        "SELECT on_hand FROM erp_stock_balances WHERE generation_id=? AND sales_item_id=? FOR UPDATE",
        [control.active_generation_id, sku],
      );
      if (!balance) {
        const [[prior]] = await c.execute<RowDataPacket[]>(
          "SELECT id FROM stock_movements WHERE sales_item_id=? LIMIT 1 LOCK IN SHARE MODE",
          [sku],
        );
        if (prior)
          throw new ApiError(
            409,
            "STOCK_REBUILD_REQUIRED",
            "Thiếu số dư cho SKU đã có lịch sử kho; cần đối soát",
          );
        await c.execute(
          "INSERT IGNORE INTO erp_stock_balances(generation_id,sales_item_id,on_hand,data_revision) VALUES(?,?,0,0)",
          [control.active_generation_id, sku],
        );
        [[balance]] = await c.execute<RowDataPacket[]>(
          "SELECT on_hand FROM erp_stock_balances WHERE generation_id=? AND sales_item_id=? FOR UPDATE",
          [control.active_generation_id, sku],
        );
      }
    }
    const before = parseDecimal(balance.on_hand, stockSpec);
    const requested = expected.get(sku)!;
    const sale = t.source === "sale";
    const perSku = allocations.filter((a) => a.sku === sku);
    const previous = perSku.reduce((q, a) => (a.role === 0 ? q + a.qty : q), 0n);
    const used = issued.get(sku) ?? 0n;
    const { delta, shortage } = sale
      ? saleDelta(before, previous, previous - requested, used)
      : { delta: requested, shortage: 0n };
    const after = before + delta;
    const afterText = formatDecimal(after, 4);
    parseDecimal(afterText, stockSpec);
    const needsApproval = sale && requested < 0n && requested + before < 0n;
    if (after < 0n || needsApproval || reviewed.size) {
      const [[item]] = await c.execute<RowDataPacket[]>(
        "SELECT public_id itemId,name,barcode,code FROM sales_items WHERE id=?",
        [sku],
      );
      const approval = reviewed.get(item.itemId);
      const allowed =
        needsApproval &&
        allowNegative &&
        op.reason?.trim() &&
        (expectedNegatives === undefined
          ? hasPermission(principal, "stock.override")
          : approval &&
            approval.shortage === formatDecimal(shortage, 4) &&
            parseDecimal(approval.before, stockSpec) === before &&
            parseDecimal(approval.after, stockSpec) === after);
      if (
        after < 0n ||
        (needsApproval && op.action === "imports.document") ||
        (needsApproval ? !allowed : !!approval)
      )
        throw new ApiError(409, "STOCK_CONFLICT", "Không đủ tồn kho. Kiểm tra lại số lượng.", {
          ...item,
          before: formatDecimal(before, 4),
          delta: formatDecimal(requested, 4),
          after: formatDecimal(before + requested, 4),
        });
      if (needsApproval && expectedNegatives === undefined)
        await requireErpPermission(c, "stock.override");
      reviewed.delete(item.itemId);
    }
    if (!delta) continue;
    if (sale) {
      // Allocate only physical quantities. Missing units have no movement.
      const remaining = [used, used - delta];
      for (const a of perSku) {
        const q = a.qty < 0n ? -a.qty : a.qty;
        const n = q < remaining[a.role] ? q : remaining[a.role];
        remaining[a.role] -= n;
        a.qty = a.role === 0 ? n : -n;
      }
      if (remaining.some((n) => n !== 0n)) throw fail();
    }
    posted.push({ salesItemId: sku as InternalId, qty: formatDecimal(delta, 4) });
    const movement = randomUUID();
    const movementKeys = [
      "id",
      "product_name",
      "sales_item_id",
      t.doc,
      "operation_id",
      "event_key",
      "delta",
      "stock_before",
      "stock_after",
      "reason",
      "source",
      "actor_id",
      "actor_name",
      "created_at",
      "occurred_at",
      "posted_at",
    ];
    const movementValues = [
      movement,
      perSku[0].name,
      sku,
      op[t.doc],
      op.id,
      `${operationId}:${sku}`,
      formatDecimal(delta, 4),
      formatDecimal(before, 4),
      afterText,
      op.reason,
      t.source,
      actorId,
      principal.displayName,
      now,
      occurredAt,
      now,
    ];
    if (
      !queueImportMovement(
        c,
        Object.fromEntries(movementKeys.map((key, i) => [key, movementValues[i]])),
      )
    )
      await c.execute(
        `INSERT INTO stock_movements(id,product_name,sales_item_id,${t.doc},operation_id,event_key,delta,stock_before,stock_after,reason,source,actor_id,actor_name,created_at,occurred_at,posted_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          movement,
          perSku[0].name,
          sku,
          op[t.doc],
          op.id,
          `${operationId}:${sku}`,
          formatDecimal(delta, 4),
          formatDecimal(before, 4),
          afterText,
          op.reason,
          t.source,
          actorId,
          principal.displayName,
          now,
          occurredAt,
          now,
        ],
      );
    const allocationKeys = [
      "movement_id",
      t.line,
      "version_id",
      t.doc,
      "sales_item_id",
      "operation_id",
      "version_role",
      "allocated_delta",
    ];
    const pending: ProjectionValue[][] = [];
    for (const a of perSku) {
      if (!a.qty) continue;
      const values = [
        movement,
        a.id,
        a.version,
        op[t.doc],
        sku,
        op.id,
        a.role,
        formatDecimal(a.qty, 4),
      ];
      if (
        !queueProjection(c, t.alloc, allocationKeys, values, `${movement}:${a.id}:${a.role}`, false)
      )
        pending.push(values);
    }
    for (let start = 0; start < pending.length; start += 200) {
      const part = pending.slice(start, start + 200);
      await c.execute(
        `INSERT INTO ${t.alloc}(${allocationKeys.join(",")}) VALUES ${part.map(() => "(?,?,?,?,?,?,?,?)").join(",")}`,
        part.flat(),
      );
    }
    if (
      !queueProjection(
        c,
        "erp_stock_balances",
        ["generation_id", "sales_item_id", "on_hand", "last_operation_id", "data_revision"],
        [control.active_generation_id, sku, afterText, op.id, op.data_revision],
        `${control.active_generation_id}:${sku}`,
      )
    )
      await c.execute(
        "UPDATE erp_stock_balances SET on_hand=?,last_operation_id=?,data_revision=? WHERE generation_id=? AND sales_item_id=?",
        [afterText, op.id, op.data_revision, control.active_generation_id, sku],
      );
  }
  if (reviewed.size)
    throw new ApiError(409, "STOCK_CONFLICT", "Tác động kho đã thay đổi. Vui lòng xem lại.");
  return posted;
}
