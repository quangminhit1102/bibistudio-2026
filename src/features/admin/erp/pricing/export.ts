import { makeCsv, downloadBlob } from "../../shared/lib/text";
import { type Draft, type Result, customerLabel } from "./model";
export async function exportPrices(
  load: (params: URLSearchParams) => Promise<Result>,
  drafts: Draft[],
) {
  const prices = new Map(drafts.map((d) => [d.item.id + ":" + (d.customer?.id ?? ""), d.price]));
  const header = ["Mã SKU", "Mã vạch", "Tên sản phẩm", "ĐVT", "Mặc định (VND)"];
  const rows: string[][] = [];
  let revision: string | undefined;
  for (let row = 0; ; row += 50) {
    let more = false;
    for (let column = 0; ; column += 10) {
      const data = await load(
        new URLSearchParams({ export: "1", row: String(row), column: String(column), size: "50" }),
      );
      if (revision !== undefined && revision !== data.revision) throw Error("STALE");
      revision = data.revision;
      if (!row) header.push(...data.customers.map(customerLabel));
      const cells = new Map(data.cells?.map((c) => [c.itemId + ":" + c.customerId, c.price]));
      data.items.forEach((item, i) => {
        const base = prices.get(item.id + ":") ?? item.defaultPrice;
        const line = (rows[row + i] ??= [
          item.code ?? "-",
          item.barcode ?? "-",
          item.name,
          item.unit ?? "-",
          base,
        ]);
        for (const c of data.customers) {
          const key = item.id + ":" + c.id;
          const price = prices.get(key) ?? cells.get(key);
          line.push(!price || price === "0" ? base : price);
        }
      });
      more = data.moreItems;
      if (!data.moreCustomers) break;
    }
    if (!more) break;
  }
  downloadBlob(
    new Blob([makeCsv([header, ...rows])], { type: "text/csv;charset=utf-8" }),
    drafts.length ? "bang-gia-nhap.csv" : "bang-gia.csv",
  );
}
