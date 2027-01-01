import { z } from "zod";
import { ApiError } from "../../http/errors";
import type { BusinessId } from "../contracts";
import { uuid } from "../import/identity";

export type Source = "excel_import" | "erp_native";
export type State = "active" | "inactive" | "deleted";

const within = (max: number) => (value: string) => Array.from(value).length <= max;
const optionalText = (max: number, message: string, valid = (_value: string) => true) =>
  z
    .string({ error: message })
    .trim()
    .refine((value) => !value || (within(max)(value) && valid(value)), message)
    .nullable()
    .transform((value) => value || null);

const nameRequired = "Nhập tên khách hàng.";
const reasonRequired = "Nhập lý do thay đổi.";
const email = z.email();
const fields = z.strictObject({
  name: z
    .string({ error: nameRequired })
    .trim()
    .min(1, nameRequired)
    .refine(within(255), "Tên không quá 255 ký tự."),
  kind: z.enum(["individual", "company", "bookstore"], { error: "Chọn loại khách hàng." }),
  vatRate: z.int().min(0).max(100).optional(),
  vat: z.boolean({ error: "Chọn có áp dụng VAT hay không." }),
  phone: optionalText(
    50,
    "Số điện thoại không hợp lệ.",
    (value) => /^\+?[0-9 ().-]+$/.test(value) && /\d/.test(value),
  ),
  email: optionalText(
    255,
    "Nhập email đúng dạng tên@tên-miền.",
    (value) => email.safeParse(value).success,
  ),
  address: optionalText(1000, "Địa chỉ không quá 1.000 ký tự."),
  representative: optionalText(255, "Tên người đại diện không quá 255 ký tự."),
  companyName: optionalText(255, "Tên công ty quá dài."),
  billingAddress: optionalText(1000, "Địa chỉ xuất hóa đơn quá dài."),
  invoiceEmails: optionalText(2000, "Kiểm tra email nhận hóa đơn.", (v) =>
    v.split(",").every((x) => email.safeParse(x.trim()).success),
  ),
  taxCode: z
    .string()
    .refine((value) => !/\p{Cc}/u.test(value), "Mã số thuế chứa ký tự điều khiển.")
    .nullable()
    .pipe(optionalText(50, "Mã số thuế không quá 50 ký tự.")),
  notes: optionalText(2000, "Ghi chú không quá 2.000 ký tự."),
  // No site fields are server-approved yet. Never replace stored extras with an empty patch.
  extra: z.strictObject({}),
});

export type Fields = Omit<z.output<typeof fields>, "extra"> & {
  extra: Record<string, string | number | boolean | null> | null;
};
export type Changes = Partial<Fields>;

function managed<T extends Changes>(changes: T): T {
  if (changes.extra && !Object.keys(changes.extra).length) delete changes.extra;
  for (const key in changes) {
    if (changes[key] === undefined) delete changes[key];
  }
  return changes;
}

const reason = z
  .string({ error: reasonRequired })
  .trim()
  .min(1, reasonRequired)
  .refine(within(500), "Lý do không quá 500 ký tự.");
const existing = {
  id: z
    .string()
    .regex(uuid)
    .transform((value) => value.toLowerCase() as BusinessId),
  expectedRevision: z.int().positive(),
  reason,
};
const keepSeparate = z.boolean().optional();
const create = z
  .strictObject({
    action: z.literal("create"),
    changes: fields
      .partial({
        phone: true,
        email: true,
        address: true,
        representative: true,
        taxCode: true,
        companyName: true,
        billingAddress: true,
        invoiceEmails: true,
        notes: true,
        extra: true,
      })
      .transform(managed),
    reason: reason.optional(),
    keepSeparate,
  })
  .refine((value) => !value.keepSeparate || value.reason !== undefined, {
    path: ["reason"],
    message: reasonRequired,
    when: ({ value }) =>
      !!value && typeof value === "object" && !("reason" in value && value.reason !== undefined),
  });
const intent = z
  .discriminatedUnion("action", [
    create,
    z.strictObject({
      action: z.literal("update"),
      ...existing,
      reason: reason.default("Cập nhật khách hàng"),
      changes: fields
        .partial()
        .transform(managed)
        .refine((changes) => Object.keys(changes).length > 0, "Nhập thông tin cần thay đổi."),
      keepSeparate,
    }),
    z.strictObject({
      action: z.enum(["deactivate", "activate", "delete", "restore"]),
      ...existing,
    }),
  ])
  .refine((v) => !("changes" in v) || v.changes.vatRate === undefined || v.changes.vat === true, {
    path: ["changes", "vatRate"],
    message: "Chỉ nhập thuế suất khi bật VAT.",
  })
  .transform((value) =>
    value.action === "create"
      ? { ...value, reason: value.keepSeparate ? value.reason! : "Tạo khách hàng ERP" }
      : value,
  );

export type Intent = z.output<typeof intent>;
export type Action = Intent["action"];

export function parseIntent(raw: unknown): Intent {
  const result = intent.safeParse(raw);
  if (result.success) return result.data;
  const errors = result.error.issues.flatMap((issue) => {
    const field = String(issue.path.at(-1) ?? "action");
    if (issue.code === "unrecognized_keys") {
      return issue.keys.map((key) => ({
        field: field === "extra" ? "extra" : key,
        code: "UNKNOWN_FIELD",
        message: "Trường không được phép.",
      }));
    }
    const fallback: Record<string, string> = {
      action: "Thao tác không hợp lệ.",
      id: "Mã định danh khách hàng không hợp lệ.",
      expectedRevision: "Phiên bản khách hàng không hợp lệ.",
      keepSeparate: "Lựa chọn lưu riêng không hợp lệ.",
      changes: "Nhập thông tin cần thay đổi.",
      extra: "Trường mở rộng không hợp lệ.",
    };
    return [{ field, code: issue.code, message: fallback[field] ?? issue.message }];
  });
  throw new ApiError(400, "INVALID_CUSTOMER_INTENT", "Thông tin khách hàng không hợp lệ.", {
    fields: errors,
  });
}
