import { tableOptions } from "../read/table";
import { z } from "zod/v4";
import { parseDecimal, QUANTITY_PRICE } from "../decimal";
import { uuid } from "../import/identity";
export const id = z.string().regex(uuid).toLowerCase();
const retryKey = z.string().uuid().toLowerCase();
const revision = z.number().int().positive();
export const positive = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,9})(?:\.\d{1,4})?$/)
  .refine((v) => {
    if (!/^(?:0|[1-9]\d{0,9})(?:\.\d{1,4})?$/.test(v)) return false;
    const n = parseDecimal(v, QUANTITY_PRICE);
    return n > 0n && n <= 10000000000000n;
  });
const line = {
  itemId: id,
  qty: positive,
  name: z.string().trim().min(1).max(255).optional(),
  barcode: z.string().trim().max(128).optional(),
  unit: z.string().trim().max(64).optional(),
};
const form = z.strictObject({
  invoice: z
    .strictObject({
      companyName: z.string().trim().max(255),
      billingAddress: z.string().trim().max(1000),
      taxCode: z
        .string()
        .trim()
        .max(50)
        .regex(/^[^\p{Cc}]*$/u),
      invoiceEmails: z
        .string()
        .trim()
        .max(2000)
        .refine((v) => !v || v.split(",").every((x) => z.email().safeParse(x.trim()).success)),
    })
    .optional(),
  customerId: id.nullable(),
  customerRevision: revision.nullable(),
  day: z.iso.date().refine((d) => d >= "1000-01-02"),
  address: z.string().max(2000),
  notes: z.string().max(4000),
  vat: z.boolean(),
  vatRate: z.number().int().min(0).max(100).optional(),
  lines: z
    .array(
      z.union([
        z.strictObject({ ...line, copiedFrom: id.optional(), quote: z.string().max(1500) }),
        z.strictObject({ ...line, copiedFrom: id.optional(), price: positive }),
        z.strictObject({ ...line, itemId: id.nullable(), source: id }),
      ]),
    )
    .min(1)
    .max(1000),
});
const common = {
  key: retryKey,
  reason: z.string().trim().min(1).max(500),
  allowNegative: z.boolean().default(false),
  negativeReview: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
};
const fields = {
  form,
  keepPrices: z.boolean().default(false),
  acceptBasis: z.boolean().default(false),
};
export const command = z.discriminatedUnion("action", [
  z.strictObject({
    ...common,
    action: z.literal("create"),
    ...fields,
    confirmNow: z.literal(true).optional(),
  }),
  z.strictObject({ ...common, action: z.enum(["clone", "edit"]), id, revision, ...fields }),
  z.strictObject({
    ...common,
    action: z.literal("confirm"),
    id,
    revision,
    keepPrices: z.boolean().default(false),
  }),
  z.strictObject({ ...common, action: z.enum(["hide", "unhide", "void", "unvoid"]), id, revision }),
]);
export type Command = z.infer<typeof command>;
export type SaleForm = z.infer<typeof form>;
export const recoveryRequest = z.strictObject({ key: retryKey });
export const quoteRequest = z.strictObject({
  customerId: id,
  itemIds: z.array(id).min(1).max(1000),
});
export const search = z.strictObject({
  q: z.string().trim().max(100).default(""),
  offset: z.coerce.number().int().min(0).max(10000000).default(0),
});
const rangeDay = z.iso
  .date()
  .refine((d) => d >= "1000-01-02" && d < "9999-12-31")
  .optional();
export const filters = search
  .extend({
    ...tableOptions,
    customerId: id.optional(),
    export: z.literal("1").optional(),
    sort: z.enum(["code", "day", "vat", "name", "status"]).optional(),
    vat: z.enum(["yes", "no"]).optional(),
    from: rangeDay,
    to: rangeDay,
    status: z.enum(["all", "draft", "confirmed", "hidden", "void"]).default("all"),
  })
  .refine((x) => !x.from || !x.to || x.from <= x.to);
export const versionQuery = z.strictObject({ revision: z.coerce.number().int().positive() });

export const statusBatch = z
  .strictObject({
    action: z.enum(["confirm", "void", "unhide", "unvoid"]),
    reason: z.string().trim().min(1).max(500),
    rows: z
      .array(z.strictObject({ id, revision, key: retryKey, negativeReview: common.negativeReview }))
      .min(1)
      .max(25),
  })
  .refine(
    ({ rows }) =>
      new Set(rows.map((r) => r.id)).size === rows.length &&
      new Set(rows.map((r) => r.key)).size === rows.length,
  );
