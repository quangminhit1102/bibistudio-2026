import type { RowDataPacket } from "mysql2/promise";
import type { Source } from "./contracts";

const sources: readonly Source[] = ["excel_import", "erp_native"];

export function erpCustomerScope(alias: string, includeDeleted: boolean): string {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(alias)) throw new Error("Invalid customer alias");
  return `${alias}.code_provenance IN ('${sources.join("','")}')${includeDeleted ? "" : ` AND ${alias}.deleted_at IS NULL`}`;
}

export function isSelectableCustomer(row: RowDataPacket): boolean {
  return (
    sources.includes(row.code_provenance) && Number(row.active) === 1 && row.deleted_at === null
  );
}
