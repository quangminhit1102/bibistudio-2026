import { zipSync, Zip, ZipDeflate, strToU8 } from "fflate";

export const spreadsheetNamespace = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const packageRelationships = "http://schemas.openxmlformats.org/package/2006/relationships";

function lyingBomb() {
  const chunks = [];
  const zip = new Zip((error, data) => {
    if (error) throw error;
    chunks.push(data);
  });
  const entry = new ZipDeflate("xl/bomb.bin", { level: 6 });
  zip.add(entry);
  const block = new Uint8Array(65536);
  for (let i = 0; i < 3216; i++) entry.push(block, i === 3215);
  zip.end();
  const bytes = Buffer.concat(chunks);
  const central = bytes.readUInt32LE(bytes.length - 6);
  bytes.writeUInt32LE(1, central + 24);
  bytes.writeUInt32LE(1, central - 4);
  return new Uint8Array(bytes);
}

export function makeWorkbook(caseName = "normal") {
  if (caseName === "bomb") return lyingBomb();
  let rows =
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>9007199254740993.0001</v></c><c r="C1"><f>SUM(A2:B2)</f><v>19</v></c><c r="D1" s="1"><v>60</v></c><c r="E1" t="inlineStr"><is><t xml:space="preserve">  Đặng &amp; Ánh  </t></is></c><c r="F1" t="b"><v>1</v></c><c r="G1"><v>1.234567890123456789e+22</v></c></row><row r="2"><c r="A2"><v>0</v></c><c r="B2"><v>19</v></c></row>';
  let shared = "<si><t>0012345678901</t></si>";
  if (caseName === "missing-cache")
    rows = rows.replace("<f>SUM(A2:B2)</f><v>19</v>", "<f>SUM(A2:B2)</f>");
  if (caseName === "huge-shared") shared = `<si><t>${"x".repeat(32769)}</t></si>`;
  if (caseName === "supplementary") {
    shared = "<si><t>&#128512; &amp;#128512;</t></si>";
    rows = rows.replace("  Đặng &amp; Ánh  ", "&#x1F600; &amp;#x1F600;");
  }
  if (caseName === "empty-strings") {
    shared = "<si><t></t></si>";
    rows = rows
      .replace("<f>SUM(A2:B2)</f><v>19</v>", "<f>IF(1,&quot;&quot;,&quot;x&quot;)</f><v/>")
      .replace('<c r="C1">', '<c r="C1" t="str">')
      .replace("  Đặng &amp; Ánh  ", "");
  }
  if (caseName === "escaped-controls")
    rows = rows.replace("  Đặng &amp; Ánh  ", "A_x000D_B_x005F_x0041_");
  if (caseName === "combined-limit")
    rows = rows.replace(
      '<c r="C1"><f>SUM(A2:B2)</f><v>19</v></c>',
      `<c r="C1" t="str"><f>SUM(A1:A123456)</f><v>${"a".repeat(32768)}</v></c>`,
    );
  if (caseName === "combined-shared") {
    shared = `<si><t>${"a".repeat(32768)}</t></si>`;
    rows = rows.replace(
      '<c r="C1"><f>SUM(A2:B2)</f><v>19</v></c>',
      '<c r="C1" t="s"><f>SUM(A1:A123456)</f><v>0</v></c>',
    );
  }
  if (caseName === "duplicate-cell") rows = rows.replace("</row>", '<c r="A1"><v>1</v></c></row>');
  if (caseName === "row-limit") rows = '<row r="50001"><c r="A50001"><v>1</v></c></row>';
  if (caseName === "sparse-grid")
    rows =
      '<row r="1"><c r="A1"><v>1</v></c></row><row r="50000"><c r="XFD50000"><v>1</v></c></row>';
  if (caseName === "cell-limit") {
    const all = [];
    for (let i = 0; i < 200001; i++) {
      const row = Math.floor(i / 16) + 1,
        col = String.fromCharCode(65 + (i % 16));
      if (i % 16 === 0) all.push(`<row r="${row}">`);
      all.push(`<c r="${col}${row}"><v>1</v></c>`);
      if (i % 16 === 15 || i === 200000) all.push("</row>");
    }
    rows = all.join("");
  }
  const empty = caseName === "empty";
  if (caseName === "token-limit")
    rows = `<row r="1"><c r="A1" t="inlineStr"><is><t>${"key,1,1|".repeat(1001)}</t></is></c></row>`;
  const parts = {
    "[Content_Types].xml":
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    "_rels/.rels": `<Relationships xmlns="${packageRelationships}"><Relationship Id="office" Type="${relationships}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${spreadsheetNamespace}" xmlns:r="${relationships}"><workbookPr date1904="${caseName === "1904" ? 1 : 0}"/><sheets>${empty ? "" : '<sheet name="Khách Hàng" sheetId="1" r:id="rId1"/>'}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${packageRelationships}">${empty ? "" : `<Relationship Id="rId1" Type="${relationships}/worksheet" Target="worksheets/sheet1.xml"/>`}<Relationship Id="styles" Type="${relationships}/styles" Target="styles.xml"/><Relationship Id="strings" Type="${relationships}/sharedStrings" Target="sharedStrings.xml"/>${caseName === "external" ? `<Relationship Id="external" Type="${relationships}/externalLink" TargetMode="External" Target="http://127.0.0.1:9/DO-NOT-FETCH"/>` : ""}</Relationships>`,
    "xl/styles.xml": `<styleSheet xmlns="${spreadsheetNamespace}"><numFmts count="1"><numFmt numFmtId="164" formatCode="[$-vi-VN]dd/mm/yyyy"/></numFmts><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>`,
    "xl/sharedStrings.xml": `<sst xmlns="${spreadsheetNamespace}">${shared}</sst>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${spreadsheetNamespace}"><sheetData>${rows}</sheetData></worksheet>`,
    "xl/vbaProject.bin": "globalThis.__erpMacroExecutions = 123;",
  };
  if (caseName === "xlsx") {
    delete parts["xl/vbaProject.bin"];
    parts["[Content_Types].xml"] = parts["[Content_Types].xml"].replace(
      "application/vnd.ms-excel.sheet.macroEnabled.main+xml",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
    );
  }
  if (caseName === "1904-true")
    parts["xl/workbook.xml"] = parts["xl/workbook.xml"].replace('date1904="0"', 'date1904="true"');
  if (caseName === "internal")
    parts["xl/_rels/workbook.xml.rels"] = parts["xl/_rels/workbook.xml.rels"].replace(
      'Target="worksheets/sheet1.xml"',
      'TargetMode="Internal" Target="worksheets/sheet1.xml"',
    );
  if (caseName.startsWith("epoch-")) {
    const flag = caseName.slice(6);
    parts["xl/workbook.xml"] = parts["xl/workbook.xml"].replace(
      'date1904="0"',
      `date1904="${flag}"`,
    );
    parts["xl/worksheets/sheet1.xml"] = parts["xl/worksheets/sheet1.xml"].replace(
      "<v>60</v>",
      "<v>61</v>",
    );
  }
  if (caseName === "total-rows") {
    const emptyRows = Array.from({ length: 30000 }, (_, i) => `<row r="${i + 1}"/>`).join("");
    parts["xl/worksheets/sheet1.xml"] =
      `<worksheet xmlns="${spreadsheetNamespace}"><sheetData>${emptyRows}</sheetData></worksheet>`;
    parts["xl/worksheets/sheet2.xml"] = parts["xl/worksheets/sheet1.xml"];
    parts["xl/workbook.xml"] = parts["xl/workbook.xml"].replace(
      "</sheets>",
      '<sheet name="Second" sheetId="2" r:id="rId2"/></sheets>',
    );
    parts["xl/_rels/workbook.xml.rels"] = parts["xl/_rels/workbook.xml.rels"].replace(
      "</Relationships>",
      `<Relationship Id="rId2" Type="${relationships}/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`,
    );
  }
  if (caseName === "malformed")
    parts["xl/worksheets/sheet1.xml"] = parts["xl/worksheets/sheet1.xml"].replace(
      "</sheetData>",
      "",
    );
  if (caseName === "xxe")
    parts["xl/worksheets/sheet1.xml"] =
      '<!DOCTYPE worksheet [<!ENTITY secret SYSTEM "http://127.0.0.1:9/XXE">]>' +
      parts["xl/worksheets/sheet1.xml"];
  if (caseName === "namespace-spoof")
    parts["xl/worksheets/sheet1.xml"] = parts["xl/worksheets/sheet1.xml"].replace(
      spreadsheetNamespace,
      "urn:evil",
    );
  if (caseName === "traversal") parts["../bad.xml"] = "bad";
  if (caseName === "entry-limit") for (let i = 0; i < 2001; i++) parts[`extras/${i}`] = "";
  if (caseName === "duplicate") {
    parts["duplicate-a"] = "a";
    parts["duplicate-b"] = "b";
  }
  if (caseName === "symlink")
    parts["unsafe-link"] = [strToU8("xl/workbook.xml"), { os: 3, attrs: 0xa1ff0000 }];
  const input = Object.fromEntries(
    Object.entries(parts).map(([name, value]) => [
      name,
      typeof value === "string" ? strToU8(value) : value,
    ]),
  );
  const bytes = Buffer.from(zipSync(input, { level: caseName === "corrupt" ? 0 : 6 }));
  if (caseName === "encrypted") {
    bytes.writeUInt16LE(bytes.readUInt16LE(6) | 1, 6);
    const central = bytes.readUInt32LE(bytes.length - 6);
    bytes.writeUInt16LE(bytes.readUInt16LE(central + 8) | 1, central + 8);
  }
  if (caseName === "duplicate")
    for (let at = 0; (at = bytes.indexOf("duplicate-b", at)) !== -1; at += 11) bytes[at + 10] = 97;
  if (caseName === "corrupt") {
    const at = bytes.indexOf("0012345678901");
    if (at < 0) throw new Error("fixture marker missing");
    bytes[at] = 57;
  }
  return new Uint8Array(bytes);
}
