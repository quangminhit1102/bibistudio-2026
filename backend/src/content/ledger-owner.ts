export function legacyMovementScope(): { sql: string; params: never[] } {
  return { sql: "product_id IS NOT NULL", params: [] };
}
