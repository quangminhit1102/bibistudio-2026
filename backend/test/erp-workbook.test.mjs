import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import http from "node:http";
import https from "node:https";
import { spawnSync } from "node:child_process";
import { unzipSync, zipSync, strToU8, strFromU8 } from "fflate";
import { makeWorkbook, spreadsheetNamespace } from "./fixtures/erp-workbooks.mjs";
import { readWorkbook } from "../dist/erp/import/workbook.js";
import { inspectArchive } from "../dist/erp/import/archive.js";
import { readRawCells } from "../dist/erp/import/xml-cells.js";

const options = {
  extension: ".xlsm",
  contentType: "application/vnd.ms-excel.sheet.macroEnabled.12",
};
async function* stream(bytes) {
  for (let i = 0; i < bytes.length; i += 777) yield bytes.subarray(i, i + 777);
}
const read = (name, extra = {}) =>
  readWorkbook(stream(makeWorkbook(name)), { ...options, ...extra });
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
test("standalone chart tabs are retained but not treated as worksheets", async () => {
  const p = unzipSync(makeWorkbook());
  p["xl/workbook.xml"] = strToU8(
    strFromU8(p["xl/workbook.xml"]).replace(
      "</sheets>",
      '<sheet name="Chart" sheetId="2" r:id="chart"/></sheets>',
    ),
  );
  p["xl/_rels/workbook.xml.rels"] = strToU8(
    strFromU8(p["xl/_rels/workbook.xml.rels"]).replace(
      "</Relationships>",
      '<Relationship Id="chart" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chartsheet" Target="chartsheets/sheet1.xml"/></Relationships>',
    ),
  );
  p["xl/chartsheets/sheet1.xml"] = strToU8(
    '<chartsheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
  );
  const w = await readWorkbook(stream(zipSync(p)), options);
  assert.ok(w.cells.length);
  assert.ok(w.cells.every((c) => c.sheet !== "Chart"));
  assert.ok(w.rawParts.has("xl/chartsheets/sheet1.xml"));
});

test("XLSM preserves raw cells formula caches and leading zero barcode without executing macros", async (t) => {
  let networkCalls = 0;
  const blocked = () => {
    networkCalls++;
    throw new Error("unexpected network");
  };
  for (const client of [http, https])
    for (const method of ["get", "request"]) t.mock.method(client, method, blocked);
  t.mock.method(globalThis, "fetch", blocked);
  globalThis.__erpMacroExecutions = 0;
  t.after(() => delete globalThis.__erpMacroExecutions);
  const bytes = makeWorkbook("external"),
    workbook = await readWorkbook(stream(bytes), options);
  const cell = (address) => workbook.cells.find((c) => c.address === address);
  assert.equal(cell("A1").value, "0012345678901");
  assert.equal(cell("B1").value, "9007199254740993.0001");
  assert.equal(cell("C1").formula, "SUM(A2:B2)");
  assert.equal(cell("C1").value, "19");
  assert.equal(cell("G1").value, "1.234567890123456789e+22");
  assert.equal(cell("E1").value, "  Đặng & Ánh  ");
  assert.equal(cell("A1").sheet, "Khách Hàng");
  assert.equal(cell("A1").rawPartHash, hash(workbook.rawParts.get("xl/worksheets/sheet1.xml")));
  assert.equal(workbook.sha256, hash(bytes));
  assert.equal(workbook.externalRelationships[0].target, "http://127.0.0.1:9/DO-NOT-FETCH");
  assert.equal(
    Buffer.from(workbook.rawParts.get("xl/vbaProject.bin")).toString(),
    "globalThis.__erpMacroExecutions = 123;",
  );
  assert.equal(networkCalls, 0);
  assert.equal(globalThis.__erpMacroExecutions, 0);
});

