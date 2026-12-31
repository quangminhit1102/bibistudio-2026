import { createHash } from "node:crypto";
import { Parser } from "saxen";
import { ApiError } from "../../http/errors";
import { boundedText, fileLimit, IMPORT_LIMITS, invalidFile, type Cell } from "./contracts";

export const SHEET_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
export const REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
export const OFFICE_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
type Hooks = {
  open?: (name: string, attrs: Record<string, string>, path: readonly string[]) => void;
  text?: (text: string, path: readonly string[]) => void;
  close?: (name: string, path: readonly string[]) => void;
};

function numericReference(reference: string): number {
  const code = Number.parseInt(
    reference.slice(reference[2] === "x" ? 3 : 2, -1),
    reference[2] === "x" ? 16 : 10,
  );
  if (
    !Number.isSafeInteger(code) ||
    !(
      [9, 10, 13].includes(code) ||
      (code >= 32 && code <= 0xd7ff) ||
      (code >= 0xe000 && code <= 0xfffd) ||
      (code >= 0x10000 && code <= 0x10ffff)
    )
  )
    throw invalidFile();
  return code;
}

export function normalizeXmlReferences(xml: string): string {
  return xml.replace(
    /<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|&#(?:x[0-9A-Fa-f]+|\d+);/g,
    (reference) => {
      if (reference.startsWith("<")) return reference;
      const code = numericReference(reference);
      return code >= 0x10000 ? String.fromCodePoint(code) : reference;
    },
  );
}

function decoded(value: string): string {
  if (/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(value)) throw invalidFile();
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  const text = value.replace(
    /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g,
    (reference: string, key: string) =>
      key.startsWith("#") ? String.fromCodePoint(numericReference(reference)) : named[key],
  );
  for (const c of text) {
    const code = c.charCodeAt(0);
    if ((code < 32 && ![9, 10, 13].includes(code)) || code === 65534 || code === 65535)
      throw invalidFile();
  }
  return text;
}

export function walkXml(xml: string, root: string, hooks: Hooks): void {
  const parser = new Parser(),
    stack: string[] = [];
  let roots = 0;
  parser.ns({
    [SHEET_NS]: "s",
    [REL_NS]: "p",
    [OFFICE_NS]: "r",
    "http://www.w3.org/XML/1998/namespace": "xml",
  });
  parser.on("error", () => {
    throw invalidFile();
  });
  parser.on("warn", () => {
    throw invalidFile();
  });
  parser.on("attention", () => {
    throw invalidFile();
  });
  parser.on("openTag", (name, getAttrs) => {
    if (stack.length === 0) {
      if (++roots !== 1 || name !== root) throw invalidFile();
    }
    if (stack.length >= 64) throw fileLimit();
    const attrs = getAttrs();
    if (Object.keys(attrs).length > 512) throw fileLimit();
    for (const key of Object.keys(attrs)) attrs[key] = boundedText(decoded(attrs[key]));
    stack.push(name);
    hooks.open?.(name, attrs, stack);
  });
  parser.on("text", (value) => {
    const text = decoded(value);
    if (!stack.length && text.trim()) throw invalidFile();
    hooks.text?.(text, stack);
  });
  parser.on("cdata", (text) => {
    if (!stack.length) throw invalidFile();
    hooks.text?.(text, stack);
  });
  parser.on("closeTag", (name) => {
    if (stack.at(-1) !== name) throw invalidFile();
    hooks.close?.(name, stack);
    stack.pop();
  });
  const error = parser.parse(normalizeXmlReferences(xml));
  if (error || stack.length || roots !== 1) throw invalidFile();
}

export function cellCoordinates(
  address: string,
  maxRow: number = IMPORT_LIMITS.rows,
): { row: number; column: number } {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(address);
  if (!match) throw invalidFile();
  const row = Number(match[2]);
  let column = 0;
  for (const c of match[1]) column = column * 26 + c.charCodeAt(0) - 64;
  if (row > maxRow || column > 16384) throw fileLimit();
  return { row, column };
}

