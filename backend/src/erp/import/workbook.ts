import { createHash } from "node:crypto";
import path from "node:path";
import { setImmediate as yieldTurn } from "node:timers/promises";
import readXlsxFile from "read-excel-file/node";
import { zipSync } from "fflate";
import { directory, inspectArchive } from "./archive";
import {
  boundedText,
  checkCancelled,
  fileLimit,
  IMPORT_LIMITS,
  invalidFile,
  type Workbook,
} from "./contracts";
import {
  cellCoordinates,
  normalizeXmlReferences,
  OFFICE_NS,
  readWorksheet,
  walkXml,
  worksheetHandler,
  SHEET_NS,
} from "./xml-cells";

type Relationship = { id: string; type: string; target: string; external: boolean };
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function displayEquivalent(value: string | null): string {
  return (value ?? "").replace(/_x([0-9a-fA-F]{4})_/g, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

function text(bytes: Uint8Array): string {
  const encoding =
    bytes[0] === 255 && bytes[1] === 254
      ? "utf-16le"
      : bytes[0] === 254 && bytes[1] === 255
        ? "utf-16be"
        : "utf-8";
  return new TextDecoder(encoding, { fatal: true }).decode(bytes);
}

function targetPart(source: string, target: string): string {
  if (!target || /[\\?#]/.test(target) || [...target].some((c) => c.charCodeAt(0) < 32))
    throw invalidFile();
  const decoded = decodeURIComponent(target);
  if (decoded.includes(":") || decoded.includes("\\")) throw invalidFile();
  const resolved = path.posix.normalize(
    decoded.startsWith("/")
      ? decoded.slice(1)
      : path.posix.join(path.posix.dirname(source), decoded),
  );
  if (resolved === ".." || resolved.startsWith("../") || resolved.startsWith("/"))
    throw invalidFile();
  return resolved;
}

export async function readWorkbook(
  input: AsyncIterable<Uint8Array>,
  options: {
    extension: ".xlsm" | ".xlsx";
    contentType: string;
    signal?: AbortSignal;
    jobCell?: (cell: Workbook["cells"][number], date1904: boolean) => void;
    templateSheet?: string | true; // true accepts any single worksheet name for legacy price templates.
  },
): Promise<Workbook> {
  try {
    const mime =
      options.extension === ".xlsm"
        ? "application/vnd.ms-excel.sheet.macroEnabled.12"
        : options.extension === ".xlsx"
          ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          : null;
    if (!mime || options.contentType !== mime) throw invalidFile();
    checkCancelled(options.signal);
    const chunks: Uint8Array[] = [];
    let size = 0,
      pending = Buffer.allocUnsafe(65536),
      used = 0;
    for await (const chunk of input) {
      checkCancelled(options.signal);
      if (!(chunk instanceof Uint8Array)) throw invalidFile();
      if (chunk.length === 0) continue;
      size += chunk.length;
      if (size > IMPORT_LIMITS.compressed) throw fileLimit();
      let offset = 0;
      while (offset < chunk.length) {
        const take = Math.min(pending.length - used, chunk.length - offset);
        pending.set(chunk.subarray(offset, offset + take), used);
        used += take;
        offset += take;
        if (used === pending.length) {
          chunks.push(pending);
          pending = Buffer.allocUnsafe(65536);
          used = 0;
        }
      }
    }
    if (used) chunks.push(pending.subarray(0, used));
    const bytes = Buffer.concat(chunks, size);
    chunks.length = 0;
    const deferred = options.jobCell ? new Set<string>() : undefined;
    const rawParts = await inspectArchive(
      bytes,
      options.signal,
      deferred ? 64 * 1024 * 1024 : options.templateSheet ? 4 * 1024 * 1024 : undefined,
      deferred,
    );
    const parsedParts = new Set<string>();
    const required = (part: string) => {
      const bytes = rawParts.get(part);
      if (!bytes) throw invalidFile();
      parsedParts.add(part);
      return text(bytes);
    };
    const allRelationships = new Map<string, Relationship[]>(),
      externalRelationships: Workbook["externalRelationships"] = [];
    for (const [part, bytes] of rawParts) {
      if (!part.endsWith(".rels")) continue;
      parsedParts.add(part);
      if (path.posix.basename(path.posix.dirname(part)) !== "_rels") throw invalidFile();
      const source =
        part === "_rels/.rels"
          ? ""
          : path.posix.join(
              path.posix.dirname(path.posix.dirname(part)),
              path.posix.basename(part).slice(0, -5),
            );
      const relationships: Relationship[] = [],
        ids = new Set<string>();
      walkXml(text(bytes), "p:Relationships", {
        open(name, a, p) {
          if (name !== "p:Relationship" || p.length !== 2) return;
          if (
            !a.Id ||
            !a.Type ||
            !a.Target ||
            ids.has(a.Id) ||
            (a.TargetMode !== undefined && !["External", "Internal"].includes(a.TargetMode))
          )
            throw invalidFile();
          ids.add(a.Id);
          const r = {
            id: a.Id,
            type: a.Type,
            target: a.Target,
            external: a.TargetMode === "External",
          };
          relationships.push(r);
          if (!r.external) targetPart(source, r.target);
          if (r.external)
            externalRelationships.push({ part, id: r.id, type: r.type, target: r.target });
        },
      });
      allRelationships.set(part, relationships);
    }
    const office = allRelationships
      .get("_rels/.rels")
      ?.filter((r) => r.type === `${OFFICE_NS}/officeDocument` && !r.external);
    if (office?.length !== 1) throw invalidFile();
    const workbookPart = targetPart("", office[0].target),
      relationsPart = path.posix.join(
        path.posix.dirname(workbookPart),
        "_rels",
        path.posix.basename(workbookPart) + ".rels",
      ),
      relations = allRelationships.get(relationsPart) ?? [];
    const related = (kind: string) => {
      const rs = relations.filter((r) => r.type === `${OFFICE_NS}/${kind}` && !r.external);
      if (rs.length > 1) throw invalidFile();
      return rs[0] ? targetPart(workbookPart, rs[0].target) : undefined;
    };
    const strings: string[] = [],
      sharedPart = related("sharedStrings");
    if (sharedPart) {
      let value = "";
      walkXml(required(sharedPart), "s:sst", {
        open(n, a, p) {
          if (n === "s:si" && p.length === 2) {
            if (strings.length >= (deferred ? 500000 : IMPORT_LIMITS.cells)) throw fileLimit();
            value = "";
          }
        },
        text(t, p) {
          if (p.at(-1) === "s:t" && p.includes("s:si") && !p.includes("s:rPh"))
            value = boundedText(value + t);
        },
        close(n, p) {
          if (n === "s:si" && p.length === 2) strings.push(value);
        },
      });
    }
    const formats = new Map<string, string>(),
      styles: (string | undefined)[] = [],
      styleIds: string[] = [],
      stylePart = related("styles");
    if (stylePart)
      walkXml(required(stylePart), "s:styleSheet", {
        open(n, a, p) {
          if (n === "s:numFmt" && p.at(-2) === "s:numFmts") {
            if (!a.numFmtId || a.formatCode === undefined || formats.has(a.numFmtId))
              throw invalidFile();
            formats.set(a.numFmtId, a.formatCode);
          }
          if (n === "s:xf" && p.at(-2) === "s:cellXfs") {
            if (styles.length >= IMPORT_LIMITS.cells) throw fileLimit();
            if (!/^\d+$/.test(a.numFmtId ?? "0")) throw invalidFile();
            styleIds.push(a.numFmtId ?? "0");
            styles.push(
              formats.get(a.numFmtId) ??
                (
                  {
                    "0": "General",
                    "1": "0",
                    "2": "0.00",
                    "3": "#,##0",
                    "4": "#,##0.00",
                    "9": "0%",
                    "10": "0.00%",
                    "11": "0.00E+00",
                    "12": "# ?/?",
                    "13": "# ??/??",
                    "14": "mm-dd-yy",
                    "15": "d-mmm-yy",
                    "16": "d-mmm",
                    "17": "mmm-yy",
                    "18": "h:mm AM/PM",
                    "19": "h:mm:ss AM/PM",
                    "20": "h:mm",
                    "21": "h:mm:ss",
                    "22": "m/d/yy h:mm",
                  } as Record<string, string>
                )[a.numFmtId],
            );
          }
        },
      });
    let date1904 = false,
      seenProperties = false;
    const sheets: { name: string; id: string }[] = [],
      names = new Set<string>(),
      sheetIds = new Set<string>();
    walkXml(required(workbookPart), "s:workbook", {
      open(n, a, p) {
        if (n === "s:workbookPr" && p.length === 2) {
          if (seenProperties) throw invalidFile();
          seenProperties = true;
          if (a.date1904 !== undefined && !["0", "1", "false", "true"].includes(a.date1904))
            throw invalidFile();
          date1904 = a.date1904 === "1" || a.date1904 === "true";
        }
        if (n === "s:sheet" && p.at(-2) === "s:sheets") {
          if (!a.name || !a["r:id"] || names.has(a.name.toLowerCase()) || sheetIds.has(a["r:id"]))
            throw invalidFile();
          names.add(a.name.toLowerCase());
          sheetIds.add(a["r:id"]);
          sheets.push({ name: a.name, id: a["r:id"] });
        }
      },
    });
    if (
      options.templateSheet &&
      (sheets.length !== 1 ||
        (options.templateSheet !== true && sheets[0].name !== options.templateSheet))
    )
      throw invalidFile();
    const cells: Workbook["cells"] = [],
      worksheets: typeof sheets = [];
    let gridCells = 0,
      sourceRows = 0;
    for (const sheet of sheets) {
      checkCancelled(options.signal);
      const rs = relations.filter((r) => r.id === sheet.id);
      if (rs.length !== 1 || rs[0].external) throw invalidFile();
      if (rs[0].type !== `${OFFICE_NS}/worksheet`) continue;
      worksheets.push(sheet);
      const part = targetPart(workbookPart, rs[0].target),
        raw = rawParts.get(part);
      if (!raw) throw invalidFile();
      if (options.jobCell) {
        if (!deferred?.has(part) || sheet.name.length > 31) throw invalidFile();
        const consume = options.jobCell;
        const handler = worksheetHandler(
          sheet.name,
          strings,
          true,
          "",
          (cell) => {
            if (cell.styleIndex !== undefined && cell.styleIndex >= styles.length)
              throw invalidFile();
            if (["s", "inlineStr", "str"].includes(cell.type))
              cell.displayValue = displayEquivalent(cell.value);
            consume(cell, date1904);
          },
          true,
        );
        await streamWorksheet(bytes, part, handler.hooks, options.signal);
        continue;
      }
      const parsed = readWorksheet(required(part), sheet.name, strings, !!options.templateSheet),
        partHash = digest(raw);
      sourceRows += parsed.rowCount;
      if (sourceRows > IMPORT_LIMITS.rows) throw fileLimit();
      for (const cell of parsed.cells) {
        cell.rawPartHash = partHash;
        const style = cell.styleIndex ?? 0;
        if (cell.styleIndex !== undefined || styles.length) {
          if (style >= styles.length) throw invalidFile();
          cell.numberFormat = styles[style];
          cell.numberFormatId = styleIds[style];
        }
        cells.push(cell);
        if (cells.length > IMPORT_LIMITS.cells) throw fileLimit();
      }
      gridCells += parsed.maxRow * parsed.maxColumn;
      if (gridCells > IMPORT_LIMITS.cells) throw fileLimit();
      await yieldTurn();
    }
    checkCancelled(options.signal);
    if (options.templateSheet) {
      if (
        worksheets.length !== 1 ||
        externalRelationships.length ||
        [...rawParts.keys()].some((part) => /\.bin$|macrosheets|vbaProject/i.test(part)) ||
        !required("[Content_Types].xml").includes(
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
        )
      )
        throw invalidFile();
      // Only raw XML cells are needed for the bounded HTTP template, not a second display grid.
      for (const cell of cells)
        if (["s", "inlineStr", "str"].includes(cell.type))
          cell.displayValue = displayEquivalent(cell.value);
    } else if (worksheets.length) {
      const projection: Record<string, Uint8Array> = Object.create(null);
      let changed = false;
      for (const [part, raw] of rawParts) {
        projection[part] = raw;
        if (parsedParts.has(part)) {
          const original = text(raw),
            normalized = normalizeXmlReferences(original);
          if (original !== normalized) {
            projection[part] = Buffer.from(normalized, "utf8");
            changed = true;
          }
        }
      }
      const publicInput = changed ? Buffer.from(zipSync(projection, { level: 6 })) : bytes;
      const displayOptions = {
        sheets: worksheets.map((s) => s.name),
        trim: false,
        parseNumber: (value: string) => value,
      };
      const display = await readXlsxFile(publicInput, displayOptions);
      if (
        display.length !== worksheets.length ||
        display.some((s, i) => s.sheet !== worksheets[i].name)
      )
        throw invalidFile();
      for (const cell of cells) {
        const index = worksheets.findIndex((s) => s.name === cell.sheet),
          { row, column } = cellCoordinates(cell.address),
          value = display[index].data[row - 1]?.[column - 1];
        cell.displayValue =
          value instanceof Date
            ? undefined
            : value === null || value === undefined
              ? null
              : String(value);
        if (
          ["s", "str", "inlineStr"].includes(cell.type) &&
          cell.value !== null &&
          (cell.displayValue ?? "") !== displayEquivalent(cell.value)
        )
          throw invalidFile();
      }
    }
    checkCancelled(options.signal);
    return { sha256: digest(bytes), cells, rawParts, date1904, externalRelationships };
  } catch (error) {
    if (error && typeof error === "object" && "status" in error) throw error;
    throw invalidFile();
  }
}

import { Readable } from "node:stream";
import { createInflateRaw } from "node:zlib";
import { SaxesParser } from "saxes";

// inspectArchive already verified CRC, offsets and inflated sizes. Reopen just
// the worksheet now that the relationships, styles and shared strings are known.
async function streamWorksheet(
  bytes: Uint8Array,
  part: string,
  hooks: Parameters<typeof walkXml>[2],
  signal?: AbortSignal,
) {
  const entry = directory(bytes, 64 * 1024 * 1024).find((e) => e.name === part)!;
  const chunk = bytes.subarray(entry.end - entry.size, entry.end);
  const input = Readable.from(
    (function* () {
      for (let i = 0; i < chunk.length; i += 32768) yield chunk.subarray(i, i + 32768);
    })(),
  );
  const parser = new SaxesParser({ xmlns: true });
  const path: string[] = [];
  parser.on("doctype", () => {
    throw invalidFile();
  });
  parser.on("opentag", (tag) => {
    if (path.length >= 64 || Object.keys(tag.attributes).length > 512) throw fileLimit();
    const name = tag.uri === SHEET_NS ? "s:" + tag.local : "?:" + tag.local;
    if (!path.length && name !== "s:worksheet") throw invalidFile();
    path.push(name);
    const attrs: Record<string, string> = Object.create(null);
    for (const a of Object.values(tag.attributes)) attrs[a.name] = boundedText(a.value);
    hooks.open?.(name, attrs, path);
  });
  parser.on("text", (v) => hooks.text?.(v, path));
  parser.on("cdata", (v) => hooks.text?.(v, path));
  parser.on("closetag", () => {
    hooks.close?.(path.at(-1)!, path);
    path.pop();
  });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for await (const data of entry.method ? input.pipe(createInflateRaw()) : input) {
    checkCancelled(signal);
    parser.write(decoder.decode(data, { stream: true }));
    await yieldTurn();
  }
  parser.write(decoder.decode()).close();
}
