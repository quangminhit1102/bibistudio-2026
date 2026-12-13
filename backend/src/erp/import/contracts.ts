import { ApiError } from "../../http/errors";

export type Cell = {
  sheet: string;
  address: string;
  type: string;
  value: string | null;
  formula: string | null;
  rawPartHash: string;
  styleIndex?: number;
  numberFormat?: string;
  numberFormatId?: string;
  displayValue?: string | null;
};
export type Workbook = {
  sha256: string;
  cells: Cell[];
  rawParts: Map<string, Uint8Array>;
  date1904: boolean;
  externalRelationships: { part: string; id: string; type: string; target: string }[];
};
export const IMPORT_LIMITS = Object.freeze({
  compressed: 20 * 1024 * 1024,
  inflated: 200 * 1024 * 1024,
  entries: 2000,
  cells: 200000,
  rows: 50000,
  cellBytes: 32768,
  documentTokens: 1000,
});
export const invalidFile = () =>
  new ApiError(400, "IMPORT_FILE_INVALID", "Tệp Excel không hợp lệ hoặc không được hỗ trợ");
export const fileLimit = () =>
  new ApiError(413, "IMPORT_FILE_LIMIT", "Tệp Excel vượt giới hạn xử lý");
export function checkCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new ApiError(409, "IMPORT_CANCELLED", "Đã hủy đọc tệp Excel");
}
export function boundedText(text: string): string {
  if (Buffer.byteLength(text, "utf8") > IMPORT_LIMITS.cellBytes) throw fileLimit();
  return text;
}
