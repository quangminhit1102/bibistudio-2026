import type { AuthorizedErpTransaction } from "../transaction";
import { applyPrices } from "../workspace";
import { stableId } from "../sheet-import/identity";
import type { Kind } from "../sheet-import/sheet";
import { writeMasters } from "./bulk-masters";
import type { Settings } from "../sheet-import/write";
import type { Grid } from "./reader";
import type { Checked } from "./validate";
import { writeDrafts } from "./bulk-drafts";
import { ApiError } from "../../http/errors";

export async function applyJob(
  c: AuthorizedErpTransaction,
  kind: Kind | "prices",
  grid: Grid,
  checked: Checked,
  settings: Settings,
  key: string,
  excluded?: ReadonlySet<string>,
): Promise<{ count: number; ids?: string[] }> {
  const { changed: count, changes, drafts, errors } = checked;
  if (errors.length || !count) throw new ApiError(409, "INVALID_SHEET", "Hãy kiểm tra lại tệp.");
  if (kind === "prices") {
    // All customer cells refer to the old default revision. Update defaults last,
    // including when a SKU spans multiple SQL batches.
    const ordered = [...changes].sort((a, b) => Number(!a.customerId) - Number(!b.customerId));
    for (let i = 0; i < ordered.length; i += 500) {
      await applyPrices(
        c,
        {
          key: stableId("excel-prices/" + key, String(i)),
          reason: "Nhập bảng giá Excel",
          changes: ordered.slice(i, i + 500),
        },
        true,
      );
    }
    return { count };
  }
  if (kind === "sales") await writeDrafts(c, drafts, grid.hash, settings, excluded);
  else await writeMasters(c, kind, grid.rows);
  return kind === "sales" ? { count, ids: drafts.map((d) => d.id) } : { count };
}
