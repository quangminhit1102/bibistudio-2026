import { z } from "zod/v4";
import type { RowDataPacket } from "mysql2/promise";
import type { AuthPrincipal } from "../../auth/service";
import { ApiError } from "../../http/errors";
import { validate } from "../../http/validation";
import type { BusinessId, EngineContext, InternalId } from "../contracts";
import { parseDecimal, QUANTITY_PRICE } from "../decimal";
import { readScope, withErpRead, filterDigest } from "../read/context";
import {
  applyTransition,
  transitionPayloadHash,
  type NextDocument,
  type OperationRequest,
} from "../transitions";

export const id = z
  .string()
  .regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i)
  .toLowerCase();
export const retryKey = z.string().uuid().toLowerCase();
const balance = z.string().regex(/^-?(?:0|[1-9]\d{0,33})(?:\.\d{1,4})?$/);
const expectedNegatives = z
  .array(
    z.strictObject({
      itemId: id,
      before: balance,
      after: balance.refine((v) => parseDecimal(v, { precision: 38, scale: 4 }) < 0n),
    }),
  )
  .max(1000)
  .refine((rows) => new Set(rows.map((r) => r.itemId)).size === rows.length)
  .default([]);
const quantity = (signed = false) =>
  z.string().refine((v) => {
    if (!/^-?(?:0|[1-9]\d{0,9})(?:\.\d{1,4})?$/.test(v)) return false;
    const n = parseDecimal(v, QUANTITY_PRICE);
    return n !== 0n && n <= 10000000000000n && n >= (signed ? -10000000000000n : 1n);
  }, "Số lượng phải khác 0, tối đa một tỷ và 4 chữ số thập phân.");
const common = { key: retryKey, reason: z.string().trim().min(1).max(500) };
const posting = { ...common, expectedNegatives, allowNegative: z.boolean().default(false) };
const pin = { id, revision: z.number().int().positive() };
const day = z.iso.date().refine((v) => v >= "1000-01-02");
export const receiptQuantity = quantity();
export const receiptFields = {
  reason: common.reason,
  day,
  notes: z.string().max(2000).default(""),
  lines: z.array(z.strictObject({ itemId: id, qty: receiptQuantity })).max(1000),
};
const form = { key: retryKey, ...receiptFields, lines: receiptFields.lines.min(1) };
export const stockTarget = z.discriminatedUnion("action", [
  z.strictObject({ ...receiptFields, action: z.literal("create"), formId: retryKey }),
  z.strictObject({ ...receiptFields, action: z.literal("edit"), ...pin }),
]);
const receipt = z.discriminatedUnion("action", [
  z.strictObject({
    ...form,
    ...posting,
    action: z.literal("create"),
    confirmNow: z.literal(true).optional(),
  }),
  z.strictObject({ ...form, ...pin, action: z.literal("edit") }),
  z.strictObject({ ...posting, ...pin, action: z.enum(["confirm", "void"]) }),
]);
const adjustment = z.discriminatedUnion("action", [
  z.strictObject({
    ...posting,
    action: z.literal("adjust"),
    day,
    itemId: id,
    delta: quantity(true),
  }),
  z.strictObject({ ...posting, ...pin, action: z.literal("reverse") }),
]);
export async function save(
  ctx: EngineContext,
  actor: AuthPrincipal,
  secret: string,
  raw: unknown,
  isReceipt: boolean,
) {
  const cmd = isReceipt ? validate(receipt, raw) : validate(adjustment, raw);
  if (
    cmd.action === "create" &&
    !cmd.confirmNow &&
    (cmd.allowNegative || cmd.expectedNegatives.length)
  )
    throw new ApiError(400, "INVALID_INPUT", "Phiếu nháp không ghi kho.");
  if ("allowNegative" in cmd && cmd.allowNegative !== !!cmd.expectedNegatives.length)
    throw new ApiError(400, "INVALID_INPUT", "Cần xác nhận từng số dư âm.");
  const documentId = "id" in cmd ? (cmd.id as BusinessId) : receiptId(actor.principal.id, cmd.key);
  const request: OperationRequest = {
    key: cmd.key,
    documentId,
    expectedRevision: "revision" in cmd ? cmd.revision : 0,
    reason: cmd.reason,
    payloadHash: "",
    ...(cmd.action === "adjust" || cmd.action === "reverse"
      ? ({ kind: "adjustment", action: cmd.action === "adjust" ? "adjust" : "void" } as const)
      : ({ kind: "receipt", action: `receipt_${cmd.action}` } as const)),
  };
  const next: NextDocument = {
    customerId: null,
    visible: true,
    lines: [],
    status:
      "lines" in cmd
        ? cmd.action === "create" && cmd.confirmNow
          ? "confirmed"
          : "draft"
        : cmd.action === "confirm" || cmd.action === "adjust"
          ? "confirmed"
          : "void",
    // State transitions copy occurred_at from the pinned version.
    occurredAt: "day" in cmd ? cmd.day + "T00:00:00+07:00" : "1970-01-01T00:00:00Z",
    notes: "notes" in cmd ? cmd.notes : undefined,
    expectedNegatives: "expectedNegatives" in cmd ? cmd.expectedNegatives : [],
    allowNegative: "allowNegative" in cmd && cmd.allowNegative,
  };
  if ("day" in cmd) {
    const lines = "lines" in cmd ? cmd.lines : [cmd];
    const ids = [...new Set(lines.map((l) => l.itemId))];
    // Only resolve immutable identities here. Eligibility is checked under SKU locks.
    next.lines = await withErpRead(ctx, actor, secret, async (c) => {
      readScope(c, "stock.view");
      const [rows] = await c.query<RowDataPacket[]>(
        "SELECT public_id,id FROM sales_items WHERE public_id IN (?)",
        [ids],
      );
      const byId = new Map(rows.map((r) => [r.public_id, String(r.id) as InternalId]));
      return lines.map((l, i) => {
        const salesItemId = byId.get(l.itemId);
        if (!salesItemId)
          throw new ApiError(404, "MASTER_NOT_FOUND", "Không tìm thấy SKU.", [
            { field: "lines." + i + ".itemId", message: "SKU không còn tồn tại." },
          ]);
        return "delta" in l
          ? { salesItemId, delta: l.delta }
          : { salesItemId, qty: l.qty, stockPolicy: "mapped" as const };
      });
    });
  }
  request.payloadHash = transitionPayloadHash(request, next);
  const result = await applyTransition(ctx, actor, request, next);
  return { id: documentId, revision: result.revision };
}

export function receiptId(actorId: string, key: string): BusinessId {
  const digest = filterDigest(["inventory/v1", actorId, key]);
  return [
    digest.slice(0, 8),
    digest.slice(8, 12),
    "4" + digest.slice(13, 16),
    "8" + digest.slice(17, 20),
    digest.slice(20, 32),
  ].join("-") as BusinessId;
}
