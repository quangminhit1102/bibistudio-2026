import { Readable } from "node:stream";
import { z } from "zod";
import { ApiError } from "../../http/errors";
import { parseIntent } from "../customers/contracts";
import { fileLimit, invalidFile } from "../import/contracts";
import { readWorkbook } from "../import/workbook";
import { cellCoordinates } from "../import/xml-cells";
import { excelMime } from "../reports/excel";
import { positive } from "../sales/contracts";

export const templates = {
  customers: {
    sheet: "Khách hàng",
    headers: [
      "Mã khách",
      "Tên khách",
      "Loại khách",
      "VAT",
      "Điện thoại",
      "Email",
      "Địa chỉ",
      "Người đại diện",
      "Ghi chú",
      "Tên công ty",
      "Địa chỉ công ty",
      "Mã số thuế",
      "Email nhận hóa đơn",
    ],
  },
  items: {
    sheet: "Sản phẩm",
    headers: ["Mã SKU", "Tên sản phẩm", "Đơn vị", "Giá mặc định", "Mã vạch", "Loại sản phẩm"],
  },
  sales: {
    sheet: "Phiếu mua hàng",
    headers: [
      "Mã nhóm phiếu",
      "Ngày",
      "Mã khách",
      "VAT",
      "Mã SKU",
      "Số lượng",
      "Đơn giá",
      "Ghi chú",
    ],
  },
};
export const priceTemplate = { sheet: "Bảng giá", headers: ["Mã SKU", "Mã khách", "Giá"] };
export type Kind = keyof typeof templates;
export type Row = { row: number; values: string[] };
export type Issue = {
  relatedRow?: number;
  sheet: string;
  row: number;
  column: string;
  value: string;
  message: string;
};
export function issue(kind: Kind | "prices", r: Row, index: number, message: string): Issue {
  const { sheet, headers } = kind === "prices" ? priceTemplate : templates[kind];
  return { sheet, row: r.row, column: headers[index], value: r.values[index], message };
}
const types = new Map([
  ["Cá nhân", "individual"],
  ["Công ty", "company"],
  ["Nhà sách", "bookstore"],
]);
const fields = [
  "code",
  "name",
  "kind",
  "vat",
  "phone",
  "email",
  "address",
  "representative",
  "notes",
  "companyName",
  "billingAddress",
  "taxCode",
  "invoiceEmails",
];
function invoiceList(raw: string) {
  const seen = new Set<string>();
  return raw
    .split(/[,;\r\n]+/)
    .map((x) => x.trim())
    .filter((x) => {
      const key = x.toLowerCase();
      if (!x || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .join(", ");
}

export function customerIntent([
  ,
  name,
  type,
  vat,
  phone,
  email,
  address,
  representative,
  notes,
  companyName,
  billingAddress,
  taxCode,
  emails,
]: string[]) {
  const intent = parseIntent({
    action: "create",
    changes: {
      name,
      kind: types.get(type),
      vat: vat === "Có",
      phone,
      email,
      address,
      representative,
      notes,
      ...(companyName && { companyName }),
      ...(billingAddress && { billingAddress }),
      ...(taxCode && { taxCode }),
      ...(emails && { invoiceEmails: invoiceList(emails) || emails }),
    },
    keepSeparate: true,
    reason: "Nhập Excel theo mã khách riêng",
  });
  if (intent.action !== "create") throw invalidFile();
  return intent;
}
function excelDay(value: string, date1904: boolean) {
  if (!/^\d{1,7}$/.test(value)) return "";
  const serial = Number(value);
  if (!date1904 && (serial === 60 || !serial)) return "";
  const day = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, serial < 60 ? 31 : 30);
  return new Date(day + serial * 86400000).toISOString().slice(0, 10);
}
export async function readGrid(kind: Kind | "prices", bytes: Uint8Array) {
  if (bytes.length > 1024 * 1024) throw fileLimit();
  const { headers, sheet } = kind === "prices" ? priceTemplate : templates[kind];
  const book = await readWorkbook(Readable.from([bytes]), {
    extension: ".xlsx",
    contentType: excelMime,
    templateSheet: kind === "prices" ? true : sheet,
  });
  const builder = gridBuilder(kind);
  for (const cell of book.cells) builder.consume(cell, book.date1904);
  return builder.finish(book.sha256, book.cells[0]?.sheet);
}
export function gridBuilder(kind: Kind | "prices", job = false) {
  const { headers } = kind === "prices" ? priceTemplate : templates[kind];
  const grid = new Map<number, Row>();
  let maxColumn = 0;
  const errors: Issue[] = [];
  function consume(cell: import("../import/contracts").Cell, date1904: boolean) {
    const { row, column } = cellCoordinates(cell.address, job ? 1048576 : undefined);
    const index = column - 1;
    let value = (cell.displayValue ?? cell.value ?? "").trim();
    if (!value && cell.formula === null) return;
    if (!job && row > (kind === "sales" ? 2001 : kind === "prices" ? 1001 : 501)) throw fileLimit();
    maxColumn = Math.max(maxColumn, column);
    if (column > headers.length) throw invalidFile();
    const record = grid.get(row) ?? { row, values: Array(headers.length).fill("") };
    grid.set(row, record);
    if (job && grid.size > 50001) throw fileLimit();
    const date = kind === "sales" && index === 1;
    const numeric =
      kind === "prices"
        ? index === 2
        : kind === "items"
          ? index === 3
          : kind === "sales" && [5, 6].includes(index);
    if (date && cell.type === "n") value = excelDay(value, date1904) || value;
    record.values[index] = cell.formula === null ? value : "=" + cell.formula;
    if (cell.formula !== null)
      errors.push(issue(kind, record, index, "Thay công thức bằng giá trị."));
    else if (
      (kind === "items" && /\p{Cc}/u.test(value)) ||
      /(?![\n\r\t])[\p{Cc}\p{Cs}\ufffe\uffff]/u.test(value)
    )
      errors.push(issue(kind, record, index, "Xóa ký tự điều khiển không hợp lệ."));
    else if (
      !["s", "inlineStr", "str"].includes(cell.type) &&
      !(cell.type === "n" && (date || numeric)) &&
      !(date && cell.type === "d")
    )
      errors.push(issue(kind, record, index, "Định dạng ô là văn bản để giữ nguyên giá trị."));
  }
  function finish(hash: string, sheet: string) {
    if (kind === "items" && grid.get(1)?.values[4] === "Mã vạch" && !grid.get(1)?.values[5])
      throw new ApiError(
        400,
        "ITEM_TYPE_REQUIRED",
        "Thêm cột Loại sản phẩm ở cột F và điền cho từng sản phẩm.",
      );
    // Legacy sheets must not contain unlabelled billing data.
    const actualHeaders = kind === "customers" && maxColumn <= 9 ? headers.slice(0, 9) : headers;
    if (actualHeaders.some((h, i) => grid.get(1)?.values[i] !== h)) throw invalidFile();
    grid.delete(1);
    const rows = [...grid.values()];
    if (!rows.length) throw new ApiError(400, "EMPTY_SHEET", "Mẫu chưa có dòng dữ liệu.");
    if (actualHeaders !== headers) for (const r of rows) r.values.length = actualHeaders.length;
    return { headers: actualHeaders, rows, errors, hash, sheet };
  }
  return { consume, finish };
}
export async function parseSheet(kind: Kind, bytes: Uint8Array) {
  return validateGrid(kind, await readGrid(kind, bytes));
}
export function validateGrid(
  kind: Kind,
  { headers, rows, errors, hash }: Awaited<ReturnType<typeof readGrid>>,
  job = false,
) {
  const codes = new Map<string, Row>(),
    barcodes = new Set<string>();
  for (const r of rows) {
    const v = r.values;
    const add = (index: number, message: string) => errors.push(issue(kind, r, index, message));
    const required = (index: number, max: number) => {
      if (!v[index] || v[index].length > max) add(index, `Nhập từ 1 đến ${max} ký tự.`);
    };
    const decimal = (index: number) => {
      if (!positive.safeParse(v[index]).success)
        add(index, "Nhập số dương đến 1 tỷ, tối đa 4 chữ số thập phân.");
    };
    required(0, kind === "customers" ? 64 : 96);
    const first = codes.get(v[0]);
    if (!job && first && kind !== "sales") add(0, "Mã bị trùng trong tệp.");
    if (!first) codes.set(v[0], r);
    if (kind !== "items" && !["Có", "Không"].includes(v[3])) add(3, "Nhập Có hoặc Không.");
    if (kind === "customers") {
      try {
        customerIntent(v);
      } catch (e) {
        if (!(e instanceof ApiError) || e.code !== "INVALID_CUSTOMER_INTENT") throw e;
        for (const { field, message } of (
          e.details as { fields: { field: string; message: string }[] }
        ).fields)
          add(fields.indexOf(field), message);
      }
    } else if (kind === "items") {
      required(1, 255);
      required(2, 64);
      decimal(3);
      required(4, 128);
      required(5, 80);
      if (v[4]) {
        if (!job && barcodes.has(v[4])) add(4, "Mã vạch bị trùng trong tệp.");
        barcodes.add(v[4]);
      }
    } else {
      required(2, 64);
      required(4, 96);
      decimal(5);
      decimal(6);
      if (!z.iso.date().safeParse(v[1]).success || v[1] < "1000-01-02")
        add(1, "Nhập ngày hợp lệ dạng NĂM-THÁNG-NGÀY.");
      if (v[7].length > 4000) add(7, "Ghi chú tối đa 4.000 ký tự.");
      if (first)
        for (const i of [1, 2, 3, 7])
          if (first.values[i] !== v[i])
            add(i, "Thông tin phải giống nhau trong cùng mã nhóm phiếu.");
    }
  }
  return { kind, headers, rows, errors, hash, count: codes.size };
}
export type Sheet = Awaited<ReturnType<typeof parseSheet>>;

export const examples: Record<Kind, string[][]> = {
  customers: [
    ["DEMO-KH01", "Nhà sách Mẫu", "Nhà sách", "Có", "", "", "", "", "Dữ liệu mẫu", "", "", "", ""],
    [
      "DEMO-KH02",
      "Công ty Mẫu",
      "Công ty",
      "Không",
      "",
      "",
      "Cửa hàng mẫu",
      "",
      "Dữ liệu mẫu",
      "Công ty Mẫu",
      "Trụ sở mẫu",
      "0012345678",
      "invoice@example.com, accounts@example.com",
    ],
  ],
  items: [
    ["DEMO-SP01", "Sổ mẫu", "Quyển", "25000", "0000000000017", "Sổ tay"],
    ["DEMO-SP02", "Thiệp mẫu", "Tờ", "5000", "0000000000024", "Thiệp"],
  ],
  sales: [
    ["DEMO-P01", "2026-12-01", "DEMO-KH01", "Có", "DEMO-SP01", "2", "25000", "Phiếu mẫu"],
    ["DEMO-P01", "2026-12-01", "DEMO-KH01", "Có", "DEMO-SP02", "1", "5000", "Phiếu mẫu"],
    ["DEMO-P02", "2026-12-02", "DEMO-KH02", "Không", "DEMO-SP02", "3", "5000", "Phiếu mẫu"],
  ],
};
