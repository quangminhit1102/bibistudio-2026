import { Plus } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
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
  useCustomerApi,
  useCustomerActions,
  type Filter,
  type Position,
  type Summary,
} from "./api";
import { CustomerActions, CustomerConfirmation } from "./Actions";
import "../workspace.css";

const defaults: Filter = { q: "", row: 0, source: "all", status: "active" };
const pageSize = 50;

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
  const { create, restore, getCustomers } = api;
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
            expanded,
            focused: focused.current,
            top: region?.scrollTop ?? 0,
            left: region?.scrollLeft ?? 0,
            windowY: window.scrollY,
          },
      );
    };
  }, [client, scope, filter, expanded, saved, pending, result.isSuccess]);

  const filtered =
    filter.q || filter.status !== defaults.status || filter.source !== defaults.source;
  return (
    <section className="erp-panel erp-customers">
      <PageTitle
        title="Khách hàng"
        actions={
          create && (
            <Link className="a-btn a-btn-primary a-btn-md" to="/admin/erp/customers/new">
              <Plus size={16} aria-hidden /> Thêm khách hàng
            </Link>
          )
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
            Bộ lọc
          </Button>
          <div id="customer-filters" className="erp-tools" data-expanded={expanded}>
            <select
              aria-label="Nguồn"
              value={filter.source}
              onChange={(e) =>
                change({ ...filter, q, source: e.target.value as Filter["source"], row: 0 })
              }
            >
              <option value="all">Mọi nguồn ERP</option>
              <option value="erp_native">ERP tạo mới</option>
              <option value="excel_import">Excel đã nhập</option>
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
              {restore && <option value="deleted">Đã xóa</option>}
              <option value="all">Tất cả</option>
            </select>
            <Button onClick={reset}>Đặt lại</Button>
          </div>
          <Button type="submit" variant="primary">
            Tìm kiếm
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
          <>
            <div
              className="erp-scroll"
              role="region"
              aria-label="Danh sách khách hàng"
              ref={container}
            >
              <table>
                <thead>
                  <tr>
                    {[
                      "Mã",
                      "Tên và nguồn",
                      "Điện thoại",
                      "Địa chỉ",
                      "VAT",
                      "Trạng thái",
                      "Thao tác",
                    ].map((h) => (
                      <th key={h} scope="col">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.data.customers.map((customer) => (
                    <CustomerRow
                      key={customer.id}
                      customer={customer}
                      actions={<CustomerActions customer={customer} {...actions.menu} />}
                      onFocus={() => {
                        focused.current = customer.id;
                      }}
                    />
                  ))}
                </tbody>
              </table>
            </div>
            <div className="erp-tools">
              <Button
                disabled={!filter.row}
                onClick={() => change({ ...filter, row: filter.row - pageSize })}
              >
                Trước
              </Button>
              Trang {filter.row / pageSize + 1}
              <Button
                disabled={!result.data.moreCustomers || result.isFetching}
                onClick={() => change({ ...filter, row: filter.row + pageSize })}
              >
                Tiếp theo
              </Button>
            </div>
          </>
        ) : filter.row ? (
          <Skeleton />
        ) : filtered ? (
          <EmptyState
            title="Không tìm thấy khách phù hợp"
            description="Thử đổi từ khóa hoặc bộ lọc."
            action={<Button onClick={reset}>Xóa bộ lọc</Button>}
          />
        ) : (
          <EmptyState title="Chưa có khách hàng" description="Chưa có khách hàng đang hoạt động." />
        )}
      </Card>
    </section>
  );
}

function CustomerRow({
  customer: c,
  onFocus,
  actions,
}: {
  actions: React.ReactNode;
  customer: Summary;
  onFocus: () => void;
}) {
  const [label, tone] = states[c.state];
  const router = useRouter({ warn: false });
  const link = (text: string) =>
    router ? (
      <Link to="/admin/erp/customers/$id" params={{ id: c.id }} onClick={onFocus}>
        {text}
      </Link>
    ) : (
      text
    );
  return (
    <tr tabIndex={0} onFocus={onFocus} data-id={c.id}>
      <th scope="row">{link(c.code)}</th>
      <td>
        <strong>{link(c.name)}</strong>
        <small>{c.source === "erp_native" ? "ERP tạo mới" : "Excel đã nhập"}</small>
      </td>
      <td>{c.phone || "—"}</td>
      <td>{c.address || "—"}</td>
      <td>
        <span className="erp-mobile-label">VAT: </span>
        {c.vat ? "8%" : "Không"}
      </td>
      <td>
        <Badge tone={tone}>{label}</Badge>
      </td>
      <td>{actions}</td>
    </tr>
  );
}
