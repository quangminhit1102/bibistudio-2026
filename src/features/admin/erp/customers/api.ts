import { allowRefresh, AdminHttpError, lookupError } from "@/lib/admin-http";
export { allowRefresh, lookupError } from "@/lib/admin-http";
import { useCallback, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { skipToken, useQueryClient, type Query, type QueryClient } from "@tanstack/react-query";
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
export type LifecycleIntent = {
  action: Exclude<Action, "create" | "update">;
  id: string;
  expectedRevision: number;
  reason: string;
};
export type Command<T = Intent> = { key: string; token: string; intent: T };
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

// Only known operation lookup or subsequent business conflicts settle a lost response.
const lookupConflicts = new Set([
  "IDEMPOTENCY_CONFLICT",
  "OPERATION_RESULT_EXPIRED",
  "OPERATION_INCOMPLETE",
  "OPERATION_AUDIT_CONFLICT",
  "CUSTOMER_REVISION",
  "CUSTOMER_PREVIEW_CHANGED",
  "CUSTOMER_CODE_CONFLICT",
  "CUSTOMER_FIELD_LOCKED",
  "CUSTOMER_DUPLICATE",
  "CUSTOMER_UNCHANGED",
  "CUSTOMER_STATE",
  "CUSTOMER_SOURCE",
  "CUSTOMER_DRAFT",
  "CUSTOMER_DEPENDENCIES",
  "CUSTOMER_INCOMPLETE",
]);

export function definitiveFailure(error: unknown, recovering: boolean): error is AdminHttpError {
  if (!(error instanceof AdminHttpError)) return false;
  if (!allowRefresh(error)) return true;
  if (recovering) return error.status === 409 && lookupConflicts.has(error.code);
  return error.status < 500 && ![408, 429].includes(error.status);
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
  // Observe settlement across route changes without creating cache entries on editor visits.
  const cache = client.getQueryCache();
  const lifecycle = useSyncExternalStore(
    useCallback((notify) => cache.subscribe(notify), [cache]),
    () =>
      scope
        ? client.getQueryData<Recovery | Error>([...customerKeys(scope), "lifecycle"])
        : undefined,
    () => undefined,
  );
  const [denial, setDenial] = useState<{ scope: string; error: Error }>();
  useLayoutEffect(() => {
    if (scope && lifecycle instanceof Error) {
      setDenial({ scope, error: lifecycle });
      client.removeQueries({ queryKey: customerKeys(scope) });
    }
  }, [scope, lifecycle, client]);
  const denyAccess = useCallback(
    (error: Error) => {
      if (!scope) return;
      const queryKey = customerKeys(scope);
      client.removeQueries({ queryKey, predicate: (query) => !query.getObserversCount() });
      client.setQueryData([...queryKey, "lifecycle"], failure(error));
    },
    [client, scope],
  );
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
  function preview(intent: Intent | LifecycleIntent, signal?: AbortSignal) {
    return http!.request<Preview>("/api/erp/customers/preview", {
      method: "POST",
      body: intent,
      signal,
      retryOnUnauthorized: false,
    });
  }
  function save(command: Command<Intent | LifecycleIntent>) {
    const { intent } = command;
    const path =
      intent.action === "create"
        ? ""
        : "/" +
          encodeURIComponent(intent.id) +
          (intent.action === "update" ? "" : "/" + intent.action);
    return http!.request<Result>("/api/erp/customers" + path, {
      method: intent.action === "update" ? "PATCH" : "POST",
      body: command,
      retryOnUnauthorized: false,
    });
  }
  return {
    scope,
    denial:
      lifecycle instanceof Error ? lifecycle : denial?.scope === scope ? denial.error : undefined,
    denyAccess,
    availability: ["bibi-admin", "erp-availability", principal?.id, principal?.revision] as const,
    pending: lifecycle instanceof Error ? undefined : lifecycle,
    preview,
    save,
    permitted: (action: LifecycleIntent["action"]) => can(session, "erp_customers", action),
    create: can(session, "erp_customers", "create"),
    update: can(session, "erp_customers", "update"),
    access,
    detail,
    tab,
    restore: can(session, "erp_customers", "restore"),
    getCustomers,
  };
}

export type LifecycleOption = {
  customer: Pick<Detail, "id" | "code" | "revision" | "name">;
  action: LifecycleIntent["action"];
  blocked: string;
};
type Recovery = { command: Command<LifecycleIntent>; code: string; busy: boolean };
type Selection = {
  option: LifecycleOption;
  trigger: React.RefObject<HTMLButtonElement | null>;
  recovery?: Command<LifecycleIntent>;
};

// The ERP shell can revoke access while no customer route is mounted.
function retainRecovery(client: QueryClient, key: string[], availability: readonly unknown[]) {
  const cache = client.getQueryCache();
  const entry = cache.build(client, { queryKey: key, queryFn: skipToken, gcTime: Infinity });
  const unsubscribe = cache.subscribe(({ type, query }) => {
    if (type === "removed" && query === entry) return unsubscribe();
    if (type !== "updated" || !availability.every((part, i) => query.queryKey[i] === part)) return;
    const { error, data } = query.state;
    if (!allowRefresh(error) || (data as { ready?: boolean } | undefined)?.ready === false)
      cache.remove(entry);
  });
}

export function useCustomerActions({
  api,
  onDenied,
  onSaved,
  refresh,
  id,
}: {
  api: ReturnType<typeof useCustomerApi>;
  onDenied: (error: Error) => void;
  onSaved: (action: LifecycleIntent["action"]) => void;
  refresh: () => void;
  id?: string;
}) {
  const client = useQueryClient();
  const key = [...customerKeys(api.scope!), "lifecycle"];
  const { pending } = api;
  const [selected, setSelected] = useState<Selection>();
  function recovery(): Selection | undefined {
    if (!pending || (id && id.toLowerCase() !== pending.command.intent.id)) return;
    const { action, id: customerId, expectedRevision } = pending.command.intent;
    return {
      option: {
        action,
        customer: { id: customerId, code: pending.code, name: "", revision: expectedRevision },
        blocked: "",
      },
      trigger: { current: null },
      recovery: pending.command,
    };
  }
  const current = selected ?? recovery();
  function deny(error: Error) {
    setSelected(undefined);
    client.removeQueries({ queryKey: customerKeys(api.scope!) });
    onDenied(error);
  }
  const close = useCallback(() => setSelected(undefined), []);
  function begin(command: Command<LifecycleIntent>, code: string, retry: boolean) {
    const previous = client.getQueryData<Recovery | Error>(key);
    if (
      previous instanceof Error ||
      (retry ? !previous || previous.busy || previous.command.key !== command.key : !!previous)
    )
      return false;
    if (current?.recovery) setSelected(current);
    // Keep the exact command only in this login's memory, even while off-route.
    if (!previous) retainRecovery(client, key, api.availability);
    client.setQueryData<Recovery>(key, { command, code, busy: true });
    return true;
  }
  function settle(
    command: Command<LifecycleIntent>,
    mounted: boolean,
    error?: Error,
    retry = false,
  ) {
    const live = client.getQueryData<Recovery | Error>(key);
    if (!live || live instanceof Error || live.command.key !== command.key || !live.busy) return;
    const queryKey = customerKeys(api.scope!);
    if (error && !allowRefresh(error)) {
      api.denyAccess(error);
      return;
    }
    if (error && !definitiveFailure(error, retry)) {
      client.setQueryData(key, { ...live, busy: false });
      return "uncertain";
    }
    client.removeQueries({ queryKey: key });
    // A background editor read can replace a dirty form with an error.
    const predicate = (query: Query) => query.queryKey.at(-1) !== "edit";
    if (!error)
      void client.invalidateQueries({
        queryKey: ["bibi-admin", "erp"],
        predicate,
        refetchType: "none",
      });
    if (!mounted) {
      void client.cancelQueries({ queryKey, predicate });
      void client.invalidateQueries({ queryKey, predicate });
    }
    return "settled";
  }
  return {
    close,
    active: !!current,
    menu: { api, onDenied: deny, refresh, disabled: !!pending || !!selected, select: setSelected },
    dialog: current && {
      ...current,
      api,
      onDenied: deny,
      refresh,
      begin,
      settle,
      close,
      onSaved: (action: LifecycleIntent["action"]) => {
        close();
        onSaved(action);
      },
    },
  };
}
