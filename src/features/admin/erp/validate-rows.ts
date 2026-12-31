import { positive } from "./sales/model";
export const headings = ["Mã SKU", "Số lượng"];
export function validateRows(data: unknown[][]) {
  const headers = headings;
  if (!data.length || headers.some((h, i) => data[0][i] !== h) || data[0].length !== headers.length)
    throw Error("Sai tiêu đề. Dùng mẫu Excel mới.");
  if (data.length < 2 || data.length > 1001) throw Error("Cần từ 1 đến 1000 dòng.");
  const seen = new Set<string>();
  return data.slice(1).map((r, i) => {
    const bad = (field: string): never => {
      throw Error("Dòng " + (i + 2) + " · " + field);
    };
    const code = (v: unknown) =>
      typeof v === "string" && v.trim() && v.trim().length <= 100
        ? v.trim()
        : bad("Mã phải là văn bản, tối đa 100 ký tự.");
    if (r.length !== headers.length) bad("Sai số cột.");
    const sku = code(r[0]);
    if (seen.has(sku)) bad("Trùng mã SKU.");
    seen.add(sku);
    const v = String(r[1] ?? "")
      .trim()
      .replace(",", ".");
    return { sku, value: positive(v) ? v : bad("Số lượng phải dương."), bad };
  });
}
