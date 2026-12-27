import { zipSync, strToU8 } from "fflate";
const xml = (s: string) =>
  Array.from(s)
    .filter((c) => c >= " " || "\n\t\r".includes(c))
    .join("")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
function para(text: string, align = "left", bold = false, size = 21, before = 0) {
  return `<w:p><w:pPr><w:spacing w:before="${before}" w:after="60"/><w:jc w:val="${align}"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/>${bold ? "<w:b/>" : ""}<w:sz w:val="${size}"/></w:rPr>${text
    .split("\n")
    .map((t) => '<w:t xml:space="preserve">' + xml(t) + "</w:t>")
    .join("<w:br/>")}</w:r></w:p>`;
}
function table(widths: number[], rows: string) {
  return (
    '<w:tbl><w:tblPr><w:tblW w:w="10760" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="60" w:type="dxa"/><w:right w:w="60" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>' +
    widths.map((w) => '<w:gridCol w:w="' + w + '"/>').join("") +
    "</w:tblGrid>" +
    rows +
    "</w:tbl>"
  );
}
export function docx(html: string) {
  const root = new DOMParser().parseFromString(html, "text/html");
  const text = (e: Element) => e.textContent ?? "";
  const widths = Array.from(root.querySelectorAll("col"), (c) =>
    Math.round(parseFloat(c.style.width) * 107.6),
  );
  const borders =
    "<w:tcBorders>" +
    ["top", "left", "bottom", "right"]
      .map((k) => "<w:" + k + ' w:val="single" w:sz="6"/>')
      .join("") +
    "</w:tcBorders>";
  const lines = Array.from(root.querySelectorAll("tr"), (tr) => {
    let i = 0;
    return (
      "<w:tr><w:trPr><w:cantSplit/>" +
      (tr.closest("thead") ? "<w:tblHeader/>" : "") +
      "</w:trPr>" +
      Array.from(tr.cells, (c) => {
        const w = widths.slice(i, i + c.colSpan).reduce((a, b) => a + b, 0);
        i += c.colSpan;
        const fill =
          c.tagName === "TH"
            ? "CCCCCC"
            : c.matches(".grand")
              ? "FFFF00"
              : c.matches(".subtotal")
                ? "FFFF99"
                : "FFFFFF";
        return `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/><w:gridSpan w:val="${c.colSpan}"/>${c.matches(".blank") ? "" : borders}<w:shd w:fill="${fill}"/><w:vAlign w:val="center"/></w:tcPr>${para(text(c), c.matches(".number") ? "right" : c.matches("th,.center,.sum-label") ? "center" : "left", fill !== "FFFFFF", 19, 55)}</w:tc>`;
      }).join("") +
      "</w:tr>"
    );
  }).join("");
  const heading = Array.from(
    root.querySelectorAll(".company p,h1,.document-number,.customer p"),
    (e) =>
      para(
        text(e),
        e.matches("h1") ? "center" : e.matches(".document-number") ? "right" : "left",
        e.matches("h1,.company p"),
        e.matches("h1") ? 25 : 21,
        e.matches("h1") ? 300 : 0,
      ),
  ).join("");
  const signatures = Array.from(
    root.querySelectorAll(".signatures div"),
    (d) =>
      '<w:tc><w:tcPr><w:tcW w:w="5380" w:type="dxa"/></w:tcPr>' +
      Array.from(d.querySelectorAll("p"), (e) =>
        para(text(e), "center", !e.matches(".hint"), 21, e.matches(".hint,.name") ? 600 : 0),
      ).join("") +
      "</w:tc>",
  ).join("");
  const body =
    heading +
    table(widths, lines) +
    para(text(root.querySelector(".words")!), "left", false, 21, 340) +
    table([5380, 5380], "<w:tr><w:trPr><w:cantSplit/></w:trPr>" + signatures + "</w:tr>");
  return zipSync({
    "[Content_Types].xml": strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    ),
    "_rels/.rels": strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    ),
    "word/document.xml": strToU8(
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
        body +
        '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="567" w:right="567" w:bottom="567" w:left="567" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr></w:body></w:document>',
    ),
  });
}
export function word(html: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([new Uint8Array(docx(html))], {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    }),
  );
  a.download = "phieu-giao-hang.docx";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
