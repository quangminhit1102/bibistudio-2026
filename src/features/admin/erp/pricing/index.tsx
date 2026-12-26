import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, History, RefreshCw } from "lucide-react";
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
  const cache = useQueryClient();
  const denied =
    !http ||
    session?.kind !== "http" ||
    !["pricing.view", "sales_items.view", "customers.view"].every((code) => canCode(session, code));
  const noWrite = denied || !canCode(session, "pricing.update");
  useEffect(() => {
    if (noWrite) cache.removeQueries({ queryKey: ["bibi-admin", "price-draft"] });
  }, [cache, noWrite]);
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
  const cache = useQueryClient();
  const [filters, set] = useState({
    row: 0,
    column: 0,
    q: "",
    customer: "",
    kind: "",
    size: "20",
    sort: "name",
    desc: false,
  });
  const [view, switchTo] = useState(0);
  const [only, toggleOnly] = useState(false);
  const [hidden, hide] = useState<string[]>([]);
  const [client, choose] = useState("");
  const [product, pick] = useState("");
  const [browse, toggle] = useState(false);
  const [history, show] = useState<Edit | "all">();
  const canHistory = canCode(session, "pricing.history");
  const [exporting, busy] = useState(false);
  const [error, fail] = useState("");
  const { row, column, desc, ...search } = filters;
  const params = new URLSearchParams({
    ...search,
    ...(only && view === 1 ? { only: client || "first" } : {}),
    row: String(row),
    column: String(column),
    ...(desc ? { desc: "1" } : {}),
  });
  const data = useQuery({
    queryKey: [
      "bibi-admin",
      "erp",
      session?.userId,
      session?.kind === "http" ? session.principal.revision : null,
      "prices",
      params.toString(),
    ],
    queryFn: ({ signal }) =>
      http!.request<Result>("/api/erp/prices?" + params, { signal, retryOnUnauthorized: false }),
    retry: false,
    gcTime: 0,
  });
  useEffect(() => {
    if (!allowRefresh(data.error)) cache.removeQueries({ queryKey: ["bibi-admin", "price-draft"] });
  }, [cache, data.error]);
  const draft = usePriceDraft(
    !data.isPending && canCode(session, "pricing.update") && allowRefresh(data.error),
  );
  const {
    items = [],
    customers = [],
    cells = [],
    itemCount = items.length,
    customerCount = customers.length,
  } = data.data ?? {};
  const activeClient = customers.find((c) => c.id === client) ?? customers[0];
  const activeItem = items.find((i) => i.id === product) ?? items[0];
  function pager(field: "row" | "column", count: number, step: number) {
    const offset = filters[field];
    const last = Math.max(0, Math.ceil(count / step) - 1) * step;
    const go = (n: number) =>
      set({
        ...filters,
        ...(field === "column" && only && view === 1 ? { row: 0 } : {}),
        [field]: n,
      });
    return (
      <div
        className="erp-tools"
        role="group"
        aria-label={field === "row" ? "Phân trang sản phẩm" : "Phân trang khách hàng"}
      >
        <span>
          {count} {field === "row" ? "sản phẩm" : "khách hàng"}
        </span>
        {field === "row" && (
          <select
            aria-label="Số dòng"
            value={filters.size}
            onChange={(e) => set({ ...filters, row: 0, size: e.target.value })}
          >
            {[10, 20, 50].map((n) => (
              <option key={n} value={n}>
                {n} dòng
              </option>
            ))}
          </select>
        )}
        {(last > 0 || offset > 0) && (
          <>
            <Button disabled={!offset} onClick={() => go(0)}>
              Đầu
            </Button>
            <Button disabled={!offset} onClick={() => go(offset - step)}>
              Trước
            </Button>
            <span>
              {offset / step + 1} / {last / step + 1}
            </span>
            <Button disabled={offset >= last} onClick={() => go(offset + step)}>
              Sau
            </Button>
            <Button disabled={offset >= last} onClick={() => go(last)}>
              Cuối
            </Button>
          </>
        )}
      </div>
    );
  }
  async function download() {
    if (
      draft.rows.length &&
      !window.confirm("CSV toàn bảng sẽ bao gồm cả bản nháp chưa lưu. Tiếp tục?")
    )
      return;
    busy(true);
    fail("");
    try {
      await exportPrices(
        (params) =>
          http!.request<Result>("/api/erp/prices?" + params, { retryOnUnauthorized: false }),
        draft.rows,
      );
    } catch {
      fail("Không xuất được bảng giá. Kiểm tra quyền và tải lại dữ liệu.");
    } finally {
      busy(false);
    }
  }
  return (
    <section className="erp-panel erp-prices price-page">
      <header className="erp-tools">
        <h1>Bảng giá theo khách hàng</h1>
        <span>Đơn vị · VND (₫)</span>
        {canHistory && !data.error && (
          <>
            <Button variant="outline" aria-pressed={browse} onClick={() => toggle(!browse)}>
              <History size={16} />
              Lịch sử từng ô
            </Button>
            <Button variant="outline" onClick={() => show("all")}>
              Lịch sử thay đổi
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
            {label}
          </Button>
        ))}
      </nav>
      <form
        className="erp-tools"
        onSubmit={(e) => {
          e.preventDefault();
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
          onChange={(e) => set({ ...filters, kind: e.target.value, column: 0, row: 0 })}
        >
          <option value="">Mọi loại khách</option>
          {Object.entries(kinds).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <Button type="submit">Tìm kiếm</Button>
      </form>
      {error && <p role="alert">{error}</p>}
      {browse && (
        <p role="status">
          Chọn một ô để xem lịch sử giá.{" "}
          <Button onClick={() => toggle(false)}>Thoát lịch sử</Button>
        </p>
      )}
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
                  <Button onClick={() => hide([])}>Chọn tất cả</Button>
                  <Button onClick={() => hide([...hidden, ...customers.map((c) => c.id)])}>
                    Bỏ chọn trang này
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
                  {customers.map((c) => (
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
                {items.map((i) => (
                  <option key={i.id} value={i.id}>
                    {sku(i)}
                  </option>
                ))}
              </select>
            )}
            {pager("column", customerCount, 10)}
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
            history={browse && canHistory ? show : undefined}
            sort={(key) =>
              set({ ...filters, row: 0, sort: key, desc: filters.sort === key && !filters.desc })
            }
            order={filters.sort}
            desc={desc}
          />
          {pager("row", itemCount, Number(filters.size))}
          <p className="price-key">
            <span>Giá mặc định</span>
            <b>Giá riêng</b>
            <span>Đã sửa, chưa lưu</span>
            <span>X · Không bán</span>
          </p>
          {draft.enabled && (
            <p>
              Chọn ô rồi nhấn Enter, nhấp đúp hoặc gõ số. Tab / mũi tên để di chuyển · Delete / 0:
              về mặc định · Ctrl+V: dán từ Excel · Ctrl+Z / Ctrl+Y: hoàn tác / làm lại. Tối đa 50 ô
              mỗi lần lưu.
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
