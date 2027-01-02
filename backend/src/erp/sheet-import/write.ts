import { orderSaleDrafts } from "../sale-number";
import { reserveMasterCodes } from "../business-code";
import { ApiError } from "../../http/errors";
import { groupId } from "./identity";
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

export type Settings = Proof & { company: string };
export type Draft = { id: BusinessId; group: string; cmd: Command };

// Excel identifiers remain usable in subsequent files. A hard delete moves
// snapshots to a history parent with a different GUID, releasing the alias.
export async function sheetAliases(c: PoolConnection, customer: boolean, codes: string[]) {
  const field = customer ? "customer_id" : "sales_item_id";
  const id = customer ? "m.id" : "m.public_id";
  const alias = "JSON_UNQUOTE(JSON_EXTRACT(v.after_snapshot,'$.sheetCode'))";
  const [rows] = await c.execute<RowDataPacket[]>(
    `SELECT ${alias} aliasCode,m.code,${id} id,m.revision,m.deleted_at,1 native
 FROM erp_master_versions v JOIN ${customer ? "customers" : "sales_items"} m ON m.id=v.${field} AND ${id}=v.entity_identity
 WHERE v.entity_type=? AND v.revision=1 AND ${alias} IN (${marks(codes)})`,
    [customer ? 0 : 1, ...codes],
  );
  return rows;
}
async function checkMasters(c: PoolConnection, { rows, kind }: Sheet) {
  const errors = [];
  const cleanup = new Map<
    string,
    { kind: string; id: string; revision: number; deletedOnly: true }
  >();
  const identity =
    kind === "customers"
      ? "id,code_provenance='erp_native' native"
      : "public_id id,legacy_identity IS NULL native";
  function collect(row: RowDataPacket) {
    if (row.deleted_at && Number(row.native))
      cleanup.set(row.id, { kind, id: row.id, revision: Number(row.revision), deletedOnly: true });
  }
  const codes = rows.map((r) => r.values[0]);
  const [existing] = await c.execute<RowDataPacket[]>(
    `SELECT code,revision,deleted_at,${identity} FROM ${kind === "customers" ? "customers" : "sales_items"} WHERE code IN (${marks(codes)})`,
    codes,
  );
  const aliases = await sheetAliases(c, kind === "customers", codes);
  aliases.forEach(collect);
  existing.forEach(collect);
  const used = new Map(existing.map((r) => [r.code, !!r.deleted_at]));
  for (const row of aliases) used.set(row.aliasCode, !!row.deleted_at);
  const barcodes = kind === "items" ? rows.map((r) => r.values[4]).filter(Boolean) : [];
  const usedBarcodes = new Map<string, boolean>();
  if (barcodes.length) {
    const [matches] = await c.execute<RowDataPacket[]>(
      `SELECT barcode,revision,deleted_at,${identity} FROM sales_items WHERE barcode IN (${marks(barcodes)})`,
      barcodes,
    );
    matches.forEach(collect);
    matches.forEach((r) => usedBarcodes.set(r.barcode, !!r.deleted_at));
  }
  for (const row of rows) {
    if (used.has(row.values[0]))
      errors.push(
        issue(
          kind,
          row,
          0,
          used.get(row.values[0])
            ? "Bản ghi đã xóa trước đây vẫn giữ mã này."
            : "Mã đã được sử dụng. Chỉ nhập mã mới.",
        ),
      );
    if (usedBarcodes.has(row.values[4]))
      errors.push(
        issue(
          kind,
          row,
          4,
          usedBarcodes.get(row.values[4])
            ? "Sản phẩm đã xóa trước đây vẫn giữ mã vạch này."
            : "Mã vạch đã được sử dụng.",
        ),
      );
  }
  return { errors, cleanup: [...cleanup.values()].slice(0, 25) };
}

