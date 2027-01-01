import { SheetImport } from "../sheet-import";
import { useState, useEffect, useRef } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import {
  Search,
  Table2,
  Users,
  Package,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  CheckCheck,
  ListX,
  Download,
  History,
  RefreshCw,
} from "lucide-react";
import { useAdmin } from "../../services/context";
import { canCode } from "../../accounts/permissions";
import { Button, ErrorState, Skeleton } from "../../shared/ui/primitives";
import { allowRefresh, lookupError } from "../../../../lib/admin-http";
import { type Result, type Edit, customerLabel, sku } from "./model";
import { PriceHistory } from "./history";
import { usePriceDraft } from "./draft";
import { Grid } from "./grid";
import { exportPrices } from "./export";
import "../workspace.css";
import "./pricing.css";

export function Prices() {
  const { session, http } = useAdmin();

  const denied =
    !http ||
    session?.kind !== "http" ||
    !["pricing.view", "sales_items.view", "customers.view"].every((code) => canCode(session, code));
  if (denied) return <p role="alert">Bạn không có quyền xem bảng giá.</p>;
  return (
    <Workspace
      key={JSON.stringify([
        session.userId,
        session.principal.revision,
        session.principal.permissions,
        session.principal.fullAccess,
      ])}
    />
  );
}

