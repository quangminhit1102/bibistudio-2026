import { createHash } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { PrincipalDto } from "../../http/contracts";
import { hasPermission } from "../../authorization/permissions";
import { ApiError } from "../../http/errors";
import { sheetAliases } from "../sheet-import/write";
import { customerIntent } from "../sheet-import/sheet";
import { previewPrices } from "../sheet-import/prices";
import { businessSettings } from "../settings";
import { views } from "../workspace";
import type { Grid } from "./reader";
import type { Job } from "./store";

type Diff = { field: string; before: string; after: string };
type Entry = {
  row: number;
  values: string[];
  action: "error" | "create" | "same" | "update";
  diff: Diff[];
  error?: string;
  code?: string;
};
type Update = { id: string; expectedRevision: number; changes: Record<string, unknown> };
const labels: Record<string, string> = {
  name: "Tên",
  kind: "Loại khách",
  vat: "VAT",
  phone: "Điện thoại",
  email: "Email",
  representative: "Người đại diện",
  address: "Địa chỉ",
  notes: "Ghi chú",
  companyName: "Tên công ty",
  billingAddress: "Địa chỉ công ty",
  taxCode: "Mã số thuế",
  invoiceEmails: "Email nhận hóa đơn",
  itemType: "Loại sản phẩm",
  unit: "Đơn vị",
  barcode: "Mã vạch",
  defaultPrice: "Giá mặc định",
};
const show = (v: unknown) => (v === true ? "Có" : v === false ? "Không" : String(v ?? ""));
function block(e: Entry, error: string) {
  e.action = "error";
  e.error = error;
  e.diff = [];
}
export const staleReview = () =>
  new ApiError(409, "STALE_SHEET", "Dữ liệu hoặc lựa chọn đã thay đổi. Hãy kiểm tra lại tệp.");
