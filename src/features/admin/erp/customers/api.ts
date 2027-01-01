import { allowRefresh, AdminHttpError, lookupError } from "@/lib/admin-http";
export { allowRefresh, lookupError } from "@/lib/admin-http";
import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { skipToken, useQueryClient, type Query, type QueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { can } from "../../accounts/permissions";
import { useNotice } from "../../shared/ui/primitives";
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
  invoiceComplete?: number;
  vat: number;
  vatRate: number;
  active: number;
  deleted: string | null;
};
export type Filter = {
  q: string;
  row: number;
  vat: "all" | "yes" | "no";
  limit?: string;
  sort?: string;
  direction?: "asc" | "desc";
  status: Summary["state"] | "all" | "hidden";
};

export type Position = {
  columns?: Record<string, boolean>;
  filter: Filter;
  expanded: boolean;
  focused?: string;
  top: number;
  left: number;
  windowY: number;
};

export function customerVat(c: { vat: number | boolean; vatRate?: number }) {
  return Number(c.vat) === 1 ? `Có (${c.vatRate ?? 10}%)` : "Không";
}

export const states = {
  active: ["Đang hoạt động", "success"],
  inactive: ["Đã ngừng", "warning"],
  deleted: ["Đã xóa", "error"],
} as const;

export type Detail = Omit<Summary, "vat"> & {
  kind: "individual" | "company" | "bookstore";
  vat: boolean;
  companyName?: string | null;
  billingAddress?: string | null;
  invoiceEmails?: string | null;
  taxCode?: string | null;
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
  customerSubtotal: string;
  lineSubtotal: string;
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
      | "taxCode"
      | "notes"
      | "vatRate"
      | "vat"
      | "state";
    before: string | boolean | null;
    after: string | boolean | null;
  }[];
};
export type Page = { items: (Price | Order | Version)[]; nextCursor: string | null };

