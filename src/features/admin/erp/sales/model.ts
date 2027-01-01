import { useAdmin } from "../../services/context";
import { canCode } from "../../accounts/permissions";
import { AdminHttpError, lookupError } from "../../../../lib/admin-http";

export type Line = {
  onHand?: string;
  id?: string;
  copiedFrom?: string;
  itemId: string | null;
  name: string;
  barcode: string;
  unit: string;
  qty: string;
  price: string;
  amount?: string;
  priceSource: "manual" | "excel" | "default" | "custom";
  priceCustomerId?: string;
  quote?: string;
  reportOnly?: boolean;
  inferred?: string[];
};
export type Form = {
  invoice?: import("../Invoice").Invoice;
  name: string;
  customerId: string | null;
  customerRevision: number | null;
  day: string;
  address: string;
  notes: string;
  vat: boolean;
  vatRate?: number;
  lines: Line[];
};
export type Pin = { id: string; revision: number };
export type Order = Pin & {
  invoice?: import("../Invoice").Invoice;
  vat: boolean;
  vatRate?: number;
  code: string;
  name: string;
  day: string;
  visible: boolean;
  status: "draft" | "confirmed" | "void";
  total: string;
  actor?: string;
  createdAt?: string;
  reason?: string;
};
export type Slip = Order &
  Form & {
    currentRevision: number;
    customerVat?: boolean | null;
    customerVatRate?: number;
    subtotal: string;
    vatAmount: string;
    customerSubtotal: string;
    legacy: boolean;
    words: string;
    company?: string;
    template?: string;
    inferred?: string[];
  };
export type Preview = Slip & {
  negativeReview?: string;
  stock: {
    itemId: string;
    name: string;
    before: string;
    after: string;
    demand: string;
    short: boolean;
    shortage: string;
    requiresOverride: boolean;
  }[];
  changeBasis: boolean;
  previousCustomer?: string;
  previousLines?: string;
};
export type Page<T> = { rows: T[]; total?: number; more: boolean };
export type Mode = "create" | "edit" | "clone";
export type Action = Mode | "confirm" | "unhide" | "void" | "unvoid";
export type Command = {
  key: string;
  action: Action;
  reason: string;
  id?: string;
  revision?: number;
  form?: ReturnType<typeof payload>;
  confirmNow?: true;
  allowNegative?: boolean;
  negativeReview?: string;
  keepPrices?: boolean;
  acceptBasis?: boolean;
};
export const actions = {
  create: "Lưu nháp",
  clone: "Lưu bản sao",
  edit: "Lưu thay đổi",
  confirm: "Xác nhận bán",
  unhide: "Hiện lại",
  void: "Hủy phiếu",
  unvoid: "Bỏ hủy",
};
export const source = {
  custom: "Giá riêng",
  default: "Mặc định",
  excel: "Excel",
  manual: "Nhập tay",
};
export const state = (s: Pick<Order, "status" | "visible">) =>
  s.status === "void"
    ? "Đã hủy"
    : s.status === "draft"
      ? "Nháp"
      : s.visible
        ? "Đã xác nhận"
        : "Đã ẩn";
export const day = (s: string) => s.split("-").reverse().join("/");
export const num = (value: string) => {
  const [i, f] = value.split(".");
  const fraction = f?.replace(/0+$/, "");
  return i.replace(/\B(?=(\d{3})+(?!\d))/g, ".") + (fraction ? "," + fraction : "");
};
export const money = (v: string) => num(v) + " ₫";
export const positive = (v: string) =>
  /^(?:0|[1-9]\d{0,9})(?:\.\d{1,4})?$/.test(v) && units(v) > 0n && units(v) <= 10000000000000n;
function units(v: string) {
  const [i, f = ""] = v.split(".");
  return BigInt(i + f.padEnd(4, "0"));
}
function scaled(n: bigint, d: number) {
  const s = n.toString().padStart(d + 1, "0");
  return s.slice(0, -d) + "." + s.slice(-d);
}
export function cart(form: Form) {
  if (form.lines.some((l) => !positive(l.qty) || !(positive(l.price) || l.price === "0"))) return;
  const rate =
    Number.isInteger(form.vatRate) && form.vatRate! >= 0 && form.vatRate! <= 100
      ? form.vatRate!
      : 10;
  const amounts = form.lines.map((l) => units(l.qty) * units(l.price));
  const sub = amounts.reduce((v, n) => v + n, 0n);
  return {
    vatRate: rate,
    amounts: amounts.map((n) => scaled(n, 8)),
    subtotal: scaled(sub, 8),
    total: scaled(sub * (form.vat ? 100n + BigInt(rate) : 100n), 10),
    vatAmount: scaled(form.vat ? sub * BigInt(rate) : 0n, 10),
  };
}
export function payload({ name: _, lines, ...fields }: Form) {
  return {
    ...fields,
    lines: lines.map(({ id, copiedFrom, itemId, name, barcode, unit, qty, price, quote }) => ({
      itemId,
      qty,
      name,
      barcode,
      unit,
      ...(copiedFrom ? { copiedFrom } : {}),
      ...(id ? { source: id } : quote ? { quote } : { price }),
    })),
  };
}
export function errorText(e: unknown) {
  return e instanceof AdminHttpError && e.status === 401
    ? "Phiên đã hết hạn. Đăng nhập lại để tiếp tục."
    : lookupError(e as Error).message;
}
export function useSales() {
  const { session, http } = useAdmin();
  const principal = session?.kind === "http" ? session.principal : null;
  const permissions = [...(principal?.permissions ?? [])].sort();
  return {
    workspaceKey: JSON.stringify([session?.userId, permissions, principal?.fullAccess]),
    recoveryKey: "erp:sale:pending:" + session?.userId,
    key: [
      "bibi-admin",
      "sales",
      session?.userId,
      principal?.revision,
      permissions,
      principal?.fullAccess,
    ],
    can: (action: string) => canCode(session, "sales." + (action === "unvoid" ? "void" : action)),

    api: <T>(path: string, body?: unknown, signal?: AbortSignal) =>
      http!.request<T>("/api/erp/sales-orders" + path, {
        retryOnUnauthorized: false,
        ...(body ? { method: "POST", body } : {}),
        signal,
      }),
  };
}

export function stockHints(lines: Line[]) {
  const balances = new Map<string, string>(),
    requested = new Map<string, bigint>();
  for (const l of lines) {
    if (!l.itemId) continue;
    if (l.onHand != null) balances.set(l.itemId, l.onHand);
    if (positive(l.qty)) requested.set(l.itemId, (requested.get(l.itemId) ?? 0n) + units(l.qty));
  }
  return lines.map((l) => {
    const available = l.itemId && balances.get(l.itemId);
    if (!available || !l.itemId) return;
    const missing = (requested.get(l.itemId) ?? 0n) - units(available);
    return (
      "Tồn kho " + num(available) + (missing > 0n ? " · Thiếu " + num(scaled(missing, 4)) : "")
    );
  });
}
