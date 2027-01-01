import { GeneralVat } from "../GeneralVat";
import { DeleteTable, DeletionProvider } from "../Deletion";
import { PageCsv } from "../PageCsv";
import { SheetImport } from "../sheet-import";
import { createContext, useContext } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { Plus, ListFilter, Search, FilterX } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { RotateCcw } from "lucide-react";
import { Link, useRouter } from "@tanstack/react-router";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  PageTitle,
  Skeleton,
  useNotice,
} from "../../shared/ui/primitives";
import {
  allowRefresh,
  failure,
  lookupError,
  missingCustomer,
  removeListRow,
  customerKeys,
  states,
  customerVat,
  useCustomerApi,
  useCustomerActions,
  type Filter,
  type Position,
  type Summary,
} from "./api";
import { CustomerActions, CustomerConfirmation } from "./Actions";
import "../workspace.css";

const defaults: Filter = { q: "", row: 0, vat: "all", status: "active" };

export function CustomerList() {
  const api = useCustomerApi();
  if (api.denial) return <ErrorState error={api.denial} />;
  return api.scope ? <List key={api.scope} scope={api.scope} api={api} /> : null;
}

const initialPosition: Position = {
  filter: defaults,
  expanded: false,
  top: 0,
  left: 0,
  windowY: 0,
};