test("date systems and raw serial plus locale stay explicit and empty workbook is accepted", async () => {
  for (const [name, want] of [
    ["normal", false],
    ["1904", true],
  ]) {
    const workbook = await read(name),
      date = workbook.cells.find((c) => c.address === "D1");
    assert.equal(workbook.date1904, want);
    assert.equal(date.value, "60");
    assert.equal(date.numberFormat, "[$-vi-VN]dd/mm/yyyy");
  }
  assert.deepEqual((await read("empty")).cells, []);
  const xlsx = await read("xlsx", {
    extension: ".xlsx",
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  assert.equal(xlsx.cells[0].value, "0012345678901");
});

for (const name of [
  "encrypted",
  "corrupt",
  "duplicate",
  "traversal",
  "symlink",
  "malformed",
  "xxe",
  "namespace-spoof",
  "duplicate-cell",
]) {
  test(`rejects unsafe ${name} without accepting a partial workbook`, async () => {
    await assert.rejects(read(name), { code: "IMPORT_FILE_INVALID" });
  });
}
for (const name of [
  "entry-limit",
  "huge-shared",
  "row-limit",
  "cell-limit",
  "sparse-grid",
  "token-limit",
  "total-rows",
]) {
  test(`enforces ${name} before public display parsing`, async () => {
    await assert.rejects(read(name), { code: "IMPORT_FILE_LIMIT" });
  });
}
test("formula without saved cache fails closed", async () => {
  await assert.rejects(read("missing-cache"), { code: "FORMULA_CACHE_REQUIRED" });
});
test("namespace-aware public saxen events keep raw precision and reject malformed XML/entities", () => {
  const xml = `<s:worksheet xmlns:s="${spreadsheetNamespace}"><s:sheetData><s:row r="1"><s:c r="A1"><s:v>9007199254740993</s:v></s:c></s:row></s:sheetData></s:worksheet>`;
  assert.equal(readRawCells(xml, "S", [])[0].value, "9007199254740993");
  for (const bad of [xml.replace("</s:row>", ""), xml.replace("9007199254740993", "&custom;")])
    assert.throws(() => readRawCells(bad, "S", []), { code: "IMPORT_FILE_INVALID" });
});

test("foreign namespaces and nested fake sheetData cannot bypass worksheet footprint bounds", () => {
  for (const xml of [
    `<worksheet xmlns="${spreadsheetNamespace}"><sheetData><row r="1"><c xmlns="urn:evil" r="XFD50000"><v>1</v></c></row></sheetData></worksheet>`,
    `<worksheet xmlns="${spreadsheetNamespace}"><extLst><sheetData><row r="1"><c r="XFD50000"><v>1</v></c></row></sheetData></extLst></worksheet>`,
  ])
    assert.throws(() => readRawCells(xml, "S", []), { code: "IMPORT_FILE_INVALID" });
});
test("archive limits reject actual streamed bombs with lying sizes in bounded memory", () => {
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import{makeWorkbook}from'./backend/test/fixtures/erp-workbooks.mjs';import{inspectArchive}from'./backend/dist/erp/import/archive.js';import assert from'node:assert/strict';await assert.rejects(inspectArchive(makeWorkbook('bomb')),{code:'IMPORT_FILE_LIMIT'});console.log(process.resourceUsage().maxRSS);`,
    ],
    { cwd: new URL("../..", import.meta.url), encoding: "utf8", timeout: 60000 },
  );
  assert.equal(child.status, 0, child.stderr);
  assert.ok(Number(child.stdout.trim()) < 650000, child.stdout);
});
test("compressed stream budget closes the source without reading its unbounded tail", async () => {
  let pulled = 0,
    closed = false;
  async function* source() {
    try {
      for (let i = 0; i < 100; i++) {
        pulled++;
        yield new Uint8Array(1024 * 1024);
      }
    } finally {
      closed = true;
    }
  }
  await assert.rejects(readWorkbook(source(), options), { code: "IMPORT_FILE_LIMIT" });
  assert.ok(pulled <= 21);
  assert.equal(closed, true);
});
test("cancellation stops the source and rejects before parsing partial data", async () => {
  const controller = new AbortController();
  let closed = false;
  async function* source() {
    try {
      yield makeWorkbook("normal").subarray(0, 20);
      controller.abort();
      yield new Uint8Array(10);
    } finally {
      closed = true;
    }
  }
  await assert.rejects(readWorkbook(source(), { ...options, signal: controller.signal }), {
    code: "IMPORT_CANCELLED",
  });
  assert.equal(closed, true);
});
test("extension MIME and ZIP signature are independently required", async () => {
  await assert.rejects(read("normal", { extension: ".xls" }), { code: "IMPORT_FILE_INVALID" });
  await assert.rejects(read("normal", { contentType: "text/plain" }), {
    code: "IMPORT_FILE_INVALID",
  });
  await assert.rejects(inspectArchive(new Uint8Array([1, 2, 3])), { code: "IMPORT_FILE_INVALID" });
});

test("decimal and hex supplementary XML references decode once through raw and workbook readers", async () => {
  const xml = `<worksheet xmlns="${spreadsheetNamespace}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>&#128512; &#x1F600; &amp;#x1F600;</t></is></c></row></sheetData></worksheet>`;
  assert.equal(readRawCells(xml, "S", [])[0].value, "😀 😀 &#x1F600;");
  const w = await read("supplementary");
  assert.equal(w.cells.find((c) => c.address === "A1").value, "😀 &#128512;");
  assert.equal(w.cells.find((c) => c.address === "E1").value, "😀 &#x1F600;");
  assert.equal(w.cells.find((c) => c.address === "E1").displayValue, "😀 &#x1F600;");
  for (const reference of ["&#0;", "&#xD800;", "&#x110000;"])
    assert.throws(() => readRawCells(xml.replace("&#128512;", reference), "S", []), {
      code: "IMPORT_FILE_INVALID",
    });
});
test("empty caches and blank inline/shared strings remain distinct from missing caches", async () => {
  const w = await read("empty-strings");
  for (const address of ["A1", "C1", "E1"])
    assert.equal(w.cells.find((c) => c.address === address).value, "");
  assert.equal(w.cells.find((c) => c.address === "C1").formula, 'IF(1,"","x")');
  await assert.rejects(read("missing-cache"), { code: "FORMULA_CACHE_REQUIRED" });
});
test("XLSX display escape equivalence never replaces lexical cell evidence", async () => {
  const cell = (await read("escaped-controls")).cells.find((c) => c.address === "E1");
  assert.equal(cell.value, "A_x000D_B_x005F_x0041_");
  assert.equal(cell.displayValue, "A\rB_x0041_");
});
test("boolean and numeric 1904 epochs never expose contradictory public dates", async () => {
  for (const [flag, want] of [
    ["true", true],
    ["1", true],
    ["false", false],
    ["0", false],
  ]) {
    const workbook = await read(`epoch-${flag}`),
      cell = workbook.cells.find((c) => c.address === "D1");
    assert.equal(workbook.date1904, want);
    assert.equal(cell.value, "61");
    assert.equal(cell.displayValue, undefined);
  }
});
for (const name of ["combined-limit", "combined-shared"])
  test(`${name} counts formula and resolved cached text in one UTF-8 budget`, async () => {
    await assert.rejects(read(name), { code: "IMPORT_FILE_LIMIT" });
  });
test("explicit Internal relationships behave like omitted TargetMode", async () => {
  assert.equal((await read("internal")).cells[0].value, "0012345678901");
});
test("empty and tiny input chunks use bounded coalesced storage", () => {
  const child = spawnSync(
    process.execPath,
    [
      "--max-old-space-size=96",
      "--input-type=module",
      "-e",
      `import{makeWorkbook}from'./backend/test/fixtures/erp-workbooks.mjs';import{readWorkbook}from'./backend/dist/erp/import/workbook.js';import assert from'node:assert/strict';async function* source(){for(let i=0;i<1000000;i++)yield new Uint8Array(0);const bytes=makeWorkbook('normal');for(let i=0;i<bytes.length;i++)yield bytes.subarray(i,i+1);}const w=await readWorkbook(source(),{extension:'.xlsm',contentType:'application/vnd.ms-excel.sheet.macroEnabled.12'});assert.equal(w.cells[0].value,'0012345678901');`,
    ],
    { cwd: new URL("../..", import.meta.url), encoding: "utf8", timeout: 60000 },
  );
  assert.equal(child.status, 0, child.stderr.slice(-2500));
});