export type Editable = Pick<
  Detail,
  | "name"
  | "kind"
  | "vat"
  | "vatRate"
  | "phone"
  | "email"
  | "address"
  | "representative"
  | "companyName"
  | "billingAddress"
  | "invoiceEmails"
  | "taxCode"
  | "notes"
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
  vatRate: "Thuế suất (%)",
  representative: "Người đại diện",
  phone: "Điện thoại",
  email: "Email",
  address: "Địa chỉ cửa hàng",
  companyName: "Tên công ty",
  billingAddress: "Địa chỉ công ty",
  invoiceEmails: "Email nhận hóa đơn",
  taxCode: "Mã số thuế",
  notes: "Ghi chú",
  reason: "Lý do thay đổi",
  state: "Trạng thái",
};
export const fields = [
  "name",
  "kind",
  "vat",
  "vatRate",
  "representative",
  "phone",
  "email",
  "address",
  "companyName",
  "billingAddress",
  "invoiceEmails",
  "taxCode",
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

type Denial = { error: Error; id?: string };

export function missingCustomer(error: Error) {
  return (
    error instanceof AdminHttpError && error.status === 404 && error.code === "CUSTOMER_NOT_FOUND"
  );
}

type CustomerPage = { total: number; customers: Summary[]; moreCustomers: boolean };
type ListPage = CustomerPage & { removed?: { id: string; revision: number }[] };

export function removeListRow(client: QueryClient, scope: string, id: string) {
  const queryKey = [...customerKeys(scope), "list"];
  void client.cancelQueries({ queryKey });
  client.setQueriesData<ListPage>({ queryKey }, (page) => {
    const row = page?.customers.find((customer) => customer.id.toLowerCase() === id);
    if (!page || !row) return;
    return {
      ...page,
      customers: page.customers.filter((customer) => customer !== row),
      removed: [...(page.removed ?? []), { id, revision: row.revision }],
    };
  });
  clearRowFocus(client, scope, id);
}

function clearRowFocus(client: QueryClient, scope: string, id: string) {
  client.setQueryData<Position>([...customerKeys(scope), "position"], (position) =>
    position?.focused?.toLowerCase() === id ? { ...position, focused: undefined } : undefined,
  );
}

function purge(client: QueryClient, scope: string, id?: string, inactiveOnly = false) {
  const queryKey = customerKeys(scope);
  if (id) clearRowFocus(client, scope, id);
  client.removeQueries({
    queryKey,
    predicate: (query) => {
      if (inactiveOnly && query.getObserversCount()) return false;
      if (!id) return true;
      const [kind, customerId] = query.queryKey.slice(queryKey.length);
      if (kind === "detail") return customerId === id;
      if (kind === "lifecycle")
        return (query.state.data as Recovery | undefined)?.command.intent.id.toLowerCase() === id;
      // The active list drops just the missing row, keeping other rows usable.
      if (kind === "list") return !query.getObserversCount();
      return kind === "denial";
    },
  });
}

export function useCustomerApi(currentId?: string) {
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
  const subscribe = useCallback((notify: () => void) => cache.subscribe(notify), [cache]);
  const pending = useSyncExternalStore(
    subscribe,
    () =>
      scope ? client.getQueryData<Recovery>([...customerKeys(scope), "lifecycle"]) : undefined,
    () => undefined,
  );
  // A missing record must not replace another customer's pending command.
  const notice = useSyncExternalStore(
    subscribe,
    () => (scope ? client.getQueryData<Denial>([...customerKeys(scope), "denial"]) : undefined),
    () => undefined,
  );
  const [denial, setDenial] = useState<Denial & { scope: string }>();
  useLayoutEffect(() => {
    if (!notice && denial?.id && denial.id !== currentId?.toLowerCase()) setDenial(undefined);
    if (scope && notice) {
      if (!notice.id || notice.id === currentId?.toLowerCase()) setDenial({ scope, ...notice });
      purge(client, scope, notice.id);
    }
  }, [scope, notice, currentId, client, denial?.id]);
  const blocked = notice ?? (denial?.scope === scope ? denial : undefined);
  const denyAccess = useCallback(
    (error: Error, customerId?: string) => {
      if (!scope) return;
      const id = missingCustomer(error) ? customerId?.toLowerCase() : undefined;
      purge(client, scope, id, true);
      client.setQueryData<Denial>([...customerKeys(scope), "denial"], {
        error: failure(error),
        id,
      });
    },
    [client, scope],
  );
  async function getCustomers(filter: Filter, signal: AbortSignal): Promise<ListPage> {
    const params = new URLSearchParams({ ...filter, row: String(filter.row) });
    const page = await http!.request<CustomerPage>("/api/erp/customers?" + params, {
      signal,
      retryOnUnauthorized: false,
    });
    const removed = client.getQueryData<ListPage>([
      ...customerKeys(scope!),
      "list",
      filter,
    ])?.removed;
    if (!removed) return page;
    const customers = page.customers.filter(
      (row) =>
        !removed.some((item) => item.id === row.id.toLowerCase() && row.revision <= item.revision),
    );
    if (customers.length === page.customers.length) return page;
    // A stale, short page cannot safely advance by a full offset.
    if (page.moreCustomers) throw new Error("Stale customer page");
    return { ...page, customers, removed };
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
    denial: !blocked?.id || blocked.id === currentId?.toLowerCase() ? blocked?.error : undefined,
    missingProfile: !!blocked?.id && blocked.id === currentId?.toLowerCase(),
    missing: notice?.id ? notice : undefined,
    denyAccess,
    availability: ["bibi-admin", "erp-availability", principal?.id, principal?.revision] as const,
    pending,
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
export function lifecycleVersion(row: Detail | Summary) {
  return JSON.stringify([row.id, row.revision, row.state, row.code, row.name]);
}
type Selection = {
  sourceVersion?: string;
  option: LifecycleOption;
  trigger: React.RefObject<HTMLButtonElement | null>;
  recovery?: Command<LifecycleIntent>;
  rejected?: AdminHttpError;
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

function success(code: string) {
  return {
    deactivate: `Đã ngừng sử dụng ${code}.`,
    activate: `Đã mở lại ${code}.`,
    delete: `Đã xóa ${code}.`,
    restore: `Đã khôi phục ${code} ở trạng thái ngừng.`,
  };
}

export function useCustomerActions({
  rechecking = false,
  api,
  onSaved,
  refresh,
  id,
}: {
  api: ReturnType<typeof useCustomerApi>;
  rechecking?: boolean;
  onSaved: (action: LifecycleIntent["action"]) => void;
  refresh: () => void;
  id?: string;
}) {
  const client = useQueryClient();
  const key = [...customerKeys(api.scope!), "lifecycle"];
  const router = useRouter({ warn: false });
  const pathname = router?.state.location.pathname;
  const notify = useNotice();
  const mounted = useRef(false);
  const [saved, setSaved] = useState<{
    action: LifecycleIntent["action"];
    code: string;
    pathname?: string;
  }>();
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // A tab denial remounts the read view. Wait for access before announcing the write.
  useLayoutEffect(() => {
    if (!saved) return;
    if (rechecking && !api.missingProfile) return;
    setSaved(undefined);
    if (api.missingProfile && (saved.action !== "delete" || api.restore)) return;
    if (router?.parseLocation(router.history.location).pathname !== saved.pathname) return;
    const { action } = saved;
    notify(success(saved.code)[action]);
    onSaved(action);
  }, [saved, rechecking, router, notify, onSaved, api.missingProfile, api.restore]);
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
  const focusId = useRef<string | null>(null);
  const review = useRef<symbol | null>(null);
  const close = useCallback(() => {
    review.current = null;
    focusId.current = null;
    setSelected(undefined);
  }, []);
  useLayoutEffect(() => {
    if (api.missingProfile) close();
  }, [api.missingProfile, close]);
  const resetRead = useCallback(
    (rows?: (Detail | Summary)[]) => {
      if (!selected || selected.rejected) return;
      if (pending) {
        if (id && !rows) setSelected(undefined);
        return;
      }
      const row = rows?.find((item) => item.id === selected.option.customer.id);
      if (row && lifecycleVersion(row) === selected.sourceVersion) return;
      // Drop a stale pre-write dialog, but not its outstanding access check.
      focusId.current = selected.option.customer.id;
      setSelected(undefined);
    },
    [selected, pending, id],
  );
  async function preview(intent: LifecycleIntent) {
    const ticket = Symbol();
    review.current = ticket;
    try {
      return await api.preview(intent);
    } catch (error) {
      if (
        error instanceof Error &&
        !allowRefresh(error) &&
        review.current === ticket &&
        mounted.current &&
        router?.parseLocation(router.history.location).pathname === pathname
      )
        api.denyAccess(error, intent.id);
      throw error;
    } finally {
      if (review.current === ticket) review.current = null;
    }
  }
  function begin(command: Command<LifecycleIntent>, code: string, retry: boolean) {
    const previous = client.getQueryData<Recovery>(key);
    if (retry ? !previous || previous.busy || previous.command.key !== command.key : !!previous)
      return false;
    if (current?.recovery) setSelected(current);
    // Keep the exact command only in this login's memory, even while off-route.
    if (!previous) retainRecovery(client, key, api.availability);
    client.setQueryData<Recovery>(key, { command, code, busy: true });
    return true;
  }
  // Deletion can hide the profile before the POST resolves. Keep only its correlation key.
  const missingDelete = useRef<string | null>(null);
  function denyRead(error: Error) {
    const live = client.getQueryData<Recovery>(key);
    if (
      missingCustomer(error) &&
      !api.restore &&
      live?.busy &&
      live.command.intent.action === "delete" &&
      live.command.intent.id === id?.toLowerCase()
    ) {
      missingDelete.current = live.command.key;
    }
    api.denyAccess(error, id);
  }
  function settle(command: Command<LifecycleIntent>, result: string | Error, retry = false) {
    const error = result instanceof Error ? result : undefined;
    const live = client.getQueryData<Recovery>(key);
    const currentPage =
      mounted.current && router?.parseLocation(router.history.location).pathname === pathname;
    const removedDelete = !live && currentPage && missingDelete.current === command.key;
    if (removedDelete) missingDelete.current = null;
    else if (!live || live.command.key !== command.key || !live.busy) return;
    const queryKey = customerKeys(api.scope!);
    if (error && !allowRefresh(error)) {
      api.denyAccess(error, command.intent.id);
      return;
    }
    if (removedDelete && error) return;
    if (error && !definitiveFailure(error, retry)) {
      client.setQueryData(key, { ...live, busy: false });
      return "uncertain";
    }
    client.removeQueries({ queryKey: key });
    if (!error && command.intent.action === "delete" && !api.restore)
      removeListRow(client, api.scope!, command.intent.id.toLowerCase());
    // A background editor read can replace a dirty form with an error.
    const predicate = (query: Query) => query.queryKey.at(-1) !== "edit";
    if (!error)
      void client.invalidateQueries({
        queryKey: ["bibi-admin", "erp"],
        predicate,
        refetchType: "none",
      });
    if (currentPage) {
      if (error instanceof AdminHttpError && current) {
        setSelected({ ...current, recovery: undefined, rejected: error });
      } else if (typeof result === "string") {
        close();
        setSaved({ action: command.intent.action, code: result, pathname });
      }
      return;
    }
    void client.cancelQueries({ queryKey, predicate });
    void client.invalidateQueries({ queryKey, predicate });
  }
  return {
    close,
    active: !!current,
    denyRead,
    resetRead,
    menu: {
      api,
      onDenied: api.denyAccess,
      refresh,
      disabled: !!pending || !!selected,
      focusId,
      select: (selection: Selection) => {
        review.current = null;
        focusId.current = null;
        setSelected(selection);
      },
    },
    dialog: current && {
      ...current,
      api,
      preview,
      refresh,
      begin,
      settle,
      close,
    },
  };
}

export const transitions: Record<Detail["state"], LifecycleIntent["action"][]> = {
  active: ["deactivate"],
  inactive: ["activate"],
  deleted: ["restore"],
};
