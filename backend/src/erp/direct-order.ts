import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { ApiError } from "../http/errors";
import type { DirectDetail, DirectTarget } from "./direct-delete";
import type { AuthorizedErpTransaction as DB } from "./transaction";

const changed = () => new ApiError(409, "DELETE_CHANGED", "Phiếu đã thay đổi. Vui lòng xem lại.");

export async function inspectOrder(c: DB, r: DirectTarget): Promise<DirectDetail> {
  const [[row]] = await c.execute<RowDataPacket[]>(
    `SELECT h.id,h.code,h.revision,h.source,h.business_identity,
     v.status,v.visible,v.customer_subtotal,v.grand_total,v.vat_amount,
     COALESCE(JSON_UNQUOTE(JSON_EXTRACT(v.customer_snapshot,'$.name')),
       JSON_UNQUOTE(JSON_EXTRACT(v.customer_snapshot,'$.value'))) name
     FROM sales_orders h JOIN sales_order_versions v ON v.id=h.current_version_id
       AND v.order_id=h.id AND v.revision=h.revision WHERE h.public_id=? FOR UPDATE`,
    [r.id],
  );
  if (r.kind !== "orders" || !row || Number(row.revision) !== r.revision) throw changed();
  const [[links]] = await c.execute<RowDataPacket[]>(
    `SELECT EXISTS(SELECT 1 FROM legacy_mappings WHERE order_id=? OR business_id=?)
     OR EXISTS(SELECT 1 FROM erp_publication_entities WHERE business_id=?)
     OR EXISTS(SELECT 1 FROM sales_order_versions WHERE order_id=? AND
       (legacy_stored_subtotal IS NOT NULL OR calc_mode=1 OR approval_ref IS NOT NULL)) imported,
     EXISTS(SELECT 1 FROM export_order_refs WHERE order_id=?) exported`,
    [row.id, r.id, r.id, row.id, row.id],
  );
  const status = Number(row.status),
    visible = Boolean(Number(row.visible));
  const block =
    Number(row.source) || row.business_identity || Number(links.imported)
      ? "Phiếu thuộc dữ liệu đối soát, không thể xóa."
      : Number(links.exported)
        ? "Phiếu đang được dùng để xuất dữ liệu."
        : "";
  return {
    ...r,
    name: row.name || row.code,
    code: row.code,
    block,
    status,
    visible,
    subtotal: row.customer_subtotal,
    total: row.grand_total,
    vat: row.vat_amount,
  };
}

