import { inventoryScope } from "../inventory/scope";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { ApiError } from "../../http/errors";
import { parseDecimal, SUBTOTAL, QUANTITY_PRICE } from "../decimal";
import { type Workbook, type ImportIssue, IMPORT_LIMITS } from "../import/contracts";
import {
  indexWorkbook,
  legacyBarcode,
  preflightWorkbook,
  sourceText,
  SOURCE_SHEETS,
} from "../import/preflight";
import { occurredAt } from "../import/mapping";
import { hasPermission } from "../../authorization/permissions";
import { readScope } from "../read/context";
import { currentReport, money, quantity, summarize, units, type ReportOrder } from "./current";

const ls = SOURCE_SHEETS.orders,
  tk = "Tồn Kho";
type Balance = { row: number; code: string | null; name: string; ending: string };
export function preview(workbook: Workbook, year: string) {
  const { issues } = preflightWorkbook(workbook),
    grid = indexWorkbook(workbook);
  const orders: ReportOrder[] = [],
    stock: Balance[] = [];
  const issue = (sheet: string, cell: string, message: string, tokenOrdinal?: number) => {
    if (issues.length < 500)
      issues.push({
        sheet,
        cell,
        code: "INVALID_SOURCE",
        name: "",
        barcode: null,
        message,
        tokenOrdinal,
      });
  };
  for (const row of grid.rows(ls, 2, 5)) {
    const cell = (column: number) => grid.at(ls, row, column);
    const a = cell(1),
      name = sourceText(cell(2))?.trim(),
      visible = cell(5)?.value;
    let day = "",
      c = 0n;
    try {
      const instant = occurredAt(a?.value ?? null, a?.type, workbook.date1904);
      day = new Date(Date.parse(instant) + 7 * 3600000).toISOString().slice(0, 10);
    } catch {
      issue(ls, "A" + row, "Kiểm tra ngày Excel hoặc thời điểm ISO.");
    }
    if (!name) issue(ls, "B" + row, "Thiếu tên khách hàng.");
    try {
      c = parseDecimal(sourceText(cell(3), true) ?? "", SUBTOTAL);
    } catch {
      issue(ls, "C" + row, "Cần tổng tiền thập phân, không dùng dấu phân nhóm.");
    }
    if (!["0", "1", "True", "False"].includes(visible ?? ""))
      issue(ls, "E" + row, "Chọn True/False hoặc 1/0.");
    const serialized = sourceText(cell(4)) ?? "",
      tokens = serialized.slice(0, -1).split("|");
    if (!serialized.endsWith("|") || tokens.length > IMPORT_LIMITS.documentTokens) {
      issue(ls, "D" + row, "Cần 1–1.000 dòng mã,lượng,giá| và dấu | cuối.");
      continue;
    }
    const lines: ReportOrder["lines"] = [];
    for (const [i, token] of tokens.entries()) {
      const parts = token.split(","),
        [key, q, p] = parts;
      try {
        if (parts.length !== 3 || !key.trim() || key.length > 191) throw new Error();
        const qty = parseDecimal(q, QUANTITY_PRICE),
          price = parseDecimal(p, QUANTITY_PRICE);
        if (qty <= 0n || price < 0n) throw new Error();
        lines.push({
          key,
          qty: quantity(qty),
          amount: money(qty * price),
          name: key,
          sku: null,
          policy: "unknown",
        });
      } catch {
        issue(
          ls,
          "D" + row,
          "Cần mã,lượng,giá (lượng dương, giá không âm, tối đa 4 số lẻ).",
          i + 1,
        );
      }
    }
    if (day.startsWith(year + "-") && name && (visible === "1" || visible === "True"))
      orders.push({
        code: "LS!" + row,
        origin: "Excel",
        version: "",
        customer: name,
        c: money(c),
        lines,
        day,
      });
  }
  for (const row of grid.rows(tk, 4, 7)) {
    const name = sourceText(grid.at(tk, row, 3))?.trim(),
      barcode = grid.at(tk, row, 2),
      code = legacyBarcode(barcode);
    if (!name) {
      issue(tk, "C" + row, "Thiếu tên sản phẩm.");
      continue;
    }
    if (!code && barcode?.value && !/^#?n\/a$/i.test(barcode.value))
      issue(tk, "B" + row, "Kiểm tra mã vạch.");
    try {
      const ending = quantity(
        parseDecimal(sourceText(grid.at(tk, row, 7), true) ?? "", { scale: 4, precision: 38 }),
      );
      stock.push({ row, code, name, ending });
    } catch {
      issue(tk, "G" + row, "Thiếu tồn cuối hoặc chưa lưu giá trị tính trong Excel.");
    }
  }
  return {
    year,
    hash: workbook.sha256,
    issues: issues.slice(0, 500) as ImportIssue[],
    orders,
    stockAvailable: grid.has(tk),
    stock,
  };
}

type Totals = ReturnType<typeof summarize>;
function compare(excel: Totals, erp: Totals) {
  const differences: {
    key: string;
    field: string;
    excel: string | null;
    erp: string | null;
    difference: string | null;
  }[] = [];
  for (const domain of ["customers", "products"] as const) {
    const a = new Map(excel[domain].map((r) => [r.key, r])),
      b = new Map(erp[domain].map((r) => [r.key, r]));
    for (const key of new Set([...a.keys(), ...b.keys()])) {
      const x = a.get(key),
        y = b.get(key);
      const check = (field: string, left?: string, right?: string) => {
        if (left !== right)
          differences.push({
            key,
            field,
            excel: left ?? null,
            erp: right ?? null,
            difference: left && right ? money(units(left) - units(right)) : null,
          });
      };
      if (domain === "customers") {
        if (!x || !y) check("Khách · C", x?.amount, y?.amount);
        else x.months.forEach((v, i) => check("C · T" + (i + 1), v, y.months[i]));
      } else {
        check("Sản phẩm · D", x?.amount, y?.amount);
        check("Số lượng", x?.qty, y?.qty);
      }
    }
  }
  return differences;
}
export async function comparison(c: PoolConnection, data: ReturnType<typeof preview>) {
  readScope(c, "imports.reconcile");
  readScope(c, "imports.preview");
  const scope = readScope(c, "reports.view");
  const { orders, stock, year, hash, issues } = data;
  if (issues.length) return { issues, year, hash };
  const excel = summarize(orders);
  const current = await currentReport(
    c,
    { from: year + "-01-01", to: year + "-12-31" },
    excel.products.map((p) => p.key),
  );
  const erp = summarize(current.orders);
  const canStock = hasPermission(scope.principal, "stock.view");
  return {
    issues,
    year,
    hash,
    excel,
    revision: current.revision,
    erp: { c: erp.c, d: erp.d, qty: erp.qty, difference: erp.difference },
    differences: compare(excel, erp),
    canStock,
    stockAvailable: data.stockAvailable,
    stock: canStock && data.stockAvailable ? await compareStock(c, stock, scope.generation) : [],
  };
}

type StockIdentity = Pick<Balance, "name" | "code">;
type StockComparison = StockIdentity & {
  row: number | null;
  ending: string | null;
  erp: string | null;
  difference: string | null;
  status:
    | "missing_erp"
    | "missing_excel"
    | "ambiguous_excel"
    | "ambiguous_erp"
    | "ambiguous_both"
    | "matched"
    | "different";
};

async function compareStock(c: PoolConnection, stock: Balance[], generation: string) {
  const [rows] = await c.execute<RowDataPacket[]>(
    `
 SELECT s.name,s.barcode,b.on_hand,
   b.on_hand IS NULL AND EXISTS (
     SELECT 1 FROM stock_movements m WHERE m.sales_item_id=s.id AND m.product_id IS NULL
   ) missing_balance
 FROM sales_items s
 LEFT JOIN erp_stock_balances b ON b.sales_item_id=s.id AND b.generation_id=?
 WHERE ${inventoryScope}
 ORDER BY s.name_search,s.id`,
    [generation],
  );
  const groups = new Map<
    string,
    { excel: Balance[]; erp: (StockIdentity & { amount: string })[] }
  >();
  function group(name: string, code: string | null) {
    const key = JSON.stringify([name.trim(), code]);
    if (!groups.has(key)) groups.set(key, { excel: [], erp: [] });
    return groups.get(key)!;
  }
  for (const item of stock) group(item.name, item.code).excel.push(item);
  for (const r of rows) {
    if (Number(r.missing_balance))
      throw new ApiError(
        409,
        "STOCK_REBUILD_REQUIRED",
        "Thiếu số dư kho cho " +
          r.name +
          " dù đã phát sinh biến động. Cần đối soát kho trước khi so sánh.",
      );
    group(r.name, r.barcode).erp.push({
      name: r.name,
      code: r.barcode,
      amount: quantity(units(r.on_hand ?? "0", 4)),
    });
  }
  const result: StockComparison[] = [];
  for (const { excel, erp } of groups.values()) {
    if (excel.length === 1 && erp.length === 1) {
      const item = excel[0],
        amount = erp[0].amount;
      const delta = units(item.ending, 4) - units(amount, 4);
      result.push({
        ...item,
        erp: amount,
        difference: quantity(delta),
        status: delta === 0n ? "matched" : "different",
      });
      continue;
    }
    // Keep ambiguous rows on their own side. Pairing by position would invent a match.
    const status =
      excel.length > 1
        ? erp.length > 1
          ? "ambiguous_both"
          : "ambiguous_excel"
        : erp.length > 1
          ? "ambiguous_erp"
          : excel.length
            ? "missing_erp"
            : "missing_excel";
    for (const item of excel) result.push({ ...item, status, erp: null, difference: null });
    for (const { name, code, amount } of erp)
      result.push({ name, code, status, row: null, ending: null, erp: amount, difference: null });
  }
  return result;
}
