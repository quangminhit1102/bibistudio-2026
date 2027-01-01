import { Readable } from "node:stream";
import { fileLimit, type Cell } from "../import/contracts";
import { readWorkbook } from "../import/workbook";
import { excelMime } from "../reports/excel";
import {
  gridBuilder,
  templates,
  validateGrid,
  issue,
  type Kind,
  type Row,
} from "../sheet-import/sheet";
import { duplicates } from "./issues";

export type Grid = ReturnType<ReturnType<typeof gridBuilder>["finish"]>;
export async function streamJobCells(
  bytes: Uint8Array,
  sheet: string | true,
  consume: (cell: Cell, date1904: boolean) => void,
) {
  if (bytes.length > 20000000) throw fileLimit();
  const signal = AbortSignal.timeout(30000);
  try {
    const book = await readWorkbook(Readable.from([bytes]), {
      extension: ".xlsx",
      contentType: excelMime,
      templateSheet: sheet,
      jobCell: consume,
      signal,
    });
    return book.sha256;
  } catch (e) {
    if (signal.aborted) throw fileLimit();
    throw e;
  }
}
export async function readJob(kind: Kind | "prices", bytes: Uint8Array): Promise<Grid> {
  const builder = gridBuilder(kind, true);
  let sheet = "";
  const hash = await streamJobCells(
    bytes,
    kind === "prices" ? true : templates[kind].sheet,
    (cell, date) => {
      sheet = cell.sheet;
      builder.consume(cell, date);
    },
  );
  const grid = builder.finish(hash, sheet);
  if (kind === "prices") return grid;
  validateGrid(kind, grid, true);
  if (kind === "sales") {
    for (const group of saleGroups(grid.rows))
      if (group.length > 1000)
        for (const row of group)
          grid.errors.push(issue(kind, row, 0, "Mỗi nhóm phiếu tối đa 1.000 dòng."));
  } else {
    const code = duplicates(kind, 0, grid.errors),
      barcode = duplicates(kind, 4, grid.errors);
    for (const row of grid.rows) {
      code(row.values[0], row);
      if (kind === "items") barcode(row.values[4], row);
    }
  }
  return grid;
}
export function saleGroups(rows: Row[]) {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = row.values[0];
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return groups.values();
}