async function masters(
  c: PoolConnection,
  buyer: boolean,
  entries: Entry[],
  updates: Map<number, Update>,
  seen: Map<string, Entry>,
  principal: PrincipalDto,
) {
  const codes = entries.map((e) => e.values[0]);
  const aliases = await sheetAliases(c, buyer, codes);
  const keys = [...new Set([...codes, ...aliases.map((a) => a.code)])];
  const [found] = await c.query<RowDataPacket[]>(
    buyer
      ? "SELECT id,code,revision,name,kind,vat_enabled,phone,email,address,representative,notes,extra,code_provenance,deleted_at FROM customers WHERE code IN (?)"
      : "SELECT public_id id,code,revision,name,unit,barcode,default_price,default_revision,deleted_at,archived_at,legacy_identity,(SELECT JSON_UNQUOTE(JSON_EXTRACT(v.after_snapshot,'$.itemType')) FROM erp_master_versions v WHERE v.sales_item_id=s.id AND JSON_EXTRACT(v.after_snapshot,'$.itemType') IS NOT NULL ORDER BY v.revision DESC LIMIT 1) itemType FROM sales_items s WHERE code IN (?)",
    [keys],
  );
  const barcodes = new Map<string, string>();
  if (!buyer) {
    const [used] = await c.query<RowDataPacket[]>(
      "SELECT public_id id,barcode FROM sales_items WHERE barcode IN (?)",
      [entries.map((e) => e.values[4])],
    );
    for (const r of used) barcodes.set(r.barcode, r.id);
  }
  const byCode = new Map(found.map((r) => [r.code, r]));
  const match = new Map<string, Set<RowDataPacket>>();
  for (const r of found) match.set(r.code, new Set([r]));
  for (const a of aliases) {
    const r = byCode.get(a.code);
    if (!r || r.id !== a.id) throw staleReview();
    const set = match.get(a.aliasCode) ?? new Set<RowDataPacket>();
    set.add(r);
    match.set(a.aliasCode, set);
  }
  for (const e of entries) {
    const [key, name, unit, price, barcode, itemType] = e.values;
    const hits = match.get(key);
    if (hits && hits.size > 1) {
      block(e, "Mã khớp nhiều hồ sơ. Kiểm tra mã ERP.");
      continue;
    }
    const r = hits?.values().next().value;
    if (!buyer && barcodes.has(barcode) && barcodes.get(barcode) !== r?.id) {
      block(e, "Mã vạch thuộc sản phẩm khác.");
      continue;
    }
    if (!r) continue;
    if (
      r.deleted_at ||
      r.archived_at ||
      (buyer ? r.code_provenance !== "erp_native" : r.legacy_identity != null)
    ) {
      block(e, "Mã thuộc hồ sơ đã xóa, lưu trữ hoặc đang đối soát.");
      continue;
    }
    const prev = seen.get(r.id);
    if (prev) {
      block(prev, "Nhiều dòng cùng hồ sơ.");
      block(e, "Nhiều dòng cùng hồ sơ.");
      continue;
    }
    seen.set(r.id, e);
    e.code = r.code;
    if (!hasPermission(principal, buyer ? "customers.update" : "sales_items.update")) {
      block(e, "Thiếu quyền cập nhật.");
      continue;
    }
    const next: Record<string, unknown> = buyer
      ? customerIntent(e.values).changes
      : { name, unit, barcode, itemType, defaultPrice: price };
    const old: Record<string, unknown> = buyer
      ? {
          ...(typeof r.extra === "string" ? JSON.parse(r.extra) : r.extra),
          ...r,
          vat: !!Number(r.vat_enabled),
        }
      : { ...r, defaultPrice: r.default_price };
    const changes: Record<string, unknown> = {};
    for (const [k, value] of Object.entries(next)) {
      if (!labels[k] || value == null || value === "") continue;
      if (k === "defaultPrice" ? Number(old[k]) === Number(value) : show(old[k]) === show(value))
        continue;
      changes[k] = value;
      e.diff.push({ field: labels[k], before: show(old[k]), after: show(value) });
    }
    if (!e.diff.length) {
      e.action = "same";
      continue;
    }
    if (!buyer) {
      if (
        changes.defaultPrice &&
        ![...views.prices, "pricing.update"].every((p) => hasPermission(principal, p))
      ) {
        block(e, "Thiếu quyền thay đổi giá.");
        continue;
      }
      Object.assign(changes, {
        name,
        unit,
        barcode: barcode || r.barcode || "",
        itemType: itemType || r.itemType,
      });
      if (changes.defaultPrice) {
        delete changes.defaultPrice;
        changes.priceChange = { price, defaultRevision: Number(r.default_revision) };
      }
    }
    updates.set(e.row, { id: r.id, expectedRevision: Number(r.revision), changes });
    e.action = "update";
  }
}
export async function review(c: PoolConnection, job: Job, grid: Grid, principal: PrincipalDto) {
  if (
    !["ready", "invalid"].includes(job.state) ||
    job.summary?.phase !== "complete" ||
    job.total !== grid.rows.length ||
    !job.total
  )
    throw staleReview();
  const master = job.kind === "items" || job.kind === "customers";
  const errors = new Map(grid.errors.map((e) => [e.row, e.message]));
  if (!master && job.errorCount) {
    const [issues] = await c.execute<RowDataPacket[]>(
      "SELECT row_num,reason FROM excel_errors WHERE job_id=? ORDER BY id",
      [job.id],
    );
    for (const i of issues) errors.set(Number(i.row_num), i.reason);
  }
  const rows: Entry[] = grid.rows.map(({ row, values }) => ({
    row,
    values,
    action: "create",
    diff: [],
  }));
  const groups = new Set<string>();
  for (const e of rows)
    if (errors.has(e.row)) {
      block(e, errors.get(e.row)!);
      groups.add(e.values[0]);
    }
  if (job.kind === "sales")
    for (const e of rows)
      if (groups.has(e.values[0]) && !e.error) block(e, "Có dòng lỗi trong cùng phiếu.");
  const updates = new Map<number, Update>(),
    seen = new Map<string, Entry>();
  for (let i = 0; i < rows.length; i += 500) {
    const batch = rows.slice(i, i + 500).filter((e) => !e.error);
    if (!batch.length) continue;
    if (master) await masters(c, job.kind === "customers", batch, updates, seen, principal);
    if (job.kind === "prices") {
      const result = await previewPrices(c, { ...grid, rows: batch, errors: [] });
      if (!result.drafts) throw staleReview();
      result.drafts.forEach(({ item, customer, price, cell }, j) => {
        const e = batch[j],
          before = customer ? (cell?.price ?? "0") : item.defaultPrice;
        if (before === price || Number(before) === Number(price)) {
          e.action = "same";
          return;
        }
        e.action = "update";
        e.diff.push({
          field: customer ? "Giá riêng" : "Giá mặc định",
          before: String(before),
          after: price,
        });
      });
    }
  }
  const vat = job.kind === "customers" ? (await businessSettings(c)).rate : null;
  const token = createHash("sha256")
    .update(
      JSON.stringify([job.id, job.version, job.sha256, job.revision, vat, rows, [...updates]]),
    )
    .digest("hex");
  return { rows, updates, token, vat };
}

// Little-endian bits inside each hex digit keep 50,000 rows under the JSON limit.
export function selectedRows(rows: Entry[], mask: string, grouped: boolean) {
  if (mask.length !== Math.ceil(rows.length / 4) || !/^[0-9a-f]+$/.test(mask)) throw staleReview();
  const groups = new Map<string, boolean>();
  const selected = rows.filter((e, i) => {
    const pick = !!(parseInt(mask[i >> 2], 16) & (1 << (i % 4)));
    if (pick && e.action !== "create" && e.action !== "update") throw staleReview();
    if (grouped) {
      const key = e.values[0];
      if (groups.has(key) && groups.get(key) !== pick) throw staleReview();
      groups.set(key, pick);
    }
    return pick;
  });
  if (
    !selected.length ||
    (rows.length % 4 && parseInt(mask.slice(-1), 16) >= 1 << (rows.length % 4))
  )
    throw staleReview();
  return selected;
}
