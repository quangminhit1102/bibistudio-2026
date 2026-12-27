import { normalize } from "./pricing/model";
import { positive } from "./sales/model";
export const headings = (price: boolean) =>
  price ? ["Mã SKU", "Mã khách", "Giá"] : ["Mã SKU", "Số lượng"];
export function validateRows(data: unknown[][], price: boolean) {
  const headers = headings(price);
  if (!data.length || headers.some((h, i) => data[0][i] !== h) || data[0].length !== headers.length)
    throw Error("Sai tiêu đề. Dùng mẫu Excel mới.");
  if (data.length < 2 || data.length > (price ? 51 : 1001))
    throw Error("Cần từ 1 đến " + (price ? 50 : 1000) + " dòng.");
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
    const sku = code(r[0]),
      customer = price && r[1] != null && r[1] !== "" ? code(r[1]) : "";
    const key = JSON.stringify([sku, customer]);
    if (seen.has(key)) bad("Trùng mã SKU và đối tượng.");
    seen.add(key);
    const raw = r.at(-1);
    if (!["number", "string"].includes(typeof raw) || !String(raw ?? "").trim())
      bad("Thiếu giá hoặc số lượng.");
    const v = String(raw).trim().replace(",", ".");
    const value = price ? normalize(v, !!customer) : positive(v) ? v : undefined;
    return {
      sku,
      customer,
      value:
        value ||
        bad(price ? "Giá không hợp lệ. X và 0 chỉ dùng với khách cụ thể." : "Số lượng phải dương."),
      bad,
    };
  });
}
