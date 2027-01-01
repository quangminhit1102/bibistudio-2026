import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { validate } from "../../http/validation";
import { ApiError } from "../../http/errors";
import type { BusinessId, InternalId } from "../contracts";
import { fileLimit, invalidFile } from "../import/contracts";
import { cellCoordinates } from "../import/xml-cells";
import { inStockHistory } from "../inventory/history";
import { inventoryScope } from "../inventory/scope";
import { stockTarget, receiptQuantity, receiptId } from "../inventory/write";
import {
  requireErpTransaction,
  requireErpPermission,
  type AuthorizedErpTransaction,
} from "../transaction";
import {
  applyReceiptInTransaction,
  transitionPayloadHash,
  type NextDocument,
  type OperationRequest,
} from "../transitions";
import { streamJobCells, type Grid } from "./reader";
import { sheetAliases } from "../sheet-import/write";
import type { Row } from "../sheet-import/sheet";
import type { Issue } from "./issues";

const headers = ["Mã SKU", "Số lượng"];
const stale = () =>
  new ApiError(409, "STALE_SHEET", "Phiếu hoặc sản phẩm đã thay đổi. Hãy kiểm tra lại.");
export function validateStockTarget(raw: unknown) {
  return validate(stockTarget, raw);
}
export function stockPermissions(raw: unknown, rows = 0) {
  const target = validateStockTarget(raw);
  if (target.action === "create") return ["stock.view", "stock.receive", "stock.confirm"];
  const permissions = ["stock.view", "stock.update_receipt"];
  if (rows + target.lines.length > 1000) permissions.push("stock.receive");
  return permissions;
}

export async function readStock(bytes: Buffer): Promise<Grid> {
  const records = new Map<number, string[]>();
  const errors: Issue[] = [];
  let sheet = "";
  const hash = await streamJobCells(bytes, true, (cell) => {
    sheet = cell.sheet;
    const { row, column } = cellCoordinates(cell.address, 1048576);
    const value = (cell.displayValue ?? cell.value ?? "").trim();
    if (cell.formula !== null) throw invalidFile();
    if (!value) return;
    if (column > 2) throw invalidFile();
    const values = records.get(row) ?? ["", ""];
    records.set(row, values);
    if (records.size > 50001) throw fileLimit();
    values[column - 1] = value;
    if (!["s", "inlineStr", "str"].includes(cell.type) && !(column === 2 && cell.type === "n")) {
      errors.push({
        sheet,
        row,
        column: headers[column - 1],
        value,
        message: "Định dạng ô là văn bản để giữ nguyên giá trị.",
      });
    }
  });
  if (headers.some((h, i) => records.get(1)?.[i] !== h)) throw invalidFile();
  records.delete(1);
  if (!records.size) throw new ApiError(400, "EMPTY_SHEET", "Mẫu chưa có dòng dữ liệu.");
  const rows = [...records].map(([row, values]) => ({ row, values })).sort((a, b) => a.row - b.row);
  return { hash, sheet, headers, rows, errors };
}

