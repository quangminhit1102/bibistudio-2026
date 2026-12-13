import { parseDecimal, QUANTITY_PRICE } from "../decimal";
import { cellCoordinates } from "./xml-cells";
import type { Cell, Workbook, Preflight, ImportIssue } from "./contracts";

export const SOURCE_SHEETS = {
  customers: "Khách Hàng",
  skus: "SP",
  orders: "Lịch Sử Đơn Hàng",
  receipts: "Nhập Kho",
} as const;

export function indexWorkbook(workbook: Workbook) {
  const sheets = new Map<string, Map<number, Map<number, Cell>>>();
  for (const cell of workbook.cells) {
    const { row, column } = cellCoordinates(cell.address);
    if (!sheets.has(cell.sheet)) sheets.set(cell.sheet, new Map());
    const rows = sheets.get(cell.sheet)!;
    if (!rows.has(row)) rows.set(row, new Map());
    rows.get(row)!.set(column, cell);
  }
  return {
    has: (sheet: string) => sheets.has(sheet),
    at: (sheet: string, row: number, column: number) => sheets.get(sheet)?.get(row)?.get(column),
    rows: (sheet: string, min: number, width: number) =>
      [...(sheets.get(sheet)?.entries() ?? [])]
        .filter(
          ([r, cells]) =>
            r >= min &&
            [...cells].some(([c, cell]) => c <= width && cell.value !== null && cell.value !== ""),
        )
        .map(([r]) => r)
        .sort((a, b) => a - b),
    columns: (sheet: string, row: number) =>
      [...(sheets.get(sheet)?.get(row)?.keys() ?? [])].sort((a, b) => a - b),
  };
}
export function legacyBarcode(cell: Cell | undefined): string | null {
  const value = cell?.value;
  if (
    cell?.type === "e" ||
    !value ||
    !value.trim() ||
    value.trim() !== value ||
    /^#?n\/a$/i.test(value) ||
    value.length > 128
  )
    return null;
  return value;
}
export function preflightWorkbook(workbook: Workbook): Preflight {
  const grid = indexWorkbook(workbook),
    issues: ImportIssue[] = [],
    sheet = SOURCE_SHEETS.skus,
    rows = grid.rows(sheet, 2, 5);
  for (const required of Object.values(SOURCE_SHEETS))
    if (!grid.has(required))
      issues.push({
        sheet: required,
        cell: "A1",
        code: "REQUIRED_SHEET_MISSING",
        barcode: null,
        name: "",
        message: "Thiếu trang tính bắt buộc",
      });
  if (!rows.length)
    issues.push({
      sheet,
      cell: "B2",
      code: "SKU_REQUIRED",
      barcode: null,
      name: "",
      message: "Không có dòng SKU",
    });
  for (const row of rows) {
    const name = grid.at(sheet, row, 2)?.value ?? "",
      barcode = legacyBarcode(grid.at(sheet, row, 3));
    if (!name.trim())
      issues.push({
        sheet,
        cell: `B${row}`,
        code: "SKU_NAME_REQUIRED",
        barcode,
        name,
        message: "Tên SKU bắt buộc",
      });
    const value = grid.at(sheet, row, 5);
    try {
      if (
        ["e", "b", "d"].includes(value?.type ?? "") ||
        value?.value === null ||
        value?.value === undefined ||
        parseDecimal(value.value, QUANTITY_PRICE) <= 0n
      )
        throw new Error();
    } catch {
      issues.push({
        sheet,
        cell: `E${row}`,
        code: "DEFAULT_PRICE_REQUIRED",
        barcode,
        name,
        message: "Giá mặc định phải là số thập phân dương; sửa Excel trước khi nhập cả lô",
      });
    }
  }
  return { ok: issues.length === 0, issues, sourceSha256: workbook.sha256, skuCount: rows.length };
}
