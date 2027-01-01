import { ApiError } from "../../http/errors";
import { views } from "../workspace";
import { stockPermissions } from "./stock";
import type { Kind, Job } from "./store";
export const kinds = ["customers", "items", "sales", "prices", "stock"] as const;
export const maxBytes = 20_000_000;
export function limits(): Partial<Record<Kind, number>> {
  const raw = process.env.ERP_EXCEL_LIMITS;
  if (!raw) return {};
  const config = JSON.parse(raw);
  const enabled: Partial<Record<Kind, number>> = {};
  for (const kind of kinds) {
    const value = config?.[kind];
    if (Number.isSafeInteger(value) && value > 0 && value <= 50000) enabled[kind] = value;
  }
  return enabled;
}
export function allow(kind: Kind, count = 0) {
  const max = limits()[kind];
  if (!max) throw new ApiError(404, "EXCEL_DISABLED", "Chức năng nhập tệp lớn chưa được bật.");
  if (count > max)
    throw new ApiError(
      413,
      "EXCEL_ROW_LIMIT",
      "Tệp vượt giới hạn " + max + " dòng cho loại dữ liệu này.",
    );
}
export function rights({
  kind,
  target,
  total,
  receipt,
}: Pick<Job, "kind" | "target" | "total"> & Partial<Pick<Job, "receipt">>): string[] {
  if (
    receipt &&
    typeof receipt === "object" &&
    "permissions" in receipt &&
    Array.isArray(receipt.permissions) &&
    receipt.permissions.length
  )
    return receipt.permissions;
  if (kind === "stock") {
    if (target === null)
      return ["stock.view", "stock.receive", "stock.confirm", "stock.update_receipt"];
    return stockPermissions(target, total);
  }
  if (kind === "prices") return ["pricing.update", ...views.prices];
  const resource = kind === "items" ? "sales_items" : kind;
  return [resource + ".import", resource + ".view", resource + ".create"];
}
