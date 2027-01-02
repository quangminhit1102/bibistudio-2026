import { reserveMasterCodes } from "../business-code";
import { applyPrices, views } from "../workspace";
import { randomUUID } from "node:crypto";
import type { RowDataPacket } from "mysql2/promise";
import { z } from "zod/v4";
import type { AuthPrincipal } from "../../auth/service";
import { ApiError } from "../../http/errors";
import { validate } from "../../http/validation";
import type { BusinessId, EngineContext } from "../contracts";
import { parseNativePrice } from "../decimal";
import { manualJoin, normalizeSearchName } from "../pricing";
import { filterDigest, staleRead } from "../read/context";
import {
  type AuthorizedErpTransaction,
  commitOperation,
  findOperation,
  requireErpPermission,
  requireErpTransaction,
  withErpWrite,
  writeErpAudit,
} from "../transaction";

const key = z.uuid().toLowerCase();
const text = (length: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(length)
    .refine((value) => !/[\p{Cc}]/u.test(value));
const fields = {
  name: text(255),
  barcode: text(128),
  itemType: text(80).optional(),
  unit: text(64),
};
const create = z.strictObject({
  ...fields,
  code: text(96).optional(),
  defaultPrice: z.string().regex(/^(0|[1-9]\d{0,9})(?:\.\d{1,4})?$/),
});
const existing = {
  key,
  id: z.guid().toLowerCase(),
  expectedRevision: z
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER - 1),
};
const command = z.discriminatedUnion("action", [
  create.extend({ action: z.literal("create"), key }),
  z.strictObject({
    action: z.literal("update"),
    ...existing,
    priceChange: z
      .strictObject({
        price: create.shape.defaultPrice,
        defaultRevision: existing.expectedRevision,
      })
      .optional(),
    ...fields,
    unit: text(64).nullable(),
  }),
  z.strictObject({ action: z.enum(["activate", "deactivate", "delete"]), ...existing }),
]);
type Input = z.infer<typeof command>;
type Result = { id: BusinessId; revision: number };
const reasons = {
  create: "Thêm sản phẩm",
  update: "Sửa sản phẩm",
  activate: "Kích hoạt sản phẩm",
  deactivate: "Ngừng sản phẩm",
  delete: "Xóa sản phẩm",
};

async function checkLinks(c: AuthorizedErpTransaction, id: string, deleting: boolean) {
  const [[links]] = await c.execute<RowDataPacket[]>(
    `SELECT
 EXISTS(SELECT 1 FROM erp_stock_balances b JOIN erp_aggregate_control a ON a.active_generation_id=b.generation_id WHERE a.id=1 AND b.sales_item_id=? AND b.on_hand<>0) stock,
 EXISTS(SELECT 1 FROM customer_prices WHERE sales_item_id=?) prices,
 EXISTS(SELECT 1 FROM price_cells pc ${manualJoin} WHERE pc.sales_item_id=? AND manual.id IS NOT NULL) manualPrice,
 EXISTS(SELECT 1 FROM sales_line_versions l JOIN sales_order_versions v ON v.id=l.order_version_id JOIN sales_orders o ON o.id=v.order_id WHERE l.sales_item_id=? ${deleting ? "" : "AND o.current_version_id=v.id AND v.status=0"}) sales,
 EXISTS(SELECT 1 FROM receipt_line_versions l JOIN receipt_versions v ON v.id=l.version_id JOIN stock_receipts r ON r.id=v.receipt_id WHERE l.sales_item_id=? ${deleting ? "" : "AND r.current_version_id=v.id AND v.status=0"}) receipts,
 EXISTS(SELECT 1 FROM adjustment_line_versions l JOIN adjustment_versions v ON v.id=l.version_id JOIN stock_adjustments a ON a.id=v.adjustment_id WHERE l.sales_item_id=? ${deleting ? "" : "AND a.current_version_id=v.id AND v.status=0"}) adjustments`,
    [id, id, id, id, id, id],
  );
  const blockers = [];
  if (Number(links.stock)) blockers.push("tồn kho");
  if (deleting && (Number(links.prices) || Number(links.manualPrice))) blockers.push("giá riêng");
  const draft = deleting ? "" : " nháp";
  if (Number(links.sales)) blockers.push("phiếu mua hàng" + draft);
  if (Number(links.receipts)) blockers.push("phiếu nhập" + draft);
  if (Number(links.adjustments)) blockers.push("điều chỉnh kho" + draft);
  if (blockers.length)
    throw new ApiError(409, "ITEM_LINKED", "Sản phẩm còn liên kết: " + blockers.join(", ") + ".");
}

