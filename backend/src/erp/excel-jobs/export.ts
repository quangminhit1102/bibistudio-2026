import type { Response } from "express";
import type { Pool, RowDataPacket } from "mysql2/promise";
import { once } from "node:events";
import { Zip, ZipDeflate, unzipSync, strToU8 } from "fflate";
import { excelMime, xlsx, escapeExcelText } from "../reports/excel";
import type { Job } from "./store";
const select =
  "SELECT id,sheet,row_num AS `row`,column_name AS `column`,cell_value AS value,reason AS message,related_row AS relatedRow FROM excel_errors WHERE job_id=?";
export async function issues(pool: Pool, id: string, start: number) {
  const [rows] = await pool.query<RowDataPacket[]>(
    select + " ORDER BY row_num,id LIMIT 50 OFFSET ?",
    [id, start],
  );
  return rows;
}
// Reuse the workbook envelope, but stream the worksheet with inline strings, never formulas.
export async function exportIssues(pool: Pool, job: Job, res: Response) {
  const files = unzipSync(xlsx({ Lỗi: [] }));
  const path = "xl/worksheets/sheet1.xml";
  const [header, tail] = Buffer.from(files[path]).toString().split("<sheetData></sheetData>");
  res.type(excelMime).attachment("errors.xlsx");
  let blocked = false;
  const zip = new Zip((error, data, final) => {
    if (error) throw error;
    if (!res.write(data)) blocked = true;
    if (final) res.end();
  });
  for (const [name, data] of Object.entries(files)) {
    if (name === path) continue;
    const file = new ZipDeflate(name);
    zip.add(file);
    file.push(data, true);
  }
  const page = new ZipDeflate(path, { level: 1 });
  zip.add(page);
  let n = 0;
  function row(values: unknown[]) {
    n++;
    const cells = values
      .map(
        (v, i) =>
          '<c r="' +
          String.fromCharCode(65 + i) +
          n +
          '" t="inlineStr"><is><t xml:space="preserve">' +
          escapeExcelText(String(v ?? "")) +
          "</t></is></c>",
      )
      .join("");
    page.push(strToU8('<row r="' + n + '">' + cells + "</row>"));
  }
  page.push(strToU8(header + "<sheetData>"));
  row(["Trang tính", "Dòng", "Cột", "Giá trị", "Lỗi", "Dòng liên quan"]);
  let lastRow = 0,
    lastId = "0";
  while (!res.destroyed) {
    const [rows] = await pool.execute<RowDataPacket[]>(
      select + " AND (row_num>? OR (row_num=? AND id>?)) ORDER BY row_num,id LIMIT 500",
      [job.id, lastRow, lastRow, lastId],
    );
    if (!rows.length) break;
    for (const r of rows) {
      row([r.sheet, r.row, r.column, r.value, r.message, r.relatedRow]);
      lastRow = r.row;
      lastId = String(r.id);
    }
    if (blocked && res.writableNeedDrain && !res.destroyed) {
      const ac = new AbortController();
      const close = () => ac.abort();
      res.once("close", close);
      try {
        await once(res, "drain", { signal: ac.signal });
      } finally {
        res.off("close", close);
      }
    }
    blocked = false;
  }
  if (res.destroyed) return;
  page.push(strToU8("</sheetData>" + tail), true);
  zip.end();
}
