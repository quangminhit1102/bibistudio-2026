import { parseNativePrice } from "../decimal";
import { ApiError } from "../../http/errors";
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
    !["n", "s", "str", "inlineStr"].includes(cell?.type ?? "") ||
    !value ||
    !value.trim() ||
    value.trim() !== value ||
    /^#?n\/a$/i.test(value) ||
    value.length > 128
  )
    return null;
  if (cell?.type === "n" && /^0+$/.test(cell.numberFormat ?? "")) {
    const match = /^\+?(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(value);
    if (!match || !(match[1] || match[2]) || cell.numberFormat!.length > 128) return null;
    const digits = (match[1] + (match[2] ?? "")).replace(/^0+/, "") || "0",
      shift = Number(match[3] ?? 0) - (match[2]?.length ?? 0);
    if (!Number.isSafeInteger(shift)) return null;
    let whole = digits;
    if (digits !== "0") {
      if (shift >= 0) {
        if (digits.length + shift > 128) return null;
        whole = digits + "0".repeat(shift);
      } else {
        if (-shift > digits.length || !/^[0]*$/.test(digits.slice(shift))) return null;
        whole = digits.slice(0, shift);
      }
    }
    return whole.padStart(cell.numberFormat!.length, "0");
  }
  return value;
}
export function sourceText(cell: Cell | undefined, numeric = false): string | null {
  if (
    !cell ||
    !["s", "str", "inlineStr", ...(numeric ? ["n"] : [])].includes(cell.type) ||
    cell.value === null ||
    /^#?n\/a$/i.test(cell.value)
  )
    return null;
  return cell.value;
}
export function preflightWorkbook(workbook: Workbook): Preflight {
  let lines = 0,
    bytes = 0;
  for (const cell of workbook.cells) {
    if (
      (cell.sheet === SOURCE_SHEETS.orders && /^D[2-9]\d*$|^D1\d+$/.test(cell.address)) ||
      (cell.sheet === SOURCE_SHEETS.receipts && /^F[2-9]\d*$|^F1\d+$/.test(cell.address))
    ) {
      const value = cell.value ?? "";
      bytes += Buffer.byteLength(value);
      if (cell.sheet === SOURCE_SHEETS.receipts) {
        if (value) lines++;
      } else {
        for (let i = 0; i < value.length; i++) if (value.charCodeAt(i) === 124) lines++;
        if (value && !value.endsWith("|")) lines++;
      }
      if (lines > 10000 || bytes > 8 * 1024 * 1024)
        throw new ApiError(
          413,
          "IMPORT_EXPANSION_LIMIT",
          "Lô nhập vượt giới hạn 10.000 dòng mở rộng hoặc 8 MiB dữ liệu dòng",
        );
    }
  }
  const grid = indexWorkbook(workbook),
    issues: ImportIssue[] = [],
    sheet = SOURCE_SHEETS.skus,
    rows = grid.rows(sheet, 2, 16384);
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
  for (const cell of workbook.cells)
    if (
      (cell.sheet === SOURCE_SHEETS.skus || cell.sheet === SOURCE_SHEETS.receipts) &&
      /^C\d+$/.test(cell.address) &&
      Number(cell.address.slice(1)) >= (cell.sheet === SOURCE_SHEETS.skus ? 2 : 4) &&
      cell.type === "n" &&
      cell.value &&
      /^0+$/.test(cell.numberFormat ?? "") &&
      legacyBarcode(cell) === null
    )
      issues.push({
        sheet: cell.sheet,
        cell: cell.address,
        code: "BARCODE_FORMAT_INVALID",
        barcode: null,
        name: "",
        message: "Barcode định dạng số phải là số nguyên chính xác trong giới hạn 128 ký tự",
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
    const name = sourceText(grid.at(sheet, row, 2)) ?? "",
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
    for (const column of grid.columns(sheet, row)) {
      const price = grid.at(sheet, row, column);
      if (
        column >= 6 &&
        price?.value !== null &&
        price?.value !== "" &&
        !sourceText(grid.at(sheet, 1, column))?.trim()
      )
        issues.push({
          sheet,
          cell: price!.address,
          code: "PRICE_HEADER_REQUIRED",
          barcode,
          name,
          message: "Ô giá có dữ liệu nhưng thiếu header khách hàng hợp lệ",
        });
    }
    try {
      if (
        ["e", "b", "d"].includes(value?.type ?? "") ||
        value?.value === null ||
        value?.value === undefined ||
        parseNativePrice(value.value) <= 0n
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
