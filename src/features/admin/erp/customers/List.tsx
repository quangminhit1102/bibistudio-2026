import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AdminHttpError } from "@/lib/admin-http";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  PageTitle,
  Skeleton,
} from "../../shared/ui/primitives";
import { customerKeys, useCustomerApi, type Filter, type Summary } from "./api";
import "../workspace.css";

const defaults: Filter = { q: "", row: 0, source: "all", status: "active" };
const states = {
  active: ["Đang hoạt động", "success"],
  inactive: ["Đã ngừng", "warning"],
  deleted: ["Đã xóa", "error"],
} as const;
const pageSize = 50;

function allowRefresh({ state }: { state: { error: Error | null } }) {
  const { error } = state;
  return !(error instanceof AdminHttpError && [401, 403, 404].includes(error.status));
}

function lookupError(error: Error) {
  if (!(error instanceof AdminHttpError))
    return new Error("Không thể kết nối máy chủ. Mã tra cứu: NETWORK_ERROR");
  const message = error.status >= 500 ? "Dịch vụ tạm thời không khả dụng." : error.message;
  const code =
    typeof error.code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)
      ? error.code
      : `HTTP_${error.status}`;
  return new Error(`${message} Mã tra cứu: ${code}`);
}

export function CustomerList() {
  const { scope, restore, getCustomers } = useCustomerApi();
  return scope ? (
    <List key={scope} scope={scope} restore={restore} getCustomers={getCustomers} />
  ) : null;
}

type Position = {
  filter: Filter;
  expanded: boolean;
  focused?: string;
  top: number;
  left: number;
  windowY: number;
};

const initialPosition: Position = {
  filter: defaults,
  expanded: false,
  top: 0,
  left: 0,
  windowY: 0,
};

function List({
  scope,
  restore,
  getCustomers,
}: {
  scope: string;
  restore: boolean;
  getCustomers: ReturnType<typeof useCustomerApi>["getCustomers"];
}) {
  const client = useQueryClient();
  const keys = customerKeys(scope);
  const { data: position } = useQuery<Position>({
    queryKey: [...keys, "position"],
    queryFn: skipToken,
    gcTime: Infinity,
    initialData: initialPosition,
  });
  const [saved] = useState(position ?? initialPosition);
  const [filter, setFilter] = useState(saved.filter);
  const [draft, setDraft] = useState(filter.q);
  const [expanded, setExpanded] = useState(saved.expanded);
  const container = useRef<HTMLDivElement>(null);
  const focused = useRef(saved.focused);
  const returning = useRef(true);
  const q = draft.trim();
  const pending = q !== filter.q;
  const result = useQuery({
    queryKey: [...keys, "list", filter],
    queryFn: ({ signal }) => getCustomers(filter, signal),
    enabled: !pending,
    networkMode: "offlineFirst",
    retry: false,
    refetchOnWindowFocus: allowRefresh,
    refetchOnReconnect: allowRefresh,
    gcTime: 0,
  });
  function change(next: Filter) {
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
    if (!pending && result.isSuccess && !result.data.customers.length && filter.row) {
      change({ ...filter, row: filter.row - pageSize });
    }
  }, [filter, pending, result.isSuccess, result.data]);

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
      <PageTitle title="Khách hàng" />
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
        {pending || result.isPending ? (
          <Skeleton />
        ) : result.error ? (
          <ErrorState error={lookupError(result.error)} onRetry={() => void result.refetch()} />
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
                    {["Mã", "Tên và nguồn", "Điện thoại", "Địa chỉ", "VAT", "Trạng thái"].map(
                      (h) => (
                        <th key={h} scope="col">
                          {h}
                        </th>
                      ),
                    )}
                  </tr>
                </thead>
                <tbody>
                  {result.data.customers.map((customer) => (
                    <CustomerRow
                      key={customer.id}
                      customer={customer}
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
                disabled={!result.data.moreCustomers}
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

function CustomerRow({ customer: c, onFocus }: { customer: Summary; onFocus: () => void }) {
  const [label, tone] = states[c.state];
  return (
    <tr tabIndex={0} onFocus={onFocus} data-id={c.id}>
      <th scope="row">{c.code}</th>
      <td>
        <strong>{c.name}</strong>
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
    </tr>
  );
}