async function checkSales(
  c: PoolConnection,
  rows: Row[],
  principal: PrincipalDto,
  settings: Settings,
  job: boolean,
) {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = row.values[0];
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(row);
  }
  const keys = [...groups.keys()];
  const [existing] = await c.execute<RowDataPacket[]>(
    `SELECT o.public_id,o.code,JSON_UNQUOTE(JSON_EXTRACT(v.field_provenance,'$.sheetGroup')) sheetGroup FROM sales_orders o JOIN sales_order_versions v ON v.order_id=o.id AND v.revision=1 WHERE o.public_id IN (${marks(keys)}) OR o.code IN (${marks(keys)}) OR JSON_UNQUOTE(JSON_EXTRACT(v.field_provenance,'$.sheetGroup')) IN (${marks(keys)})`,
    [...keys.map(groupId), ...keys, ...keys],
  );
  async function resolveCodes(customer: boolean, index: number) {
    const codes = [...new Set(rows.map((r) => r.values[index]))];
    const aliases = await sheetAliases(c, customer, codes);
    const map = new Map<string, string>();
    for (const a of aliases) map.set(a.aliasCode, a.code);
    return (value: string) => map.get(value) ?? value;
  }
  const customerCode = await resolveCodes(true, 2);
  const productCode = await resolveCodes(false, 4);
  const customerCodes = [...new Set(rows.map((r) => customerCode(r.values[2])))];
  const productCodes = [...new Set(rows.map((r) => productCode(r.values[4])))];
  const [customers] = await c.execute<RowDataPacket[]>(
    `SELECT id,code,address,revision,vat_enabled FROM customers WHERE ${erpCustomerScope("customers", false)} AND active=1 AND code IN (${marks(customerCodes)})`,
    customerCodes,
  );
  const [items] = await c.execute<RowDataPacket[]>(
    `SELECT * FROM sales_items WHERE active=1 AND archived_at IS NULL AND deleted_at IS NULL AND code IN (${marks(productCodes)})`,
    productCodes,
  );
  const catalog = new Map(items.map((i) => [i.code, i]));
  const drafts: Draft[] = [],
    errors = [];
  const byCode = new Map(customers.map((r) => [r.code, r]));
  const priorGroups = new Set(existing.flatMap((r) => [r.sheetGroup, r.code, r.public_id]));
  const cache = new Map<string, Awaited<ReturnType<typeof quotes>>[number]>();
  for (const [group, entries] of groups) {
    const first = entries[0];
    const [, day, code, vat, , , , notes] = first.values;
    const id = randomUUID() as BusinessId;
    const customer = byCode.get(customerCode(code));
    const prior = errors.length;
    if (priorGroups.has(group) || priorGroups.has(groupId(group)))
      errors.push(issue("sales", first, 0, "Mã nhóm đã dùng. Không nhập lại phiếu."));
    if (!customer) errors.push(issue("sales", first, 2, "Kiểm tra mã khách ERP đang hoạt động."));
    else if (
      Boolean(Number(customer.vat_enabled)) !== (vat === "Có") &&
      !hasPermission(principal, "sales.vat_toggle")
    )
      errors.push(issue("sales", first, 3, "Không có quyền đổi VAT của khách."));
    for (const entry of entries)
      if (!catalog.has(productCode(entry.values[4])))
        errors.push(issue("sales", entry, 4, "Kiểm tra mã SKU đang hoạt động."));
    if (!customer || prior !== errors.length) continue;
    const products = entries.map((r) => catalog.get(productCode(r.values[4]))!);
    // A check is scoped to one preview or one commit. Never reuse quotes across requests.
    const keyFor = (item: RowDataPacket) => customer.id + ":" + item.public_id;
    const missing = [
      ...new Map(products.filter((p) => !cache.has(keyFor(p))).map((p) => [keyFor(p), p])).values(),
    ];
    if (missing.length) {
      const fresh = await quotes(c, customer, missing);
      missing.forEach((p, i) => cache.set(keyFor(p), fresh[i]));
    }
    const prices = products.map((p) => cache.get(keyFor(p))!);
    const lines = entries.map((r, i) => {
      const qty = r.values[5],
        price = r.values[6],
        q = prices[i],
        itemId = products[i].public_id;
      if (job && q.source === "manual") {
        errors.push(issue("sales", r, 4, "Không bán sản phẩm này cho khách đã chọn."));
        return { qty, itemId, price };
      }
      if (q.source === "manual")
        throw new ApiError(409, "ITEM_NOT_FOR_SALE", "Không bán sản phẩm này cho khách đã chọn.");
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
  job = false,
) {
  if (sheet.errors.length) return { cleanup: [], errors: sheet.errors, drafts: [] };
  if (sheet.kind === "sales")
    return { cleanup: [], ...(await checkSales(c, sheet.rows, principal, settings, job)) };
  return { ...(await checkMasters(c, sheet)), drafts: [] };
}

export async function writeSheet(
  c: AuthorizedErpTransaction,
  sheet: Sheet,
  drafts: Draft[],
  settings: Settings,
) {
  if (sheet.kind === "sales") {
    for (const { cmd, group, id } of await orderSaleDrafts(c, drafts)) {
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
  const ids: string[] = [];
  const assigned = await reserveMasterCodes(
    c,
    sheet.kind === "customers" ? "KH" : "SP",
    sheet.rows.map((r) => r.values[0]),
  );
  for (const [i, { values }] of sheet.rows.entries()) {
    const [code, name, unit, defaultPrice, barcode, itemType] = values;
    const created =
      sheet.kind === "customers"
        ? await createImportedCustomer(c, code, customerIntent(values), randomUUID(), assigned[i])
        : await createItem(
            c,
            { code, name, unit, defaultPrice, barcode, itemType },
            randomUUID(),
            assigned[i],
          );
    ids.push(created.id);
  }
  return ids;
}
