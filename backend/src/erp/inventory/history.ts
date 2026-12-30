// Posting rows are immutable inputs to stock rebuilds. Keep a permanent deletion
// marker in the operation log, independent of the expiring replay result.
export function inStockHistory(
  id: "h.public_id" | "r.public_id" | "a.public_id" | "op.target_identity" | "o.public_id",
) {
  return `NOT EXISTS (SELECT 1 FROM erp_operations removed WHERE removed.target_identity=${id} AND removed.action IN ('receipts.direct_delete','adjustments.direct_delete') AND removed.state=1)`;
}