function List({ api, scope }: { scope: string; api: ReturnType<typeof useCustomerApi> }) {
  const { create, getCustomers } = api;
  const client = useQueryClient();
  const [readDenial, setReadDenial] = useState<{ error: Error; listOnly: boolean }>();
  const keys = customerKeys(scope);
  const [afterSave, setAfterSave] = useState(
    () => client.getQueryData([...keys, "listSaved"]) === true,
  );
  useLayoutEffect(() => {
    client.removeQueries({ queryKey: [...customerKeys(scope), "listSaved"] });
  }, [scope, client]);
  const { data: position } = useQuery<Position>({
    queryKey: [...keys, "position"],
    queryFn: skipToken,
    gcTime: Infinity,
    initialData: initialPosition,
  });
  const [saved, setSaved] = useState(position ?? initialPosition);
  const [filter, setFilter] = useState(saved.filter);
  const pageSize = Number(filter.limit ?? 50);
  const [columns, setColumns] = useState(saved.columns);
  const [draft, setDraft] = useState(filter.q);
  const [expanded, setExpanded] = useState(saved.expanded);
  const container = useRef<HTMLDivElement>(null);
  const focused = useRef(saved.focused);
  const returning = useRef(true);
  const q = draft.trim();
  const pending = q !== filter.q;
  function refresh() {
    void client.cancelQueries({ queryKey: [...keys, "list"] });
    void result.refetch();
  }
  const actions = useCustomerActions({
    api,
    refresh,
    onSaved: () => {
      setAfterSave(true);
      refresh();
    },
  });
  const result = useQuery({
    refetchOnReconnect: !actions.active,
    refetchOnWindowFocus: !actions.active,
    queryKey: [...keys, "list", filter],
    queryFn: ({ signal }) => getCustomers(filter, signal),
    enabled: (query) => !readDenial && !pending && allowRefresh(query.state.error),
    networkMode: "offlineFirst",
    retry: false,
    gcTime: 0,
  });
  const { close, resetRead } = actions;
  const { refetch } = result;
  useLayoutEffect(() => {
    if (result.data && !result.data.customers.some((row) => row.id === focused.current))
      focused.current = undefined;
  }, [result.data]);
  useLayoutEffect(() => {
    resetRead(result.error || pending ? undefined : result.data?.customers);
  }, [resetRead, result.error, result.data, pending]);
  const notify = useNotice();
  const missing = api.missing;
  useLayoutEffect(() => {
    if (!missing?.id) return;
    if (actions.dialog?.option.customer.id.toLowerCase() === missing.id) close();
    if (focused.current?.toLowerCase() === missing.id) focused.current = undefined;
    const queryKey = [...customerKeys(scope), "list", filter];
    removeListRow(client, scope, missing.id);
    const page = client.getQueryData<Awaited<ReturnType<typeof getCustomers>>>(queryKey);
    if (!page) {
      setReadDenial({ error: missing.error, listOnly: true });
      return;
    }
    if (page.moreCustomers && !pending) void refetch();
    notify(missing.error.message, "error");
  }, [missing, actions.dialog, close, client, scope, filter, notify, pending, refetch]);
  useLayoutEffect(() => {
    if (!result.error || allowRefresh(result.error)) return;
    const listOnly = missingCustomer(result.error);
    setReadDenial({ error: lookupError(result.error), listOnly });
    if (!listOnly) {
      returning.current = false;
      setSaved(initialPosition);
      setFilter(defaults);
      setDraft("");
      setExpanded(false);
      setAfterSave(false);
    }
    close();
    focused.current = undefined;
  }, [result.error, close]);
  useLayoutEffect(() => {
    if (readDenial)
      client.removeQueries({
        queryKey: readDenial.listOnly ? [...customerKeys(scope), "list"] : customerKeys(scope),
      });
  }, [client, scope, readDenial]);
  function change(next: Filter) {
    setAfterSave(false);
    setReadDenial(undefined);
    returning.current = false;
    focused.current = undefined;
    setFilter(next);
    setDraft(next.q);
  }
  function reset() {
    change(defaults);
  }
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => change({ ...filter, q, row: 0 }), 300);
    return () => clearTimeout(timer);
  }, [pending, q, filter]);

  useEffect(() => {
    if (pending || readDenial || !result.isSuccess || result.isFetching) return;
    // A save can start its refresh in a layout effect after this render.
    if (client.isFetching({ queryKey: [...customerKeys(scope), "list", filter] })) return;
    if (!result.data.customers.length && filter.row) {
      returning.current = false;
      focused.current = undefined;
      setFilter({ ...filter, row: filter.row - pageSize });
    } else setAfterSave(false);
  }, [
    client,
    scope,
    filter,
    pageSize,
    pending,
    readDenial,
    result.isSuccess,
    result.isFetching,
    result.data,
    result.dataUpdatedAt,
  ]);

  useLayoutEffect(() => {
    const region = container.current;
    if (region && returning.current) {
      returning.current = false;
      region.scrollTop = saved.top;
      region.scrollLeft = saved.left;
      if (saved.windowY) window.scrollTo(0, saved.windowY);
      const row = Array.from(region.querySelectorAll("tr")).find(
        (r) => saved.focused && r.dataset.id === saved.focused,
      );
      row?.focus({ preventScroll: true });
    }
    return () => {
      // Logout may already have cleared the provider's cache. Never recreate it.
      client.setQueryData<Position>(
        [...customerKeys(scope), "position"],
        (old) =>
          old && {
            filter,
            columns,
            expanded,
            focused: focused.current,
            top: region?.scrollTop ?? 0,
            left: region?.scrollLeft ?? 0,
            windowY: window.scrollY,
          },
      );
    };
  }, [client, scope, filter, columns, expanded, saved, pending, result.isSuccess]);

  const filtered = filter.q || filter.status !== defaults.status || filter.vat !== defaults.vat;
  return (
    <DeletionProvider
      onRemoved={(ids) => {
        if (ids.length) setAfterSave(true);
        for (const id of ids) removeListRow(client, scope, id.toLowerCase());
      }}
    >
      <section className="erp-panel erp-customers">
        <PageTitle
          title="Khách hàng"
          actions={
            <div className="a-actions">
              <GeneralVat />
              <SheetImport
                kind="customers"
                onSuccess={() => void client.invalidateQueries({ queryKey: keys })}
              />
              {create && (
                <Link className="a-btn a-btn-primary a-btn-md" to="/admin/erp/customers/new">
                  <Plus size={16} aria-hidden /> Thêm khách hàng
                </Link>
              )}
            </div>
          }
        />
        {actions.dialog && !readDenial && allowRefresh(result.error) && (
          <CustomerConfirmation {...actions.dialog} />
        )}
        <Card>
          <form
            className="erp-tools"
            onSubmit={(e) => {
              e.preventDefault();
              change({ ...filter, q, row: 0 });
            }}
          >
            <input
              type="search"
              aria-label="Từ khóa"
              placeholder="Mã, tên, điện thoại hoặc địa chỉ"
              maxLength={100}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <Button
              className="erp-toggle"
              aria-expanded={expanded}
              aria-controls="customer-filters"
              onClick={() => setExpanded(!expanded)}
            >
              <ListFilter size={16} /> Bộ lọc
            </Button>
            <div id="customer-filters" className="erp-tools" data-expanded={expanded}>
              <select
                aria-label="Lọc VAT"
                value={filter.vat}
                onChange={(e) =>
                  change({ ...filter, q, vat: e.target.value as Filter["vat"], row: 0 })
                }
              >
                <option value="all">Tất cả VAT</option>
                <option value="yes">Có VAT</option>
                <option value="no">Không VAT</option>
              </select>
              <select
                aria-label="Trạng thái"
                value={filter.status}
                onChange={(e) =>
                  change({ ...filter, q, status: e.target.value as Filter["status"], row: 0 })
                }
              >
                <option value="active">Đang hoạt động</option>
                <option value="inactive">Đã ngừng</option>

                <option value="all">Tất cả</option>
              </select>
              <Button onClick={reset} title="Khôi phục bộ lọc">
                <RotateCcw size={15} aria-hidden />
                Đặt lại
              </Button>
            </div>
            <Button type="submit" variant="primary">
              <Search size={16} /> Tìm kiếm
            </Button>
          </form>
          {readDenial && !pending ? (
            <ErrorState error={readDenial.error} onRetry={() => setReadDenial(undefined)} />
          ) : pending || result.isPending ? (
            <Skeleton />
          ) : result.error ? (
            <ErrorState
              error={
                afterSave && allowRefresh(result.error)
                  ? new Error("Đã lưu, chưa tải được hồ sơ mới. " + failure(result.error).message)
                  : lookupError(result.error)
              }
              onRetry={() => void result.refetch()}
            />
          ) : result.data.customers.length ? (
            <MenuContext.Provider value={actions.menu}>
              <PageCsv<Summary>
                resource="customers"
                path={"customers?" + new URLSearchParams({ ...filter, row: String(filter.row) })}
                fields={{
                  Mã: (r) => r.code,
                  "Khách hàng": (r) => r.name,
                  "Điện thoại": (r) => r.phone,
                  "Địa chỉ": (r) => r.address,
                  Email: (r) => r.email,
                  VAT: (r) => customerVat(r),
                  "Trạng thái": (r) =>
                    ({ active: "Hoạt động", inactive: "Ngừng", deleted: "Đã xóa" })[r.state],
                }}
              />
              <DeleteTable<Summary>
                kind="customers"
                revision={(c) => c.revision}
                hideSearch
                pagingDisabled={result.isFetching}
                scrollRegion={{ ref: container, label: "Danh sách khách hàng" }}
                result={{
                  items: result.data.customers,
                  total:
                    result.data.total ??
                    filter.row +
                      (result.data.moreCustomers ? pageSize + 1 : result.data.customers.length),
                  page: filter.row / pageSize + 1,
                  pageSize,
                }}
                state={{
                  page: filter.row / pageSize + 1,
                  pageSize,
                  search: q,
                  filters: {},
                  columnVisibility: columns,
                  sort: filter.sort
                    ? { field: filter.sort, direction: filter.direction ?? "asc" }
                    : undefined,
                }}
                onStateChange={(next) => {
                  if (next.columnVisibility !== columns) {
                    setColumns(next.columnVisibility);
                    return;
                  }
                  change({
                    ...filter,
                    row: (next.page - 1) * next.pageSize,
                    limit: String(next.pageSize),
                    sort: next.sort?.field ?? "code",
                    direction: next.sort?.direction ?? "asc",
                  });
                }}
                rowProps={(c) => ({
                  tabIndex: 0,
                  "data-id": c.id,
                  onFocus: () => {
                    focused.current = c.id;
                  },
                })}
                columns={customerColumns}
              />
            </MenuContext.Provider>
          ) : filter.row ? (
            <Skeleton />
          ) : filtered ? (
            <EmptyState
              title="Không tìm thấy khách phù hợp"
              description="Thử đổi từ khóa hoặc bộ lọc."
              action={
                <Button onClick={reset}>
                  <FilterX size={16} /> Xóa bộ lọc
                </Button>
              }
            />
          ) : (
            <EmptyState
              title="Chưa có khách hàng"
              description="Chưa có khách hàng đang hoạt động."
            />
          )}
        </Card>
      </section>
    </DeletionProvider>
  );
}