// ERP9 requires a document and a matching operation even after deletion.
// Mirror only the stock evidence under a terminal adjustment. The original sale
// operation keeps its identity, audit links and idempotency key.
async function preserveLedger(c: DB, id: string) {
  const [[movement]] = await c.execute<RowDataPacket[]>(
    "SELECT id FROM stock_movements WHERE order_id=? LIMIT 1 FOR UPDATE",
    [id],
  );
  if (!movement) return;
  await c.execute(
    `INSERT INTO stock_adjustments(public_id,code,revision,source,created_at,created_by)
     SELECT public_id,CONCAT('DELETED-',public_id),revision,0,created_at,created_by FROM sales_orders WHERE id=?`,
    [id],
  );
  const [[archive]] = await c.execute<RowDataPacket[]>(
    "SELECT a.id FROM stock_adjustments a JOIN sales_orders h ON h.public_id=a.public_id WHERE h.id=?",
    [id],
  );
  const adjustment = archive.id;
  await c.execute(
    `INSERT INTO adjustment_versions(public_id,adjustment_id,revision,status,direction,occurred_at,
       field_provenance,actor_id,reason,created_at)
     SELECT v.public_id,?,v.revision,IF(v.visible=0,2,v.status),0,v.occurred_at,
       JSON_OBJECT('source','deleted-order','orderId',h.public_id,'code',h.code,'operationId',op.public_id),
       v.actor_id,CONCAT('Lịch sử kho của phiếu đã xóa ',h.code),v.created_at
     FROM sales_order_versions v JOIN sales_orders h ON h.id=v.order_id
     JOIN erp_operations op ON op.id=v.operation_id WHERE h.id=?`,
    [adjustment, id],
  );
  const [linked] = await c.execute<ResultSetHeader>(
    `UPDATE stock_adjustments a JOIN adjustment_versions v ON v.adjustment_id=a.id AND v.revision=a.revision
     SET a.current_version_id=v.id WHERE a.id=? AND v.status=2`,
    [adjustment],
  );
  if (linked.affectedRows !== 1) throw changed();
  await c.execute(
    `INSERT INTO adjustment_line_versions(public_id,version_id,adjustment_id,line_no,sales_item_id,
       qty,name_snapshot,barcode_snapshot,unit_snapshot,field_provenance)
     SELECT l.public_id,v.id,?,l.line_no,l.sales_item_id,l.qty,l.name_snapshot,l.barcode_snapshot,l.unit_snapshot,
       JSON_OBJECT('source','deleted-order','lineId',l.public_id)
     FROM sales_line_versions l JOIN sales_order_versions s ON s.id=l.order_version_id
     JOIN adjustment_versions v ON v.public_id=s.public_id
     WHERE l.order_id=? AND l.sales_item_id IS NOT NULL`,
    [adjustment, id],
  );
  await c.execute(
    `INSERT INTO erp_operations(public_id,actor_id,actor_identity,client_key,action,target_type,target_identity,
       payload_hash,state,adjustment_id,from_adjustment_version_id,to_adjustment_version_id,
       from_revision,to_revision,data_revision,reason,tombstone,created_at)
     SELECT UUID(),op.actor_id,op.actor_identity,CONCAT('deleted-order:',op.public_id),'deleted-order.stock',
       2,op.target_identity,op.payload_hash,1,?,prev.id,v.id,op.from_revision,op.to_revision,
       op.data_revision,v.reason,1,op.created_at
     FROM erp_operations op JOIN adjustment_versions v ON v.adjustment_id=? AND v.revision=op.to_revision
     LEFT JOIN adjustment_versions prev ON prev.adjustment_id=v.adjustment_id AND prev.revision=op.from_revision
     WHERE op.order_id=?`,
    [adjustment, adjustment, id],
  );
  await c.execute(
    `UPDATE adjustment_versions v JOIN erp_operations op ON op.to_adjustment_version_id=v.id
     SET v.operation_id=op.id WHERE v.adjustment_id=?`,
    [adjustment],
  );

  // The composite FKs on both sides of an allocation require detaching it
  // before moving its parent. Bound memory by processing movements in pages.
  for (;;) {
    const [page] = await c.execute<RowDataPacket[]>(
      "SELECT id FROM stock_movements WHERE order_id=? ORDER BY id LIMIT 100 FOR UPDATE",
      [id],
    );
    if (!page.length) break;
    const ids = page.map((m) => m.id);
    const [rows] = await c.query<RowDataPacket[]>(
      `SELECT a.movement_id,l.id,l.version_id,l.sales_item_id,a.version_role,a.allocated_delta
       FROM sale_movement_allocations a JOIN sales_line_versions s ON s.id=a.sales_line_version_id
       JOIN adjustment_line_versions l ON l.public_id=s.public_id WHERE a.movement_id IN (?)`,
      [ids],
    );
    const [removed] = await c.query<ResultSetHeader>(
      "DELETE FROM sale_movement_allocations WHERE movement_id IN (?)",
      [ids],
    );
    if (
      removed.affectedRows !== rows.length ||
      new Set(rows.map((r) => r.movement_id)).size !== ids.length
    )
      throw changed();
    const [moved] = await c.query<ResultSetHeader>(
      `UPDATE stock_movements m JOIN erp_operations op ON op.id=m.operation_id
       JOIN adjustment_versions v ON v.adjustment_id=? AND v.revision=op.to_revision
       SET m.order_id=NULL,m.adjustment_id=v.adjustment_id,m.operation_id=v.operation_id,
         m.source='adjust',m.reason=IF(TRIM(m.reason)='',v.reason,m.reason)
       WHERE m.id IN (?) AND m.source='sale'`,
      [adjustment, ids],
    );
    if (moved.affectedRows !== ids.length) throw changed();
    const [newOps] = await c.query<RowDataPacket[]>(
      "SELECT id,operation_id FROM stock_movements WHERE id IN (?)",
      [ids],
    );
    const ops = new Map(newOps.map((m) => [m.id, m.operation_id]));
    for (let i = 0; i < rows.length; i += 200) {
      await c.query(
        `INSERT INTO adjustment_movement_allocations(movement_id,adjustment_line_version_id,version_id,
         adjustment_id,sales_item_id,operation_id,version_role,allocated_delta) VALUES ?`,
        [
          rows
            .slice(i, i + 200)
            .map((r) => [
              r.movement_id,
              r.id,
              r.version_id,
              adjustment,
              r.sales_item_id,
              ops.get(r.movement_id),
              r.version_role,
              r.allocated_delta,
            ]),
        ],
      );
    }
  }
  await c.execute(
    `UPDATE erp_stock_balances b JOIN erp_operations op ON op.id=b.last_operation_id
     JOIN adjustment_versions v ON v.adjustment_id=? AND v.revision=op.to_revision
     SET b.last_operation_id=v.operation_id WHERE op.order_id=?`,
    [adjustment, id],
  );
}

export async function deleteOrder(c: DB, d: DirectDetail): Promise<void> {
  const [[row]] = await c.execute<RowDataPacket[]>(
    `SELECT h.id FROM sales_orders h JOIN sales_order_versions v ON h.current_version_id=v.id
     WHERE h.public_id=? AND h.source=0 AND h.revision=? AND v.status=2 FOR UPDATE`,
    [d.id, d.revision + (d.status === 2 ? 0 : 1)],
  );
  if (!row || d.block || d.kind !== "orders") throw changed();
  const { id } = row;
  await preserveLedger(c, id);
  await c.execute("DELETE FROM erp_order_current WHERE order_id=?", [id]);
  await c.execute("UPDATE sales_orders SET clone_from_id=NULL WHERE clone_from_id=?", [id]);
  await c.execute("UPDATE sales_orders SET current_version_id=NULL WHERE id=?", [id]);
  await c.execute(
    "UPDATE erp_operations SET order_id=NULL,from_order_version_id=NULL,to_order_version_id=NULL WHERE order_id=?",
    [id],
  );
  await c.execute("DELETE FROM sales_line_versions WHERE order_id=?", [id]);
  await c.execute("DELETE FROM sales_order_versions WHERE order_id=?", [id]);
  await c.execute("DELETE FROM sales_orders WHERE id=?", [id]);
}