const kinds = { individual: "Cá nhân", company: "Công ty", bookstore: "Nhà sách" };
const tabs = ["Dạng lưới (Sản phẩm × Khách)", "Theo khách hàng", "Theo sản phẩm"];
function Workspace() {
  const { session, http } = useAdmin();

  const [filters, set] = useState({
    row: 0,
    column: 0,
    q: "",
    customer: "",
    kind: "",
    size: "50",
    sort: "name",
    desc: false,
  });
  const [view, switchTo] = useState(0);
  const [only, toggleOnly] = useState(false);
  const [hidden, hide] = useState<string[]>([]);
  const [client, choose] = useState("");
  const [product, pick] = useState("");

  const [history, show] = useState<Edit | "all">();
  const canHistory = canCode(session, "pricing.history");
  const [exporting, busy] = useState(false);
  const [error, fail] = useState("");
  const { row, column, desc, ...search } = filters;
  const params = new URLSearchParams({
    ...search,
    ...(only && view === 1 ? { only: client || "first" } : {}),
    ...(view === 1
      ? { focus: "customer", ...(client ? { selected: client } : {}) }
      : view === 2
        ? { focus: "item", ...(product ? { selected: product } : {}) }
        : {}),
    row: String(row),
    column: String(view === 0 ? column : 0),
    ...(desc ? { desc: "1" } : {}),
  });
  const data = useInfiniteQuery({
    queryKey: [
      "bibi-admin",
      "erp",
      session?.userId,
      session?.kind === "http" ? session.principal.revision : null,
      "prices",
      params.toString(),
    ],
    initialPageParam: { offset: 0, id: "" },
    queryFn: ({ signal, pageParam }) => {
      const next = new URLSearchParams(params);
      if (pageParam.offset) {
        next.set(view === 2 ? "column" : "row", String(pageParam.offset));
        if (pageParam.id) next.set("selected", pageParam.id);
      }
      return http!.request<Result>("/api/erp/prices?" + next, {
        signal,
        retryOnUnauthorized: false,
      });
    },
    getNextPageParam: (last, _pages, prev) => {
      if (view === 2)
        return last.moreCustomers && last.items.length
          ? { offset: prev.offset + last.customers.length, id: last.items[0].id }
          : undefined;
      return last.moreItems
        ? {
            offset: prev.offset + last.items.length,
            id: view === 1 ? (last.customers[0]?.id ?? "") : "",
          }
        : undefined;
    },
    retry: false,
    gcTime: 0,
  });
  const draft = usePriceDraft(
    !data.isPending && canCode(session, "pricing.update") && allowRefresh(data.error),
  );
  const pages = data.data?.pages ?? [];
  const first = pages[0];
  const items = view === 2 ? (first?.items ?? []) : pages.flatMap((p) => p.items);
  const customers = view === 2 ? pages.flatMap((p) => p.customers) : (first?.customers ?? []);
  const cells = pages.flatMap((p) => p.cells ?? []);
  const choices = first?.choices;
  const customerCount = first?.customerCount ?? customers.length;
  const activeClient = customers[0],
    activeItem = items[0];
  const container = useRef<HTMLElement>(null);
  const { hasNextPage, isFetching, fetchNextPage, isError } = data;
  useEffect(() => {
    const root = container.current?.querySelector(".erp-scroll");
    const last = root?.querySelector("tbody tr:last-child");
    if (
      !root ||
      !last ||
      !hasNextPage ||
      isFetching ||
      isError ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) void fetchNextPage();
      },
      { root, rootMargin: "300px 0px" },
    );
    observer.observe(last);
    return () => observer.disconnect();
  }, [hasNextPage, isFetching, fetchNextPage, isError, items.length, customers.length]);
  function pager(count: number, step: number) {
    const offset = column;
    const last = Math.max(0, Math.ceil(count / step) - 1) * step;
    const go = (column: number) => set({ ...filters, column });
    return (
      <div className="erp-tools price-pager" role="group" aria-label="Phân trang khách hàng">
        <span>{count} khách hàng</span>
        {(last > 0 || offset > 0) && (
          <>
            <Button disabled={!offset} onClick={() => go(0)}>
              <ChevronsLeft size={16} /> Đầu
            </Button>
            <Button disabled={!offset} onClick={() => go(offset - step)}>
              <ChevronLeft size={16} /> Trước
            </Button>
            <span>
              {offset / step + 1} / {last / step + 1}
            </span>
            <Button disabled={offset >= last} onClick={() => go(offset + step)}>
              Sau <ChevronRight size={16} />
            </Button>
            <Button disabled={offset >= last} onClick={() => go(last)}>
              Cuối <ChevronsRight size={16} />
            </Button>
          </>
        )}
      </div>
    );
  }
  async function download() {
    busy(true);
    fail("");
    try {
      await exportPrices(
        (params) =>
          http!.request<Result>("/api/erp/prices?" + params, { retryOnUnauthorized: false }),
        [],
      );
    } catch {
      fail("Không xuất được bảng giá. Kiểm tra quyền và tải lại dữ liệu.");
    } finally {
      busy(false);
    }
  }
  return (
    <section ref={container} className="erp-panel erp-prices price-page">
      <header className="erp-tools">
        <h1>Bảng giá theo khách hàng</h1>

        {draft.enabled && !draft.locked && !data.error && (
          <SheetImport kind="prices" onPrices={draft.batch} onSuccess={() => void data.refetch()} />
        )}
        {canHistory && !data.error && (
          <>
            <Button variant="outline" onClick={() => show("all")}>
              <History size={16} /> Lịch sử thay đổi
            </Button>
          </>
        )}
        {canCode(session, "pricing.export") && !data.error && (
          <Button variant="outline" loading={exporting} onClick={download}>
            <Download size={16} />
            Xuất CSV
          </Button>
        )}
        <Button variant="outline" onClick={() => void data.refetch()}>
          <RefreshCw size={16} />
          Tải lại
        </Button>
      </header>
      <p>
        Giá mặc định và giá riêng cho khách hàng đang hoạt động. Giá mới không thay đổi phiếu đã
        lập.
      </p>
      <nav className="erp-tools" aria-label="Chế độ xem">
        {tabs.map((label, i) => (
          <Button
            key={label}
            aria-pressed={view === i}
            variant={view === i ? "primary" : "outline"}
            onClick={() => {
              switchTo(i);
              if (only) set({ ...filters, row: 0 });
            }}
          >
            {i === 0 ? <Table2 size={16} /> : i === 1 ? <Users size={16} /> : <Package size={16} />}{" "}
            {label}
          </Button>
        ))}
      </nav>
      <form
        className="erp-tools"
        onSubmit={(e) => {
          e.preventDefault();
          choose("");
          pick("");
          const f = new FormData(e.currentTarget);
          set({
            ...filters,
            row: 0,
            column: 0,
            q: String(f.get("q")).trim(),
            customer: String(f.get("customer")).trim(),
          });
        }}
      >
        <input
          name="q"
          autoComplete="off"
          maxLength={100}
          aria-label="Tìm sản phẩm"
          placeholder="Tìm sản phẩm / mã vạch…"
        />
        <input
          name="customer"
          aria-label="Tìm khách hàng"
          maxLength={100}
          placeholder="Tên hoặc mã khách"
        />
        <select
          aria-label="Loại khách"
          value={filters.kind}
          onChange={(e) => {
            choose("");
            set({ ...filters, kind: e.target.value, column: 0, row: 0 });
          }}
        >
          <option value="">Mọi loại khách</option>
          {Object.entries(kinds).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <Button type="submit">
          <Search size={16} /> Tìm kiếm
        </Button>
      </form>
      {error && <p role="alert">{error}</p>}
      {data.isPending ? (
        <Skeleton />
      ) : data.error ? (
        <ErrorState error={lookupError(data.error)} onRetry={() => void data.refetch()} />
      ) : (
        <>
          <div className="erp-tools">
            {view === 0 && (
              <details className="price-columns">
                <summary>Cột hiển thị</summary>
                <div>
                  <Button onClick={() => hide([])}>
                    <CheckCheck size={16} /> Chọn tất cả
                  </Button>
                  <Button onClick={() => hide([...hidden, ...customers.map((c) => c.id)])}>
                    <ListX size={16} /> Bỏ chọn trang này
                  </Button>
                  {customers.map((c) => (
                    <label key={c.id}>
                      <input
                        type="checkbox"
                        checked={!hidden.includes(c.id)}
                        onChange={(e) =>
                          hide(
                            e.target.checked
                              ? hidden.filter((id) => id !== c.id)
                              : [...hidden, c.id],
                          )
                        }
                      />
                      {customerLabel(c)}
                    </label>
                  ))}
                </div>
              </details>
            )}
            {view === 1 && (
              <>
                <select
                  aria-label="Khách hàng"
                  value={activeClient?.id ?? ""}
                  onChange={(e) => {
                    choose(e.target.value);
                    set({ ...filters, row: 0 });
                  }}
                >
                  {(choices ?? customers).map((c) => (
                    <option key={c.id} value={c.id}>
                      {customerLabel(c)}
                    </option>
                  ))}
                </select>
                <label>
                  <input
                    type="checkbox"
                    checked={only}
                    onChange={(e) => {
                      toggleOnly(e.target.checked);
                      set({ ...filters, row: 0 });
                    }}
                  />
                  Chỉ hiện giá riêng
                </label>
              </>
            )}
            {view === 2 && (
              <select
                aria-label="Sản phẩm"
                value={activeItem?.id ?? ""}
                onChange={(e) => pick(e.target.value)}
              >
                {(choices ?? items).map((i) => (
                  <option key={i.id} value={i.id}>
                    {sku({ ...i, barcode: i.barcode ?? null })}
                  </option>
                ))}
              </select>
            )}
            {view === 0 && pager(customerCount, 10)}
            {choices && choices.length > 1000 && (
              <small>Dùng tìm kiếm để thu hẹp danh sách lựa chọn.</small>
            )}
          </div>
          {!customers.length && <p>Không có khách hàng phù hợp.</p>}
          <Grid
            key={params.toString() + ":" + view}
            {...{ draft, cells, view, kinds }}
            items={view === 2 ? items.filter((i) => i === activeItem) : items}
            customers={customers.filter((c) =>
              view === 1 ? c === activeClient : view === 2 || !hidden.includes(c.id),
            )}
            only={only && view === 1}

            sort={(key) =>
              set({ ...filters, row: 0, sort: key, desc: filters.sort === key && !filters.desc })
            }
            order={filters.sort}
            desc={desc}
          />
          <small role="status">
            {view === 2
              ? `${customers.length} / ${customerCount} khách hàng`
              : `${items.length} / ${first?.itemCount ?? items.length} sản phẩm`}
            {data.isFetchingNextPage ? " · Đang tải…" : ""}
          </small>
          <p className="price-key">
            <span>Giá mặc định</span>
            <b>Giá riêng</b>
            <span>Đơn vị · VND (₫)</span>
            <span>X · Không bán</span>
          </p>
          {draft.enabled && (
            <p>
              Nhấp ô để sửa · Enter hoặc rời ô để lưu · Esc để hủy · X để ngừng bán · 0 để xóa giá
              riêng và dùng giá mặc định · Dán tối đa 50 ô.{" "}
            </p>
          )}
          {history && canHistory && (
            <PriceHistory
              edit={history === "all" ? undefined : history}
              close={() => show(undefined)}
            />
          )}
        </>
      )}
      {draft.panel}
    </section>
  );
}
