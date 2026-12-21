import { randomUUID } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { PrincipalDto } from "../../http/contracts";
import { hasPermission } from "../../authorization/permissions";
import type { BusinessId } from "../contracts";
import { erpCustomerScope } from "../customers/scope";
import { createImportedCustomer } from "../customers/write";
import { parseDecimal, QUANTITY_PRICE } from "../decimal";
import { digest } from "../import/identity";
import { createItem } from "../items/write";
import { command, type Command } from "../sales/contracts";
import { prepare } from "../sales/prepare";
import { marks, quotes, sign, type Proof } from "../sales/quotes";
import { applySaleInTransaction } from "../transitions";
import type { AuthorizedErpTransaction } from "../transaction";
import { customerIntent, issue, type Row, type Sheet } from "./sheet";

type Settings = Proof & { company: string };
type Draft = { id: BusinessId; group: string; cmd: Command };

// The unique public ID reserves the group across files, sessions and operators.
export function stableId(namespace: string, value: string) {
  const hash = digest([namespace, value]);
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    "4" + hash.slice(13, 16),
    "8" + hash.slice(17, 20),
    hash.slice(20, 32),
  ].join("-") as BusinessId;
}
const groupId = (code: string) => stableId("sheet-sale/v1", code);

async function checkMasters(c: PoolConnection, { rows, kind }: Sheet) {
  const errors = [];
  const codes = rows.map((r) => r.values[0]);
  const [existing] = await c.execute<RowDataPacket[]>(
    `SELECT code FROM ${kind === "customers" ? "customers" : "sales_items"} WHERE code IN (${marks(codes)})`,
    codes,
  );
  const used = new Set(existing.map((r) => r.code));
  const barcodes = kind === "items" ? rows.map((r) => r.values[4]).filter(Boolean) : [];
  const usedBarcodes = new Set<string>();
  if (barcodes.length) {
    const [matches] = await c.execute<RowDataPacket[]>(
      `SELECT barcode FROM sales_items WHERE barcode IN (${marks(barcodes)})`,
      barcodes,
    );
    matches.forEach((r) => usedBarcodes.add(r.barcode));
  }
  for (const row of rows) {
    if (used.has(row.values[0]))
      errors.push(issue(kind, row, 0, "Mã đã được sử dụng. Chỉ nhập mã mới."));
    if (usedBarcodes.has(row.values[4]))
      errors.push(issue(kind, row, 4, "Mã vạch đã được sử dụng."));
  }
  return errors;
}

async function checkSales(
  c: PoolConnection,
  rows: Row[],
  principal: PrincipalDto,
  settings: Settings,
) {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = row.values[0];
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(row);
  }
  const keys = [...groups.keys()];
  const [existing] = await c.execute<RowDataPacket[]>(
    `SELECT public_id,code FROM sales_orders WHERE public_id IN (${marks(keys)}) OR code IN (${marks(keys)})`,
    [...keys.map(groupId), ...keys],
  );
  const [customers] = await c.execute<RowDataPacket[]>(
    `SELECT id,code,address,revision,vat_enabled FROM customers WHERE ${erpCustomerScope("customers", false)} AND active=1 AND code IN (${marks(rows)})`,
    rows.map((r) => r.values[2]),
  );
  const [items] = await c.execute<RowDataPacket[]>(
    `SELECT * FROM sales_items WHERE active=1 AND archived_at IS NULL AND deleted_at IS NULL AND code IN (${marks(rows)})`,
    rows.map((r) => r.values[4]),
  );
  const catalog = new Map(items.map((i) => [i.code, i]));
  const drafts: Draft[] = [],
    errors = [];
  for (const [group, entries] of groups) {
    const first = entries[0];
    const [, day, code, vat, , , , notes] = first.values;
    const id = groupId(group);
    const customer = customers.find((r) => r.code === code);
    const prior = errors.length;
    if (existing.some((r) => r.public_id === id || r.code === group))
      errors.push(issue("sales", first, 0, "Mã nhóm đã dùng. Không nhập lại phiếu."));
    if (!customer) errors.push(issue("sales", first, 2, "Kiểm tra mã khách ERP đang hoạt động."));
    else if (
      Boolean(Number(customer.vat_enabled)) !== (vat === "Có") &&
      !hasPermission(principal, "sales.vat_toggle")
    )
      errors.push(issue("sales", first, 3, "Không có quyền đổi VAT của khách."));
    for (const entry of entries)
      if (!catalog.has(entry.values[4]))
        errors.push(issue("sales", entry, 4, "Kiểm tra mã SKU đang hoạt động."));
    if (!customer || prior !== errors.length) continue;
    const products = entries.map((r) => catalog.get(r.values[4])!);
    const prices = await quotes(c, customer, products);
    const lines = entries.map((r, i) => {
      const qty = r.values[5],
        price = r.values[6],
        q = prices[i],
        itemId = products[i].public_id;
      if (
        q.price !== null &&
        parseDecimal(q.price, QUANTITY_PRICE) === parseDecimal(price, QUANTITY_PRICE)
      )
        return { qty, itemId, quote: sign(settings, q) };
      if (!hasPermission(principal, "sales.price_override"))
        errors.push(issue("sales", r, 6, "Giá nhập tay cần quyền ghi đè giá."));
      return { qty, itemId, price };
    });
    if (prior !== errors.length) continue;
    const cmd = command.parse({
      action: "create",
      key: randomUUID(),
      reason: "Nhập nháp Excel: " + group,
      form: {
        day,
        customerId: customer.id,
        customerRevision: customer.revision,
        address: customer.address ?? "",
        vat: vat === "Có",
        notes,
        lines,
      },
    });
    drafts.push({ id, group, cmd });
  }
  return { errors, drafts };
}

export async function checkSheet(
  c: PoolConnection,
  sheet: Sheet,
  principal: PrincipalDto,
  settings: Settings,
) {
  if (sheet.errors.length) return { errors: sheet.errors, drafts: [] };
  if (sheet.kind === "sales") return checkSales(c, sheet.rows, principal, settings);
  return { errors: await checkMasters(c, sheet), drafts: [] };
}

export async function writeSheet(
  c: AuthorizedErpTransaction,
  sheet: Sheet,
  drafts: Draft[],
  settings: Settings,
) {
  if (sheet.kind === "sales") {
    for (const { cmd, group, id } of drafts) {
      await applySaleInTransaction(
        c,
        {
          kind: "sale",
          action: "create",
          documentId: id,
          key: cmd.key,
          expectedRevision: 0,
          payloadHash: digest([sheet.hash, group]),
          reason: cmd.reason,
        },
        async () => {
          const posting = await prepare(c, cmd, settings, true);
          Object.assign(posting.version.field_provenance as object, {
            sheetGroup: group,
            sheetHash: sheet.hash,
          });
          return posting;
        },
      );
    }
    return;
  }
  for (const { values } of sheet.rows) {
    const [code, name, unit, defaultPrice, barcode] = values;
    if (sheet.kind === "customers")
      await createImportedCustomer(c, code, customerIntent(values), randomUUID());
    else
      await createItem(
        c,
        { code, name, unit, defaultPrice, barcode: barcode || null },
        randomUUID(),
      );
  }
}