export async function checkStock(
  c: PoolConnection,
  grid: Grid,
  raw: unknown,
  recordPair?: (key: string, row: Row) => void,
) {
  const target = validateStockTarget(raw);
  if (target.action === "edit") {
    const [[draft]] = await c.execute<RowDataPacket[]>(
      `SELECT h.revision FROM stock_receipts h JOIN receipt_versions v ON v.id=h.current_version_id
 WHERE h.public_id=? AND h.source=0 AND v.status=0 AND ${inStockHistory("h.public_id")}`,
      [target.id],
    );
    if (Number(draft?.revision) !== target.revision) throw stale();
  }
  const items = new Map<string, InternalId>();
  const codes = new Map<string, InternalId>();
  async function resolve(field: "public_id" | "code", keys: string[]) {
    for (let i = 0; i < keys.length; i += 500) {
      const [rows] = await c.query<RowDataPacket[]>(
        `SELECT s.id,s.public_id,s.code FROM sales_items s
 WHERE ${inventoryScope} AND s.active=1 AND s.archived_at IS NULL AND s.${field} IN (?)`,
        [keys.slice(i, i + 500)],
      );
      for (const row of rows) {
        items.set(row.public_id, String(row.id) as InternalId);
        if (row.code) codes.set(row.code, String(row.id) as InternalId);
      }
    }
  }
  await resolve(
    "public_id",
    target.lines.map((l) => l.itemId),
  );
  // Imported products also have the SKU from their original workbook.
  const keys = [
    ...new Set(grid.rows.map((r) => r.values[0]).filter((code) => code && code.length <= 100)),
  ];
  await resolve("code", keys);
  const ambiguous = new Set<string>();
  for (let i = 0; i < keys.length; i += 500) {
    const aliases = await sheetAliases(c, false, keys.slice(i, i + 500));
    await resolve(
      "public_id",
      aliases.map((a) => a.id),
    );
    for (const a of aliases) {
      const id = items.get(a.id);
      if (!id) continue;
      if (codes.has(a.aliasCode) && codes.get(a.aliasCode) !== id) ambiguous.add(a.aliasCode);
      else codes.set(a.aliasCode, id);
    }
  }
  const lines: { salesItemId: InternalId; qty: string; stockPolicy: "mapped" }[] = [];
  const errors = [...grid.errors];
  const manual = new Set<InternalId>();
  for (const { itemId, qty } of target.lines) {
    const salesItemId = items.get(itemId);
    if (!salesItemId) throw stale();
    if (manual.has(salesItemId))
      throw new ApiError(400, "INVALID_INPUT", "Trùng mã SKU trong các dòng nhập tay.");
    manual.add(salesItemId);
    lines.push({ salesItemId, qty, stockPolicy: "mapped" });
  }
  const seen = new Map<string, number>();
  const flagged = new Set<string>();
  for (const entry of grid.rows) {
    const {
      row,
      values: [code, value],
    } = entry;
    const issue = { sheet: grid.sheet, row, column: headers[0], value: code };
    const salesItemId = codes.get(code);
    if (!code || code.length > 100)
      errors.push({ ...issue, message: "Mã phải là văn bản, tối đa 100 ký tự." });
    else if (ambiguous.has(code))
      errors.push({ ...issue, message: "Mã SKU khớp nhiều sản phẩm. Hãy dùng mã ERP." });
    else if (!salesItemId)
      errors.push({ ...issue, message: "SKU không hoạt động hoặc không tồn tại." });
    else if (manual.has(salesItemId))
      errors.push({ ...issue, message: "Trùng mã SKU với dòng nhập tay." });
    const identity = salesItemId ? "item:" + salesItemId : "code:" + code;
    if (code && code.length <= 100) recordPair?.(identity, entry);
    const first = seen.get(identity);
    if (first) {
      const duplicate = { ...issue, message: "Trùng mã SKU." };
      if (!flagged.has(identity)) errors.push({ ...duplicate, row: first, relatedRow: row });
      flagged.add(identity);
      errors.push({ ...duplicate, relatedRow: first });
    } else if (code) seen.set(identity, row);
    const qty = value.replace(",", ".");
    if (!receiptQuantity.safeParse(qty).success)
      errors.push({
        ...issue,
        column: headers[1],
        value,
        message: "Số lượng phải dương, tối đa một tỷ và 4 chữ số thập phân.",
      });
    if (salesItemId) lines.push({ salesItemId, qty, stockPolicy: "mapped" });
  }
  const documents = Math.ceil(lines.length / 1000);
  return { errors, changed: errors.length ? 0 : lines.length, documents, lines };
}

export async function applyStockJob(
  c: AuthorizedErpTransaction,
  grid: Grid,
  checked: Awaited<ReturnType<typeof checkStock>>,
  raw: unknown,
  jobId: string,
) {
  const target = validateStockTarget(raw);
  if (
    checked.errors.length ||
    !grid.rows.length ||
    checked.lines.length !== grid.rows.length + target.lines.length
  )
    throw stale();
  for (const permission of stockPermissions(target, grid.rows.length))
    await requireErpPermission(c, permission);
  const { actorId } = await requireErpTransaction(c);
  const ids: string[] = [];
  for (let i = 0; i < checked.lines.length; i += 1000) {
    const edit = i === 0 && target.action === "edit";
    const key = "excel:" + jobId + ":receipt:" + ids.length;
    const documentId = edit ? (target.id as BusinessId) : receiptId(actorId, key);
    const request: OperationRequest = {
      kind: "receipt",
      action: edit ? "receipt_edit" : "receipt_create",
      key,
      documentId,
      expectedRevision: edit ? target.revision : 0,
      reason: target.reason,
      payloadHash: "",
    };
    const next: NextDocument = {
      customerId: null,
      visible: true,
      status: target.action === "edit" ? "draft" : "confirmed",
      occurredAt: target.day + "T00:00:00+07:00",
      notes: target.notes,
      lines: checked.lines.slice(i, i + 1000),
    };
    request.payloadHash = transitionPayloadHash(request, next);
    await applyReceiptInTransaction(c, request, next);
    ids.push(documentId);
  }
  return ids;
}