function CustomerLink({ customer: c, name = false }: { customer: Summary; name?: boolean }) {
  const router = useRouter({ warn: false });
  const label = name ? (
    c.name
  ) : /^ERP-[a-f0-9]{8}-[a-f0-9-]{27}$/i.test(c.code) ? (
    <span title={c.code}>KH-{c.code.slice(4, 12).toUpperCase()}</span>
  ) : (
    c.code
  );
  return router ? (
    <Link
      to="/admin/erp/customers/$id"
      params={{ id: c.id }}
      onClick={(e) => e.currentTarget.closest("tr")?.focus({ preventScroll: true })}
    >
      {label}
    </Link>
  ) : (
    label
  );
}

const MenuContext = createContext<ReturnType<typeof useCustomerActions>["menu"] | null>(null);
const customerColumns: ColumnDef<Summary, unknown>[] = [
  {
    accessorKey: "code",
    header: "Mã",
    enableHiding: false,
    cell: ({ row }) => <CustomerLink customer={row.original} />,
  },
  {
    accessorKey: "name",
    header: "Tên khách hàng",
    size: 210,
    enableHiding: false,
    cell: ({ row }) => (
      <strong>
        <CustomerLink customer={row.original} name />
      </strong>
    ),
  },
  { accessorKey: "phone", header: "Điện thoại", cell: ({ row }) => row.original.phone || "-" },
  { accessorKey: "address", header: "Địa chỉ", cell: ({ row }) => row.original.address || "-" },
  { accessorKey: "email", header: "Email", cell: ({ row }) => row.original.email || "-" },
  {
    accessorKey: "vat",
    header: "VAT",
    cell: ({ row }) => (
      <>
        <span className="erp-mobile-label">VAT: </span>
        {customerVat(row.original)}
      </>
    ),
  },
  {
    id: "billing",
    header: "Hóa đơn",
    enableSorting: false,
    cell: ({ row }) =>
      row.original.invoiceComplete ? (
        <Badge tone="success">Đủ 4 mục</Badge>
      ) : row.original.vat ? (
        <Badge tone="warning">Thiếu thông tin</Badge>
      ) : (
        "—"
      ),
  },
  {
    accessorKey: "state",
    header: "Trạng thái",
    cell: ({ row }) => {
      const [label, tone] = states[row.original.state];
      return <Badge tone={tone}>{label}</Badge>;
    },
  },
  {
    id: "actions",
    header: "Thao tác",
    enableHiding: false,
    cell: function ActionCell({ row }) {
      return <CustomerActions customer={row.original} {...useContext(MenuContext)!} />;
    },
  },
];
