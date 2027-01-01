import { strToU8, zipSync } from "fflate";
import type { currentReport } from "./current";
import { ApiError } from "../../http/errors";
export const excelMime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const spreadsheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const pack = "http://schemas.openxmlformats.org/package/2006";
export const escapeExcelText = (s: string) =>
  s
    .replace(/_x[\da-f]{4}_/gi, (v) => "_x005F_" + v.slice(1))
    .replace(
      /(?![\t\n\r])[\p{Cc}\ufffe\uffff]/gu,
      (v) => "_x" + v.charCodeAt(0).toString(16).padStart(4, "0") + "_",
    )
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
// Never coerce identifiers or user text. Only canonical server decimals
// within Excel's precision are emitted as numbers.
const numeric = (s: string) => (s.replace(/[-.]/g, "").length <= 15 ? Number(s) : s);
type Cell = number | string;
export function xlsx(sheets: Record<string, Cell[][]>) {
  const files: Record<string, Uint8Array> = {};
  let overrides = "",
    tabs = "",
    links = "",
    size = 0;
  for (const [i, [name, rows]] of Object.entries(sheets).entries()) {
    const id = i + 1,
      path = "worksheets/sheet" + id + ".xml";
    tabs +=
      '<sheet name="' + escapeExcelText(name) + '" sheetId="' + id + '" r:id="rId' + id + '"/>';
    links +=
      '<Relationship Id="rId' + id + '" Type="' + office + '/worksheet" Target="' + path + '"/>';
    overrides +=
      '<Override PartName="/xl/' +
      path +
      '" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
    const xml = rows
      .map((row, r) => {
        const cells = row
          .map((v, c) => {
            const ref = String.fromCharCode(65 + c) + (r + 1);
            return typeof v === "number"
              ? `<c r="${ref}"><v>${v}</v></c>`
              : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeExcelText(v)}</t></is></c>`;
          })
          .join("");
        size += Buffer.byteLength(cells);
        if (size > 32 * 1024 * 1024)
          throw new ApiError(413, "REPORT_LIMIT", "Tệp quá lớn. Hãy chọn kỳ ngắn hơn.");
        return `<row r="${r + 1}">${cells}</row>`;
      })
      .join("");
    files["xl/" + path] = strToU8(
      `<worksheet xmlns="${spreadsheet}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="1" width="34" customWidth="1"/><col min="2" max="26" width="19" customWidth="1"/></cols><sheetData>${xml}</sheetData></worksheet>`,
    );
  }
  files["[Content_Types].xml"] = strToU8(
    `<Types xmlns="${pack}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${overrides}</Types>`,
  );
  files["_rels/.rels"] = strToU8(
    `<Relationships xmlns="${pack}/relationships"><Relationship Id="rId1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  );
  files["xl/workbook.xml"] = strToU8(
    `<workbook xmlns="${spreadsheet}" xmlns:r="${office}"><sheets>${tabs}</sheets></workbook>`,
  );
  files["xl/_rels/workbook.xml.rels"] = strToU8(
    `<Relationships xmlns="${pack}/relationships">${links}</Relationships>`,
  );
  return Buffer.from(zipSync(files, { level: 1 }));
}
export function exportReport(r: Awaited<ReturnType<typeof currentReport>>) {
  const months = r.monthlyC.map((_, i) => "T" + (i + 1));
  return xlsx({
    "Tổng quan": [
      [
        "Từ",
        "Đến",
        "Múi giờ",
        "Phiên dữ liệu",
        "C",
        "D",
        "C − D",
        "SL",
        "SL chỉ báo cáo",
        "Tiền chỉ báo cáo",
      ],
      [
        r.from,
        r.to,
        r.timezone,
        r.revision,
        ...[r.c, r.d, r.difference, r.qty, r.onlyQty, r.onlyAmount].map(numeric),
      ],
    ],
    "Khách hàng C": [
      ["Khách hàng", ...months, "C"],
      ...r.customers.map((x) => [x.name, ...x.months.map(numeric), numeric(x.amount)]),
    ],
    "Sản phẩm D": [
      ["Khóa gốc", "Tên", "Nhóm trong kỳ", ...months, "D", "SL"],
      ...r.products.map((x) => [
        x.key,
        x.name,
        x.sku ?? "Chỉ báo cáo",
        ...x.months.map(numeric),
        numeric(x.amount),
        numeric(x.qty),
      ]),
    ],
    "Số lượng": [
      ["Khóa gốc", ...months, "SL"],
      ...r.products.map((x) => [x.key, ...x.quantities.map(numeric), numeric(x.qty)]),
    ],
    Phiếu: [
      ["Phiếu", "Ngày", "Phiên bản", "Nguồn", "Khách hàng", "C", "D", "C − D"],
      ...r.orders.map((x) => [
        x.code,
        x.day,
        x.version,
        x.origin,
        x.customer,
        ...[x.c, x.d, x.difference].map(numeric),
      ]),
    ],
    Dòng: [
      ["Phiếu", "Khóa gốc", "Tên", "SL", "D"],
      ...r.orders.flatMap((x) =>
        x.lines.map((l) => [x.code, l.key, l.name, numeric(l.qty), numeric(l.amount)]),
      ),
    ],
  });
}
