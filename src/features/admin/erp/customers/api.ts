import { AdminHttpError, lookupError } from "@/lib/admin-http";
export { allowRefresh, lookupError } from "@/lib/admin-http";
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

export type Editable = Pick<
  Detail,
  "name" | "kind" | "vat" | "phone" | "email" | "address" | "representative" | "notes"
>;
export type Intent = { keepSeparate?: boolean } & (
  | {
      action: "create";
      changes: Partial<Editable> & Pick<Editable, "name" | "kind" | "vat">;
      reason?: string;
    }
  | {
      action: "update";
      id: string;
      expectedRevision: number;
      changes: Partial<Editable>;
      reason: string;
    }
);
export type Preview = {
  changes: (Omit<Version["changes"][number], "field"> & { field: keyof Editable | "state" })[];
  duplicates: Pick<Detail, "id" | "code" | "name" | "state">[];
  blockers: { code: string; message: string }[];
  token: string;
  expiresAt: string;
};
export type Command = { key: string; token: string; intent: Intent };
export type Result = Pick<Detail, "id" | "code" | "revision" | "state">;

export const labels = {
  name: "Tên khách hàng",
  kind: "Loại khách hàng",
  vat: "VAT",
  representative: "Người đại diện",
  phone: "Điện thoại",
  email: "Email",
  address: "Địa chỉ",
  notes: "Ghi chú",
  reason: "Lý do thay đổi",
  state: "Trạng thái",
};
export const fields = [
  "name",
  "kind",
  "vat",
  "representative",
  "phone",
  "email",
  "address",
  "notes",
] as const;

export function reasonError(reason: string) {
  if (!reason.trim()) return "Nhập lý do thay đổi.";
  if (Array.from(reason.trim()).length > 500) return "Lý do không quá 500 ký tự.";
}

export function failure(error: Error) {
  if (error instanceof AdminHttpError) {
    if (error.status === 401) return new Error("Đăng nhập lại");
    if (error.status === 403) return new Error("Không có quyền");
    if (error.status === 404) return new Error("Không tìm thấy khách");
  }
  return lookupError(error);
}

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
      { signal, retryOnUnauthorized: false },
    );
  }
  const access = {
    prices: can(session, "pricing", "view") && can(session, "sales_items", "view"),
    orders: can(session, "erp_sales", "view") && can(session, "erp_sales", "history"),
    history: can(session, "erp_customers", "history"),
  };
  function detail(id: string, signal?: AbortSignal) {
    return http!.request<Detail>("/api/erp/customers/" + encodeURIComponent(id), {
      signal,
      retryOnUnauthorized: false,
    });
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
      { signal, retryOnUnauthorized: false },
    );
  }
  function preview(intent: Intent) {
    return http!.request<Preview>("/api/erp/customers/preview", {
      method: "POST",
      body: intent,
      retryOnUnauthorized: false,
    });
  }
  function save(command: Command) {
    const { intent } = command;
    const update = intent.action === "update";
    return http!.request<Result>(
      "/api/erp/customers" + (update ? "/" + encodeURIComponent(intent.id) : ""),
      {
        method: update ? "PATCH" : "POST",
        body: command,
        retryOnUnauthorized: false,
      },
    );
  }
  return {
    scope,
    preview,
    save,
    create: can(session, "erp_customers", "create"),
    update: can(session, "erp_customers", "update"),
    access,
    detail,
    tab,
    restore: can(session, "erp_customers", "restore"),
    getCustomers,
  };
}
