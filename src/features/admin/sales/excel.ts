import { unzipSync, zipSync, strFromU8, strToU8 } from "fflate";
import { printDocument } from "./print-document";
import { saveExcel } from "../shared/lib/save-excel";
import type { SheetData, CellObject } from "write-excel-file/browser";
import type { PrintDraft } from "./print-draft";
import type { OrderAmounts } from "./print-document";
export function deliverySheet(d: PrintDraft, a: OrderAmounts) {
  const data: SheetData = [];
  // Reuse the printable document for all labels, optional sections and signatures.
  const doc = new DOMParser().parseFromString(printDocument(d, a), "text/html");
  const span = (text: string, size: number, style: Partial<CellObject> = {}): CellObject => ({
    value: text,
    type: String,
    columnSpan: size,
    wrap: true,
    fontFamily: "Arial",
    fontSize: 11,
    alignVertical: "center",
    ...style,
  });
  const lines = (text: string, chars: number) =>
    text.split("\n").reduce((n, t) => n + Math.max(1, Math.ceil(t.length / chars)), 0);
  // Merged cells have no reliable AutoFit. Approximate Word wrapping using the
  // actual Arial glyph widths, with a conservative fallback for non-browser tests.
  const context =
    typeof CanvasRenderingContext2D === "undefined"
      ? null
      : document.createElement("canvas").getContext("2d");
  function wrappedLines(text: string, widthPt: number, fallback: number) {
    if (!context) return lines(text, fallback);
    context.font = "11pt Arial";
    const width = (widthPt * 96) / 72;
    let count = 0;
    for (const paragraph of text.split("\n")) {
      count++;
      let line = "";
      for (const word of paragraph.split(" ")) {
        const candidate = line ? line + " " + word : word;
        if (context.measureText(candidate).width <= width) {
          line = candidate;
          continue;
        }
        if (line) count++;
        line = "";
        for (const char of word) {
          if (context.measureText(line + char).width > width) {
            count++;
            line = "";
          }
          line += char;
        }
      }
    }
    return count;
  }
  function full(text: string, style: Partial<CellObject> = {}) {
    data.push([
      span(text, 7, { height: 18 * lines(text, 94), ...style }),
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
  }
  for (const e of doc.querySelectorAll(".company p,h1,.document-number,.customer p,.billing > *")) {
    const title = e.matches("h1"),
      billing = e.matches(".billing > *");
    const text = e.textContent ?? "";
    full(text, {
      fontWeight: e.matches("h1,.company p,b") ? "bold" : undefined,
      fontSize: title ? 12 : billing || e.matches(".document-number") ? 10 : 11,
      align: title ? "center" : e.matches(".document-number") ? "right" : "left",
      alignVertical: title ? "bottom" : "center",
      height: e.matches(".customer p")
        ? 18 + 15.75 * (wrappedLines(text, 538, 94) - 1)
        : (title ? 18 : 0) + lines(text, 94) * (billing ? 15 : 18),
      ...(billing
        ? ({
            topBorderStyle: e.matches("b") ? "thin" : undefined,
            bottomBorderStyle: e.matches(":last-child") ? "thin" : undefined,
            leftBorderStyle: "thin",
            rightBorderStyle: "thin",
            // A global border color also draws internal horizontal rules.
            leftBorderColor: "#CAD9D0",
            rightBorderColor: "#CAD9D0",
            topBorderColor: e.matches("b") ? "#CAD9D0" : undefined,
            bottomBorderColor: e.matches(":last-child") ? "#CAD9D0" : undefined,
            indent: 1,
          } as Partial<CellObject>)
        : {}),
    });
    if (e.matches(".customer p:last-child,.billing > :last-child"))
      full(" ", { height: billing ? 9 : doc.querySelector(".billing") ? 23 : 18 });
  }
  const grid = {
    fontFamily: "Arial",
    fontSize: 11,
    borderStyle: "thin",
    borderColor: "#000000",
    alignVertical: "center",
  } as const;
  data.push(
    ["STT", "Mã hàng", "Sản phẩm", "Đơn vị", "Số lượng", "Đơn giá", "Thành tiền"].map(
      (value): CellObject => ({
        ...grid,
        height: 25,
        fontSize: 10,
        wrap: true,
        value,
        fontWeight: "bold",
        backgroundColor: "#324C45",
        textColor: "#FFFFFF",
        align: "center",
      }),
    ),
  );
  function amount(raw: string | number): CellObject {
    const value = Number(raw);
    if (
      !Number.isFinite(value) ||
      (String(raw).replace(/\.0+$/, "").replace(/\D/g, "").length > 15 &&
        !Number.isSafeInteger(value))
    )
      return { value: String(raw), type: String };
    return {
      value,
      type: Number,
      format: Number.isInteger(value) ? "#,##0" : "#,##0.##########",
      align: "right",
    };
  }
  d.items.forEach((l, i) => {
    const cells: CellObject[] = [
      { value: i + 1 },
      { value: l.code, type: String },
      { value: l.name, type: String, wrap: true },
      { value: l.unit },
      amount(l.quantity),
      amount(l.price),
      amount(a.amounts[i]),
    ];
    data.push(
      cells.map((cell, j) => ({
        ...grid,
        ...cell,
        align: [0, 3, 4].includes(j) ? "center" : cell.align,
        ...(j === 0
          ? {
              height: Math.max(
                21.1,
                5.5 +
                  15.6 *
                    Math.max(wrappedLines(l.name, 158, 24), lines(l.code, 13), lines(l.unit, 6)),
              ),
            }
          : {}),
        ...(j === 1 || j === 3 ? { wrap: true, fontSize: 10 } : {}),
        backgroundColor: i % 2 ? "#EFF3F1" : "#FFFFFF",
      })),
    );
  });
  function sum(label: string, n: string) {
    const style = { ...grid, backgroundColor: "#E1EBE4", fontWeight: "bold" as const };
    data.push([
      null,
      null,
      null,
      null,
      null,
      { value: label, ...style, align: "center", fontSize: 10, height: 21 },
      { ...amount(n), ...style, fontWeight: label === "Thành tiền" ? "bold" : undefined },
    ]);
  }
  sum("Tổng", a.subtotal);
  if (d.vat) sum("VAT " + d.vatRate + "%", a.vatAmount);
  sum("Thành tiền", a.total);
  const words = doc.querySelector(".words")!.textContent!;
  full(words, { fontStyle: "italic", alignVertical: "bottom", height: 20 + 17 * lines(words, 78) });
  const sides = Array.from(doc.querySelectorAll(".signatures > div"));
  for (const cls of ["date", "role", "hint", "name"]) {
    const [left, right] = sides.map((side) => side.querySelector("." + cls)?.textContent ?? "");
    if (!left && !right) continue;
    const style: Partial<CellObject> = {
      align: "center",
      alignVertical: "bottom",
      fontWeight: cls === "hint" ? undefined : "bold",
      fontStyle: cls === "hint" ? "italic" : undefined,
    };
    const height =
      (cls === "role" ? 0 : cls === "date" ? 31 : 34) +
      18 * Math.max(lines(left, 40), lines(right, 35));
    data.push([
      span(left, 3, { ...style, height }),
      null,
      null,
      span(right, 4, style),
      null,
      null,
      null,
    ]);
  }
  return data;
}
// The browser writer has no paper size or print titles API.
export async function deliveryWorkbook(d: PrintDraft, a: OrderAmounts) {
  const write = (await import("write-excel-file/browser")).default;
  const rows = deliverySheet(d, a);
  const header =
    rows.findIndex((r) => (r[0] as CellObject | null)?.value === "STT" && r[6] != null) + 1;
  const blob = await write(rows, {
    columns: [5.4, 15.2, 27.6, 8, 9.4, 10.8, 13.6].map((width) => ({ width })),
  }).toBlob();
  const files = unzipSync(new Uint8Array(await blob.arrayBuffer()));
  const sheet = "xl/worksheets/sheet1.xml",
    book = "xl/workbook.xml";
  // Fail explicitly if the writer changes its XML structure instead of silently losing print settings.
  function insert(part: string, anchor: string, xml: string) {
    const source = strFromU8(files[part]);
    if (!source.includes(anchor) || source.indexOf(anchor) !== source.lastIndexOf(anchor))
      throw new Error("Không thể thiết lập bản in Excel cho " + part);
    files[part] = strToU8(source.replace(anchor, () => xml));
  }
  if (!header) throw new Error("Thiếu tiêu đề bảng sản phẩm");
  insert(
    sheet,
    "<cols>",
    '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView showGridLines="0" workbookViewId="0"/></sheetViews><cols>',
  );
  insert(
    sheet,
    "</worksheet>",
    '<printOptions horizontalCentered="1"/><pageMargins left="0.3937" right="0.3937" top="0.3937" bottom="0.3937" header="0" footer="0"/><pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0"/></worksheet>',
  );
  insert(
    book,
    "<definedNames/>",
    `<definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">Sheet1!$A$1:$G$${rows.length}</definedName><definedName name="_xlnm.Print_Titles" localSheetId="0">Sheet1!$${header}:$${header}</definedName></definedNames>`,
  );
  const styles = "xl/styles.xml";
  insert(
    styles,
    "</borders>",
    '</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
  );
  insert(
    styles,
    "</cellXfs>",
    '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>',
  );
  return new Blob([new Uint8Array(zipSync(files))], { type: blob.type });
}
export async function exportDelivery(d: PrintDraft, a: OrderAmounts) {
  const name =
    d.customer
      .replace(/[\\/:*?"<>|]/g, "-")
      .trim()
      .slice(0, 90) || "khach-hang";
  return saveExcel(
    "phieu-giao-hang-" + name + "-" + d.date.split("-").reverse().join("") + ".xlsx",
    () => deliveryWorkbook(d, a),
  );
}