export function readWorksheet(
  xml: string,
  sheet: string,
  sharedStrings: string[],
  template = false,
): { cells: Cell[]; rowCount: number; maxRow: number; maxColumn: number } {
  const cells: Cell[] = [];
  const handler = worksheetHandler(
    sheet,
    sharedStrings,
    template,
    createHash("sha256").update(xml).digest("hex"),
    (cell) => cells.push(cell),
  );
  walkXml(xml, "s:worksheet", handler.hooks);
  return { cells, ...handler.stats() };
}
export function worksheetHandler(
  sheet: string,
  sharedStrings: string[],
  template: boolean,
  hash: string,
  consume: (cell: Cell) => void,
  job = false,
) {
  const seen = new Set<string>();
  const limit = job ? 1048576 : IMPORT_LIMITS.rows;
  let count = 0;
  let row = 0,
    rowCount = 0,
    previousRow = 0,
    maxColumn = 0,
    cell: Cell | undefined,
    value = "",
    formula = "",
    inline = "",
    seenValue = false,
    seenFormula = false;
  let expanded = 0;
  const hooks: Hooks = {
    open(name, attrs, path) {
      const local = name.split(":").at(-1);
      if (local === "sheetData" && (name !== "s:sheetData" || path.length !== 2))
        throw invalidFile();
      if (
        local === "row" &&
        (name !== "s:row" || path.length !== 3 || path.at(-2) !== "s:sheetData")
      )
        throw invalidFile();
      if (
        local === "c" &&
        (name !== "s:c" ||
          path.length !== 4 ||
          path.at(-2) !== "s:row" ||
          path.at(-3) !== "s:sheetData")
      )
        throw invalidFile();
      if (cell && (local === "v" || local === "f") && (name !== `s:${local}` || path.length !== 5))
        throw invalidFile();
      if (name === "s:row" && path.length === 3 && path.at(-2) === "s:sheetData") {
        if (!/^[1-9]\d*$/.test(attrs.r ?? "")) throw invalidFile();
        row = Number(attrs.r);
        if (row > limit || ++rowCount > (job ? 100000 : IMPORT_LIMITS.rows)) throw fileLimit();
        if (row <= previousRow) throw invalidFile();
        previousRow = row;
        seen.clear();
      }
      if (
        name === "s:c" &&
        path.length === 4 &&
        path.at(-2) === "s:row" &&
        path.at(-3) === "s:sheetData"
      ) {
        if (cell || seen.has(attrs.r)) throw invalidFile();
        const position = cellCoordinates(attrs.r ?? "", limit);
        maxColumn = Math.max(maxColumn, position.column);
        if (position.row !== row) throw invalidFile();
        seen.add(attrs.r);
        if (++count > (job ? 500000 : template ? 16008 : IMPORT_LIMITS.cells)) throw fileLimit();
        const type = attrs.t ?? "n";
        if (!["n", "s", "str", "inlineStr", "b", "e", "d"].includes(type)) throw invalidFile();
        cell = { sheet, address: attrs.r, type, value: null, formula: null, rawPartHash: hash };
        if (attrs.s !== undefined) {
          if (!/^\d+$/.test(attrs.s) || Number(attrs.s) > 200000) throw invalidFile();
          cell.styleIndex = Number(attrs.s);
        }
        value = "";
        formula = "";
        inline = "";
        seenValue = false;
        seenFormula = false;
      }
      if (cell && path.length === 5 && path.at(-2) === "s:c") {
        if (name === "s:v") {
          if (seenValue) throw invalidFile();
          seenValue = true;
        }
        if (name === "s:f") {
          if (seenFormula) throw invalidFile();
          seenFormula = true;
        }
      }
    },
    text(text, path) {
      if (!cell) return;
      if (path.length === 5 && path.at(-1) === "s:v" && path.at(-2) === "s:c")
        value = boundedText(value + text);
      if (path.length === 5 && path.at(-1) === "s:f" && path.at(-2) === "s:c")
        formula = boundedText(formula + text);
      if (path.at(-1) === "s:t" && path[4] === "s:is" && !path.includes("s:rPh"))
        inline = boundedText(inline + text);
    },
    close(name, path) {
      if (name !== "s:c" || !cell || path.length !== 4 || path.at(-2) !== "s:row") return;
      cell.formula = seenFormula ? formula : null;
      if (!template && seenFormula && (!seenValue || (value === "" && cell.type !== "str")))
        throw new ApiError(
          400,
          "FORMULA_CACHE_REQUIRED",
          "Công thức Excel chưa có kết quả lưu sẵn",
        );
      if (cell.type === "s") {
        if (!seenValue || !/^\d+$/.test(value) || Number(value) >= sharedStrings.length)
          throw invalidFile();
        cell.value = boundedText(sharedStrings[Number(value)]);
      } else if (cell.type === "inlineStr") cell.value = inline;
      else if (seenValue) {
        if (
          cell.type === "n" &&
          value !== "" &&
          !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim())
        )
          throw invalidFile();
        if (cell.type === "b" && !/^[01]$/.test(value)) throw invalidFile();
        cell.value = value;
      }
      if (
        Buffer.byteLength(cell.value ?? "", "utf8") +
          Buffer.byteLength(cell.formula ?? "", "utf8") >
        IMPORT_LIMITS.cellBytes
      )
        throw fileLimit();
      if (
        template &&
        (expanded += (cell.value?.length ?? 0) + formula.length) > (job ? 16000000 : 300000)
      )
        throw fileLimit();
      if (cell.value !== null) {
        let tokens = 0;
        for (const character of cell.value)
          if (character === "|" && ++tokens > IMPORT_LIMITS.documentTokens) throw fileLimit();
      }
      consume(cell);
      cell = undefined;
    },
  };
  return { hooks, stats: () => ({ rowCount, maxRow: previousRow, maxColumn }) };
}

export function readRawCells(xml: string, sheet: string, sharedStrings: string[]): Cell[] {
  return readWorksheet(xml, sheet, sharedStrings).cells;
}
