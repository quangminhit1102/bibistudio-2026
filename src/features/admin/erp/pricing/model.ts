type Master = {
  id: string;
  name: string;
  code: string | null;
  active: number;
  deleted: string | null;
  archived?: string | null;
};
export type Customer = Master & {
  vat?: number;
  kind: "individual" | "company" | "bookstore";
};
export type Item = Master & {
  barcode: string | null;
  unit: string | null;
  defaultPrice: string;
  defaultRevision: string;
};
export type Cell = { itemId: string; customerId: string; price: string | null; generation: string };
export type Entry = Pick<Item, "name" | "barcode" | "code"> & {
  batch?: string;
  created: string;
  skuCode: string | null;
  customerName: string | null;
  actor: string | null;
  reason: string;
  beforePrice: string | null;
  afterPrice: string | null;
};
export type Result = {
  choices?: { id: string; code: string | null; name: string; barcode?: string | null }[];
  revision?: string;
  itemCount: number;
  customerCount: number;
  items: Item[];
  customers: Customer[];
  moreCustomers: boolean;
  moreItems: boolean;
  cells?: Cell[];
};
export type Edit = { item: Item; customer?: Customer; cell?: Cell };
export function money(value: string | null) {
  if (value === "X") return "X · Không bán";
  if (value === null) return "Mặc định";
  if (!/^\d{1,14}(?:\.\d{1,4})?$/.test(value)) return "Không xác định";
  const [whole, part] = value.split(".");
  const fraction = part?.replace(/0+$/, "");
  return BigInt(whole).toLocaleString("vi-VN") + (fraction ? "," + fraction : "") + " ₫";
}
export const sku = (item: Pick<Item, "name" | "barcode" | "code">) =>
  [item.name, item.barcode ?? item.code].filter(Boolean).join(" · ");
export const customerLabel = (customer?: Pick<Customer, "name" | "code">) =>
  customer ? [customer.code, customer.name].filter(Boolean).join(" · ") : "Giá mặc định";
export const same = (a: Edit, b: Edit) =>
  a.item.id === b.item.id && a.customer?.id === b.customer?.id;

export type Draft = Edit & { price: string };
export function normalize(raw: string, customer: boolean) {
  const value = raw.trim().replace(",", ".").toUpperCase();
  if (customer && (value === "X" || !value || /^0(?:\.0{1,4})?$/.test(value)))
    return value === "X" ? "X" : "0";
  if (
    !/^(?:(?:0|[1-9]\d{0,8})(?:\.\d{1,4})?|1000000000(?:\.0{1,4})?)$/.test(value) ||
    /^0(?:\.0+)?$/.test(value)
  )
    return;
  return value;
}
export const source = (value?: string | null) =>
  value === "X" ? "Không bán" : value && value !== "0" ? "Giá riêng" : "Mặc định";

export function priceChanged(d: Draft) {
  return money(d.price) !== money(d.customer ? (d.cell?.price ?? "0") : d.item.defaultPrice);
}