async function snapshot(c: AuthorizedErpTransaction, id: BusinessId) {
  const [[item]] = await c.execute<RowDataPacket[]>(
    "SELECT * FROM sales_items WHERE public_id=? FOR UPDATE",
    [id],
  );
  if (!item) throw new ApiError(404, "ITEM_NOT_FOUND", "Không tìm thấy sản phẩm.");
  return item;
}

export function importedItem(fields: z.infer<typeof create>, key: string) {
  const input = validate(command, { ...fields, action: "create", key });
  if (input.action !== "create") throw staleRead();
  parseNativePrice(input.defaultPrice);
  return { input, reason: reasons.create, payloadHash: filterDigest(input) };
}

export function itemValues({
  name,
  barcode,
  unit,
}: {
  name: string;
  barcode: string;
  unit: string | null;
}) {
  return [name, Array.from(normalizeSearchName(name)).slice(0, 191).join(""), barcode, unit];
}

async function persist(
  c: AuthorizedErpTransaction,
  id: BusinessId,
  input: Input,
  before: RowDataPacket | null,
  assignedCode?: string,
) {
  if (input.action === "create" || input.action === "update") {
    const values = itemValues(input);
    try {
      if (input.action === "create") {
        parseNativePrice(input.defaultPrice);
        await c.execute(
          "INSERT INTO sales_items(code,name,name_search,barcode,unit,public_id,default_price,active) VALUES(?,?,?,?,?,?,?,1)",
          [
            assignedCode ?? (await reserveMasterCodes(c, "SP"))[0],
            ...values,
            id,
            input.defaultPrice,
          ],
        );
      } else {
        await c.execute(
          "UPDATE sales_items SET name=?,name_search=?,barcode=?,unit=?,revision=revision+1,updated_at=NOW(3) WHERE public_id=?",
          [...values, id],
        );
      }
    } catch (error) {
      if ((error as { code?: string }).code === "ER_DUP_ENTRY")
        throw new ApiError(
          409,
          "ITEM_DUPLICATE",
          String((error as { sqlMessage?: string }).sqlMessage).includes("uq_si_barcode")
            ? "Mã vạch đã được sử dụng. Kiểm tra cả sản phẩm đã ngừng và bản ghi cũ."
            : "Không thể cấp mã sản phẩm. Hãy thử lại.",
        );
      throw error;
    }
    return;
  }
  if (
    !before ||
    (input.action === "activate" && Number(before.active)) ||
    (input.action === "deactivate" && !Number(before.active))
  )
    throw staleRead();
  if (input.action !== "activate") await checkLinks(c, before.id, input.action === "delete");
  const change = {
    activate: "active=1,archived_at=NULL",
    deactivate: "active=0,archived_at=NOW(3)",
    delete: "active=0,deleted_at=NOW(3)",
  };
  await c.execute(
    `UPDATE sales_items SET ${change[input.action]},revision=revision+1,updated_at=NOW(3) WHERE public_id=?`,
    [id],
  );
}

