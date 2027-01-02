// Fixed SQL identifiers only. Pad for sorting, never for display or export.
export function codeSort(
  prefix: "KH" | "SP" | "PMH",
  column: "code" | "o.code" | "s.code" = "code",
) {
  return `CASE WHEN ${column} REGEXP '^${prefix}-[1-9][0-9]{0,19}$' THEN CONCAT('${prefix}-',LPAD(SUBSTRING_INDEX(${column},'-',-1),20,'0')) ELSE ${column} END`;
}
