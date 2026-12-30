// Current inventory includes inactive products. Historical ledgers use their own document IDs.
export const inventoryScope =
  "s.deleted_at IS NULL AND (s.legacy_identity IS NULL OR s.legacy_identity NOT LIKE 'history:%')";