async function writeItem(
  c: AuthorizedErpTransaction,
  input: Input,
  assignedCode?: string,
): Promise<Result> {
  const { actorId } = await requireErpTransaction(c);
  const { key, action } = input;
  const fromRevision = action === "create" ? 0 : input.expectedRevision;
  const [[prior]] = await c.execute<RowDataPacket[]>(
    "SELECT target_identity FROM erp_operations WHERE actor_identity=? AND client_key=? FOR UPDATE",
    [actorId, key],
  );
  const targetId = (
    action === "create" ? (prior?.target_identity ?? randomUUID()) : input.id
  ) as BusinessId;
  const op = {
    actorId,
    action: "sales_items." + action,
    key,
    targetId,
    payloadHash: filterDigest(input),
    fromRevision,
    toRevision: fromRevision + 1,
  };
  const previous = await findOperation(c, actorId, key, op.payloadHash, op);
  if (previous) return previous.result as Result;
  const before = action === "create" ? null : await snapshot(c, targetId);
  if (before && (before.deleted_at || String(before.revision) !== String(fromRevision)))
    throw staleRead();
  if (input.action === "update" && input.unit === null && before?.unit != null)
    throw new ApiError(400, "INVALID_INPUT", "Vui lòng nhập đơn vị.");
  if (
    before &&
    input.action !== "create" &&
    (input.action !== "update" ||
      input.name !== before.name ||
      input.unit !== before.unit ||
      input.barcode !== before.barcode)
  ) {
    const [published] = await c.execute<RowDataPacket[]>(
      "SELECT 1 FROM legacy_mappings m JOIN erp_publication_entities p ON p.mapping_id=m.id WHERE m.entity_type=1 AND m.sales_item_id=? LIMIT 1",
      [before.id],
    );
    if (published.length)
      throw new ApiError(
        409,
        "ITEM_WORKBOOK_LOCKED",
        "Sản phẩm đang đối soát với Excel. Chỉ có thể cập nhật giá ở Bảng giá.",
      );
  }
  await persist(c, targetId, input, before, assignedCode);
  const after = await snapshot(c, targetId);
  const reason = reasons[action];
  await c.execute(
    "INSERT INTO erp_master_versions(public_id,entity_type,entity_identity,sales_item_id,revision,before_snapshot,after_snapshot,actor_id,reason) VALUES(?,1,?,?,?,?,?,?,?)",
    [
      randomUUID(),
      targetId,
      after.id,
      after.revision,
      before ? JSON.stringify(before) : null,
      JSON.stringify({
        ...after,
        ...("itemType" in input && input.itemType ? { itemType: input.itemType } : {}),
        ...(input.action === "create" && input.code ? { sheetCode: input.code } : {}),
      }),
      actorId,
      reason,
    ],
  );
  const priceChange = input.action === "update" ? input.priceChange : undefined;
  if (priceChange) {
    parseNativePrice(priceChange.price);
    await applyPrices(c, {
      key: randomUUID(),
      itemId: targetId,
      customerId: null,
      generation: 0,
      ...priceChange,
      reason: "Sửa giá mặc định tại Sản phẩm",
    });
  }
  const result = { id: targetId, revision: op.toRevision + (priceChange ? 1 : 0) };
  const operationId = await commitOperation(c, { ...op, result });
  await c.query("UPDATE erp_aggregate_control SET data_revision=data_revision+1 WHERE id=1");
  await c.execute(
    "UPDATE erp_operations SET reason=?,data_revision=(SELECT data_revision FROM erp_aggregate_control WHERE id=1) WHERE public_id=?",
    [reason, operationId],
  );
  await writeErpAudit(c, { ...op, operationId });
  return result;
}

export async function createItem(
  c: AuthorizedErpTransaction,
  fields: z.infer<typeof create>,
  key: string,
  assignedCode: string,
) {
  await requireErpPermission(c, "sales_items.view");
  await requireErpPermission(c, "sales_items.create");
  return writeItem(c, validate(command, { ...fields, action: "create", key }), assignedCode);
}

export async function saveItem(ctx: EngineContext, actor: AuthPrincipal, raw: unknown) {
  // Only the validated workbook importer can preserve a supplied external SKU.
  if (raw && typeof raw === "object" && "code" in raw)
    throw new ApiError(400, "INVALID_INPUT", "Mã SKU do hệ thống cấp và không thể sửa.");
  const input = validate(command, raw);
  if ((input.action === "create" || input.action === "update") && !input.itemType?.trim())
    throw new ApiError(400, "INVALID_INPUT", "Vui lòng chọn loại sản phẩm.");
  return withErpWrite(ctx, actor, "sales_items." + input.action, (c) => writeItem(c, input), {
    permissions:
      input.action === "update" && input.priceChange
        ? [...views.prices, "pricing.update"]
        : ["sales_items.view"],
  });
}

export async function updateExcelItem(c: AuthorizedErpTransaction, raw: unknown) {
  await requireErpPermission(c, "sales_items.update");
  const input = validate(command, raw);
  if (input.action !== "update" || !input.itemType?.trim())
    throw new ApiError(400, "INVALID_INPUT", "Cần loại sản phẩm.");
  if (input.priceChange)
    for (const grant of [...views.prices, "pricing.update"]) await requireErpPermission(c, grant);
  return writeItem(c, input);
}
