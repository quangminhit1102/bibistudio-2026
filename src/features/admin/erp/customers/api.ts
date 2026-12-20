import { AdminHttpError } from "@/lib/admin-http";
import { useLayoutEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { can } from "../../accounts/permissions";
import { useAdmin } from "../../services/context";

export type Summary = {
  id: string;
  code: string;
  name: string;
  source: "excel_import" | "erp_native";
  state: "active" | "inactive" | "deleted";
  address: string | null;
  phone: string | null;
  email: string | null;
  representative: string | null;
  revision: number;
  vat: number;
  active: number;
  deleted: string | null;
};
export type Filter = {
  q: string;
  row: number;
  source: Summary["source"] | "all";
  status: Summary["state"] | "all" | "hidden";
};

export function allowRefresh(error: Error | null) {
  return !(error instanceof AdminHttpError && [401, 403, 404].includes(error.status));
}

export function lookupError(error: Error) {
  if (!(error instanceof AdminHttpError))
    return new Error("Không thể kết nối máy chủ. Mã tra cứu: NETWORK_ERROR");
  const message = error.status >= 500 ? "Dịch vụ tạm thời không khả dụng." : error.message;
  const code =
    typeof error.code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)
      ? error.code
      : `HTTP_${error.status}`;
  return new Error(`${message} Mã tra cứu: ${code}`);
}

export const states = {
  active: ["Đang hoạt động", "success"],
  inactive: ["Đã ngừng", "warning"],
  deleted: ["Đã xóa", "error"],
} as const;

export type Detail = Omit<Summary, "vat"> & {
  kind: "individual" | "company" | "bookstore";
  vat: boolean;
  notes: string | null;
  extra: Record<string, string | number | boolean | null> | null;
  updatedAt: string;
  lockedFields: string[];
  allowedActions: Action[];
};
export type Tab = "prices" | "orders" | "history";
export type Range = { from: string; to: string };
export type Action = "create" | "update" | "activate" | "deactivate" | "delete" | "restore";
type Price = {
  code: string | null;
  barcode: string | null;
  name: string;
  unit: string | null;
  defaultPrice: string;
  price: string | null;
};
type Order = {
  code: string;
  occurredAt: string;
  status: 0 | 1 | 2;
  visible: boolean;
  grandTotal: string;
};
type Version = {
  createdAt: string;
  actor: string | null;
  action: Action;
  reason: string | null;
  changes: {
    field:
      | "code"
      | "name"
      | "kind"
      | "phone"
      | "email"
      | "representative"
      | "address"
      | "notes"
      | "vat"
      | "state";
    before: string | boolean | null;
    after: string | boolean | null;
  }[];
};
export type Page = { items: (Price | Order | Version)[]; nextCursor: string | null };

const customerRoot = ["bibi-admin", "erp", "customers"];

export function customerKeys(sessionId: string, id?: string): readonly string[] {
  const root = [...customerRoot, sessionId];
  return id ? [...root, "detail", id.toLowerCase()] : root;
}

export function useCustomerApi() {
  const { http, session } = useAdmin();
  const client = useQueryClient();
  const principal = session?.kind === "http" ? session.principal : null;
  const scope =
    principal && http && can(session, "erp_customers", "view")
      ? JSON.stringify([
          principal.id,
          principal.revision,
          principal.fullAccess,
          principal.permissions,
        ])
      : null;
  useLayoutEffect(() => {
    client.removeQueries({
      queryKey: customerRoot,
      predicate: (query) => query.queryKey[customerRoot.length] !== scope,
    });
  }, [client, scope]);
  function getCustomers(filter: Filter, signal: AbortSignal) {
    const params = new URLSearchParams({ ...filter, row: String(filter.row) });
    return http!.request<{ customers: Summary[]; moreCustomers: boolean }>(
      "/api/erp/customers?" + params,
      { signal },
    );
  }
  const access = {
    prices: can(session, "pricing", "view") && can(session, "sales_items", "view"),
    orders: can(session, "erp_sales", "view") && can(session, "erp_sales", "history"),
    history: can(session, "erp_customers", "history"),
  };
  function detail(id: string, signal?: AbortSignal) {
    return http!.request<Detail>("/api/erp/customers/" + encodeURIComponent(id), { signal });
  }
  function tab(id: string, tab: Tab, cursor: string | null, range?: Range, signal?: AbortSignal) {
    const params = new URLSearchParams(range);
    if (cursor) params.set("cursor", cursor);
    return http!.request<Page>(
      "/api/erp/customers/" +
        encodeURIComponent(id) +
        "/" +
        tab +
        (params.size ? "?" + params : ""),
      { signal },
    );
  }
  return {
    scope,
    access,
    detail,
    tab,
    restore: can(session, "erp_customers", "restore"),
    getCustomers,
  };
}
