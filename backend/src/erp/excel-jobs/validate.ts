import type { PoolConnection } from "mysql2/promise";
import type { PrincipalDto } from "../../http/contracts";
import { checkSheet, type Settings, type Draft } from "../sheet-import/write";
import type { Kind, Row } from "../sheet-import/sheet";
import { previewPrices } from "../sheet-import/prices";
import { saleGroups, type Grid } from "./reader";
import { duplicates } from "./issues";

type Change = {
  itemId: string;
  customerId: string | null;
  price: string;
  generation: number;
  defaultRevision: number;
};
function* batches(kind: Kind | "prices", grid: Grid) {
  if (kind !== "sales") {
    for (let i = 0; i < grid.rows.length; i += 500) yield grid.rows.slice(i, i + 500);
    return;
  }
  const bad = new Set(grid.errors.map((e) => e.row));
  let rows: Row[] = [];
  for (const group of saleGroups(grid.rows)) {
    if (group.some((r) => bad.has(r.row))) continue;
    if (rows.length && group.length + rows.length > 500) {
      yield rows;
      rows = [];
    }
    rows.push(...group);
  }
  if (rows.length) yield rows;
}
export async function checkJob(
  c: PoolConnection,
  kind: Kind | "prices",
  grid: Grid,
  principal: PrincipalDto,
  settings: Settings,
  recordPair?: (key: string, row: Row) => void,
) {
  const errors = [...grid.errors];
  const drafts: Draft[] = [],
    changes: Change[] = [];
  const onPair = recordPair ?? duplicates(kind, 0, errors);
  for (const rows of batches(kind, grid)) {
    const batch = { ...grid, rows, errors: [], count: rows.length };
    if (kind === "prices") {
      const preview = await previewPrices(c, batch, onPair);
      errors.push(...preview.errors);
      for (const { item, customer, price, cell } of preview.drafts ?? []) {
        const before = customer ? (cell?.price ?? "0") : item.defaultPrice;
        // At most 10 integer + 4 fractional digits, safely distinct as doubles.
        if (before === price || Number(before) === Number(price)) continue;
        changes.push({
          itemId: item.id,
          customerId: customer?.id ?? null,
          price,
          generation: Number(cell?.generation ?? 0),
          defaultRevision: Number(item.defaultRevision),
        });
      }
    } else {
      const result = await checkSheet(c, { ...batch, kind }, principal, settings, true);
      errors.push(...result.errors);
      drafts.push(...result.drafts);
    }
  }
  errors.sort((a, b) => a.row - b.row);
  const changed =
    kind === "prices" ? changes.length : kind === "sales" ? drafts.length : grid.rows.length;
  return {
    errors: errors.map((e) => ({ ...e, sheet: grid.sheet })),
    drafts,
    changes,
    changed,
    unchanged: kind === "prices" ? grid.rows.length - changed : 0,
    documents: kind === "sales" ? drafts.length : undefined,
  };
}
export type Checked = Awaited<ReturnType<typeof checkJob>>;
