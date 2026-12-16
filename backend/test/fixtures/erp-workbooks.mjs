import { zipSync, Zip, ZipDeflate, strToU8 } from "fflate";
import { createHash } from "node:crypto";
import { legacyBarcode } from "../../dist/erp/import/preflight.js";

export const domainSheets = {
  customers: "Khách Hàng",
  skus: "SP",
  orders: "Lịch Sử Đơn Hàng",
  receipts: "Nhập Kho",
};
export function domainFixture(corrected = true) {
  const cells = [];
  const ids = {};
  const approval = {
    mappingVersion: "approved-v1",
    approvedBy: "Minh/Q7",
    customerRows: {},
    customerCodes: {},
    businessRows: {},
    skuAliases: {},
    reportOnlyCodes: ["a11", "8938565196437"],
    exceptions: {},
  };
  let sequence = 1;
  const id = (key) =>
    (ids[key] ??= `10000000-0000-4000-8000-${String(sequence++).padStart(12, "0")}`);
  const put = (sheet, row, column, value, type = "inlineStr") => {
    let c = column,
      letters = "";
    while (c) {
      c--;
      letters = String.fromCharCode(65 + (c % 26)) + letters;
      c = Math.floor(c / 26);
    }
    cells.push({
      sheet,
      address: `${letters}${row}`,
      type,
      value,
      formula: null,
      rawPartHash: "a".repeat(64),
    });
  };
  const s = domainSheets;
  for (const sheet of Object.values(s)) put(sheet, 1, 1, "header");
  for (const [row, code, name, address, vat] of [
    [2, "KH2", "Khách trùng", "Địa chỉ đầu", "Có"],
    [3, "KH3", " Khách trùng ", "Địa chỉ cuối", "Không"],
    [4, "", "Khách khác", "Địa chỉ khác", "không"],
  ]) {
    for (const [i, v] of ["1", code, name, address, vat].entries()) put(s.customers, row, i + 1, v);
    approval.customerRows[`${s.customers}!${row}`] = id(`customer${row}`);
  }
  approval.customerCodes[`${s.customers}!4`] = "KH4";
  const missing = new Set([
    24,
    ...Array.from({ length: 23 }, (_, i) => 30 + i),
    ...Array.from({ length: 10 }, (_, i) => 59 + i),
  ]);
  for (let row = 2; row <= 68; row++) {
    const name =
      row === 3
        ? "Postcard – Việt Nam 😀 "
        : [43, 44].includes(row)
          ? "Combo trùng"
          : `Mặt hàng ${row}`;
    for (const [i, v] of [
      "1",
      name,
      [44, 55, 56].includes(row) ? "" : row === 2 ? "001234" : `K${row}`,
      [49, 50, 51, 52].includes(row) ? "" : "cái",
      !corrected && missing.has(row) ? "" : "1000",
    ].entries())
      put(s.skus, row, i + 1, v, i === 4 ? "n" : "inlineStr");
    approval.businessRows[`SP!${row}`] = id(`sku${row}`);
  }
  for (const [col, name, customer] of [
    [6, "Khách trùng", 2],
    [7, "Khách khác", 4],
    [24, " Khách trùng ", 2],
  ]) {
    put(s.skus, 1, col, name);
    approval.customerRows[`SP!1:${col}`] = id(`customer${customer}`);
  }
  put(s.skus, 2, 6, "999", "n");
  put(s.skus, 3, 6, "900", "n");
  put(s.skus, 2, 24, "0", "n");
  put(s.skus, 2, 7, "17.25", "n");
  const orders = [
    [2, "Khách khác", "57", "001234,3,19.0000|"],
    [12, "Khách khác", "1500000", "001234,100,17000|"],
    [16, "Khách khác", "6700000", "001234,400,0|001234,20,0|001234,30,0|K3,1,2700000|"],
    [25, "Khách khác", "660000", "a11,300,2200|"],
    [43, "Khách trùng", "1", "001234,1,1|"],
    [47, "Ngoài danh mục", "1", "001234,1,1|"],
    [78, "Khách khác", "2400000", "8938565196437,200,12000|"],
    [84, "Khách trùng", "1", "001234,1,1|"],
    [88, "Khách khác", "32", "001234,1,1|".repeat(32)],
    [101, "Khách khác", "1", "Postcard – Việt Nam 😀 ,1,1|"],
  ];
  for (const [row, name, amount, tokens] of orders) {
    for (const [i, v] of [
      row === 12 ? "46207.5" : "2026-07-04T20:36:26",
      name,
      amount,
      tokens,
      "1",
    ].entries())
      put(
        s.orders,
        row,
        i + 1,
        v,
        i === 0 ? (row === 12 ? "n" : "d") : i === 2 ? "n" : i === 4 ? "b" : "inlineStr",
      );
    approval.businessRows[`${s.orders}!${row}`] = id(`order${row}`);
    for (let token = 1; token <= tokens.split("|").length - 1; token++)
      approval.businessRows[`${s.orders}!${row}:4:${token}`] = id(`order${row}line${token}`);
  }
  for (const row of [43, 84]) approval.customerRows[`${s.orders}!${row}`] = id("customer3");
  approval.customerRows[`${s.orders}!47`] = id("customer4");
  approval.skuAliases[`${s.orders}!101:4:1`] = id("sku3");
  for (let row = 4; row <= 70; row++) {
    const skuRow = row - 2,
      name = cells.find((c) => c.sheet === s.skus && c.address === `B${skuRow}`).value;
    for (const [i, v] of [
      "1",
      "2026-08-24T08:00:00",
      `receipt-code-${row}`,
      name,
      "cái",
      [28, 45, 46].includes(row) ? "0" : "1",
    ].entries())
      put(s.receipts, row, i + 1, v, i === 1 ? "d" : i === 5 ? "n" : "inlineStr");
    approval.businessRows[`${s.receipts}!${row}`] = id(`receipt${row}`);
    approval.businessRows[`${s.receipts}!${row}:6`] = id(`receipt${row}line`);
    approval.skuAliases[`${s.receipts}!${row}:6`] = id(`sku${skuRow}`);
  }
  const workbook = {
    sha256: "b".repeat(64),
    cells,
    rawParts: new Map(),
    date1904: false,
    externalRelationships: [],
  };
  const decisionFingerprint = (sheet, row, column = null, ordinal = null) => {
    const width = sheet === s.orders ? 5 : 6,
      fields = Array.from({ length: width }, (_, i) => {
        const c = cells.find(
          (c) => c.sheet === sheet && c.address === `${String.fromCharCode(65 + i)}${row}`,
        );
        return { value: c?.value ?? null, type: c?.type ?? null };
      });
    const date = fields[sheet === s.orders ? 0 : 1];
    const timestamp =
      date.type === "n"
        ? new Date(
            Date.UTC(1899, 11, 30) + Number(date.value) * 86400000 - 7 * 3600000,
          ).toISOString()
        : new Date(date.value + "+07:00").toISOString();
    return createHash("sha256")
      .update(
        JSON.stringify([
          sheet === s.receipts ? "receipt_decision_v3" : "source_decision_v2",
          sheet,
          row,
          column,
          ordinal,
          fields,
          false,
          timestamp,
          ...(sheet === s.receipts
            ? [legacyBarcode(cells.find((c) => c.sheet === sheet && c.address === `C${row}`))]
            : []),
        ]),
      )
      .digest("hex");
  };
  for (const [key, businessId] of Object.entries(approval.skuAliases)) {
    const [, sheet, row, column, ordinal] = /^(.*)!(\d+):(\d+)(?::(\d+))?$/.exec(key);
    approval.skuAliases[key] = {
      businessId,
      fingerprint: decisionFingerprint(
        sheet,
        Number(row),
        Number(column),
        ordinal ? Number(ordinal) : null,
      ),
    };
  }
  for (const [sheet, rows] of [
    [s.orders, [12, 16, 25, 78]],
    [s.receipts, [28, 45, 46]],
  ])
    for (const row of rows) {
      approval.exceptions[`${sheet}!${row}`] = {
        fingerprint: decisionFingerprint(sheet, row),
        reference: `Minh/Q7/${sheet}/${row}`,
      };
    }
  const set = (sheet, address, value, type) => {
    const cell = cells.find((c) => c.sheet === sheet && c.address === address);
    if (cell) {
      cell.value = value;
      if (type) cell.type = type;
    } else {
      const letters = address.match(/^[A-Z]+/)[0];
      let column = 0;
      for (const letter of letters) column = column * 26 + letter.charCodeAt(0) - 64;
      put(sheet, Number(address.slice(letters.length)), column, value, type);
    }
  };
  return { workbook, approval, ids, set };
}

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
