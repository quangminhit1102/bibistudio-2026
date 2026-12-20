import { useEffect, useId, useRef, useState } from "react";
import { useQuery, skipToken, useQueryClient } from "@tanstack/react-query";
import { useAdmin } from "../services/context";
import { canCode } from "../accounts/permissions";
import { Modal, ErrorState, Skeleton, Button } from "../shared/ui/primitives";
import { AdminHttpError, allowRefresh, lookupError } from "../../../lib/admin-http";
import "./workspace.css";

type Master = {
  id: string;
  name: string;
  code: string | null;
  active: number;
  deleted: string | null;
  archived?: string | null;
};
type Customer = Master & {
  address: string | null;
  phone: string | null;
  email: string | null;
  representative: string | null;
  vat: number;
};
type Item = Master & {
  barcode: string | null;
  unit: string | null;
  defaultPrice: string;
  defaultRevision: string;
};
type Cell = { itemId: string; customerId: string; price: string | null; generation: string };
type Entry = Pick<Item, "name" | "barcode" | "code"> & {
  created: string;
  skuCode: string | null;
  customerName: string | null;
  actor: string | null;
  reason: string;
  beforePrice: string | null;
  afterPrice: string | null;
};
type Result = {
  items: Item[];
  customers: Customer[];
  moreCustomers: boolean;
  moreItems: boolean;
  cells?: Cell[];
};
type Edit = { item: Item; customer?: Customer; cell?: Cell };
const titles = { items: "Sản phẩm", prices: "Bảng giá" };
export const Items = () => <Workspace page="items" />;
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
      page="prices"
    />
  );
}
function money(value: string | null) {
  if (value === null) return "Mặc định";
  if (!/^\d{1,14}(?:\.\d{1,4})?$/.test(value)) return "Không xác định";
  const [whole, part] = value.split(".");
  const fraction = part?.replace(/0+$/, "");
  return BigInt(whole).toLocaleString("vi-VN") + (fraction ? "," + fraction : "") + " ₫";
}
function state(m: Master) {
  return m.deleted ? "Đã xóa" : m.archived ? "Lưu trữ" : m.active ? "Hoạt động" : "Đã ẩn";
}
function Workspace({ page }: { page: keyof typeof titles }) {
  const { http, session } = useAdmin();
  const matrix = page === "prices";
  const [filters, set] = useState({ row: 0, column: 0, q: "", customer: "", status: "all" });

  const [browse, toggle] = useState(false);
  const [history, show] = useState<Edit>();
  const canHistory = matrix && canCode(session, "pricing.history");
  const browsing = canHistory && browse;
  const params = new URLSearchParams({
    ...filters,
    row: String(filters.row),
    column: String(filters.column),
  });
  const data = useQuery({
    queryKey: [
      "bibi-admin",
      "erp",
      session?.userId,
      session?.kind === "http" ? session.principal.revision : null,
      page,
      params.toString(),
    ],
    queryFn: ({ signal }) =>
      http!.request<Result>("/api/erp/" + page + "?" + params, {
        signal,
        retryOnUnauthorized: false,
      }),
    enabled: !!http,
    retry: false,
    gcTime: 0,
  });
  const { items = [], customers = [], cells = [] } = data.data ?? {};
  const cache = useQueryClient();
  useEffect(() => {
    if (matrix && !allowRefresh(data.error))
      cache.removeQueries({ queryKey: ["bibi-admin", "price-draft"] });
  }, [cache, matrix, data.error]);
  const draft = usePriceDraft(
    matrix && !data.isPending && canCode(session, "pricing.update") && allowRefresh(data.error),
  );
  const prices = new Map(cells.map((c) => [c.itemId + ":" + c.customerId, c]));
  function price(item: Item, customer?: Customer) {
    const cell = customer ? prices.get(item.id + ":" + customer.id) : undefined;
    const edit = { item, customer, cell };
    const pending = draft.find(edit);
    const source = cell?.price ? "Giá riêng" : "Mặc định";
    const label = money(cell?.price ?? item.defaultPrice);
    const content = (
      <>
        {customer && <span className="erp-price-customer">{customerLabel(customer)}</span>}
        {label}
        <small>
          {source}
          {pending ? " · Có nháp" : ""}
        </small>
      </>
    );
    return (
      <td key={customer?.id ?? "default"} className={cell?.price ? "erp-custom" : "erp-fallback"}>
        {browsing || draft.enabled ? (
          <button
            disabled={!browsing && (draft.locked || (!pending && draft.full))}
            aria-label={[
              browsing ? "Xem lịch sử " + sku(item) : sku(item),
              customerLabel(customer),
              source,
              label,
              pending ? "Có nháp" : "",
            ].join(" · ")}
            onClick={() => (browsing ? show(edit) : draft.select(edit))}
          >
            {content}
          </button>
        ) : (
          content
        )}
      </td>
    );
  }
  function pager(field: "row" | "column", more = false) {
    const offset = filters[field],
      step = field === "row" ? 50 : 10;
    if (!offset && !more) return null;
    return (
      <div
        className="erp-tools"
        role="group"
        aria-label={field === "column" ? "Phân trang khách hàng" : "Phân trang sản phẩm"}
      >
        <Button disabled={!offset} onClick={() => set({ ...filters, [field]: offset - step })}>
          Trước
        </Button>
        {field === "column" ? "Khách" : "Dòng"} từ {offset + 1}
        <Button disabled={!more} onClick={() => set({ ...filters, [field]: offset + step })}>
          Sau
        </Button>
      </div>
    );
  }
  const headers = matrix
    ? ["Sản phẩm", "Mặc định"]
    : ["Sản phẩm", "Mã SKU", "Mã vạch", "Đơn vị", "Giá mặc định", "Trạng thái"];
  return (
    <section className={matrix ? "erp-panel erp-prices" : "erp-panel"}>
      <div className="erp-tools">
        <h1>{titles[page]}</h1>
        {canHistory && !data.error && (
          <Button
            aria-pressed={browsing}
            variant={browsing ? "primary" : "outline"}
            onClick={() => toggle(!browse)}
          >
            Lịch sử thay đổi
          </Button>
        )}
        <Button onClick={() => void data.refetch()}>Tải lại</Button>
      </div>
      <p>
        {matrix
          ? "Chỉ hiển thị khách và sản phẩm đang hoạt động. Giá mới không thay đổi phiếu đã lập."
          : "Dữ liệu kinh doanh · Chỉ xem"}
      </p>
      {browsing && (
        <p role="status">
          Chọn một ô để xem lịch sử giá.{" "}
          <Button onClick={() => toggle(false)}>Thoát lịch sử</Button>
        </p>
      )}
      {matrix && draft.panel}
      <form
        className="erp-tools"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          set({
            row: 0,
            column: 0,
            q: String(form.get("q") ?? ""),
            customer: String(form.get("customer") ?? ""),
            status: String(form.get("status") ?? "all"),
          });
        }}
      >
        <input name="q" maxLength={100} aria-label="Từ khóa" placeholder="Tên, mã SKU, mã vạch" />
        {matrix ? (
          <input
            name="customer"
            aria-label="Khách hàng"
            maxLength={100}
            placeholder="Tên hoặc mã khách"
          />
        ) : (
          <select name="status" aria-label="Trạng thái">
            <option value="all">Mọi trạng thái</option>
            <option value="active">Hoạt động</option>
            <option value="hidden">Không hoạt động</option>
          </select>
        )}
        <Button type="submit">Tìm kiếm</Button>
      </form>
      {data.isPending ? (
        <Skeleton />
      ) : data.error ? (
        <ErrorState error={lookupError(data.error)} onRetry={() => void data.refetch()} />
      ) : (
        <>
          {matrix && pager("column", data.data.moreCustomers)}
          <div className="erp-scroll" role="region" tabIndex={0} aria-label={titles[page]}>
            <table>
              <thead>
                <tr>
                  {headers.map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                  {matrix &&
                    customers.map((c) => (
                      <th key={c.id}>
                        {c.code}
                        <small>{c.name}</small>
                      </th>
                    ))}
                </tr>
              </thead>
              <tbody>
                {items.map((i) => (
                  <tr key={i.id}>
                    <th>
                      {i.name}
                      <small>{i.barcode ?? i.code ?? "—"}</small>
                    </th>
                    {matrix ? (
                      <>
                        {price(i)}
                        {customers.map((c) => price(i, c))}
                      </>
                    ) : (
                      <>
                        <td>{i.code ?? "—"}</td>
                        <td>{i.barcode ?? "—"}</td>
                        <td>{i.unit ?? "—"}</td>
                        <td>{money(i.defaultPrice)}</td>
                        <td>{state(i)}</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!items.length && <p>Không có dữ liệu phù hợp.</p>}
          {matrix && !customers.length && <p>Không có khách hàng phù hợp.</p>}
          {pager("row", data.data.moreItems)}
          {history && browsing && <PriceHistory edit={history} close={() => show(undefined)} />}
        </>
      )}
    </section>
  );
}

function PriceHistory({ edit: { item, customer }, close }: { edit: Edit; close: () => void }) {
  const { http, session } = useAdmin();
  const [offset, page] = useState(0);
  const params = new URLSearchParams({
    itemId: item.id,
    ...(customer ? { customerId: customer.id } : {}),
    offset: String(offset),
  });
  const data = useQuery({
    queryKey: ["bibi-admin", "erp", session?.userId, "price-history", params.toString()],
    queryFn: ({ signal }) =>
      http!.request<{ history: Entry[]; more: boolean }>("/api/erp/prices/history?" + params, {
        signal,
        retryOnUnauthorized: false,
      }),
    retry: false,
    gcTime: 0,
  });
  return (
    <Modal
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
      className="erp-price-history"
      title="Lịch sử thay đổi"
      description={sku(item) + " · " + customerLabel(customer) + " · UTC"}
    >
      <div className="erp-price-log">
        {data.isPending ? (
          <Skeleton />
        ) : data.error ? (
          <ErrorState error={lookupError(data.error)} onRetry={() => void data.refetch()} />
        ) : (
          <>
            {data.data.history.length
              ? data.data.history.map((h, i) => (
                  <p key={i}>
                    {h.created} · {h.actor ?? "Không rõ người sửa"} · {h.name}{" "}
                    {h.barcode ?? h.skuCode} ·{" "}
                    {h.customerName
                      ? [h.code, h.customerName].filter(Boolean).join(" · ")
                      : "Giá mặc định"}
                    <br />
                    {money(h.beforePrice)} → {money(h.afterPrice)} · {h.reason}
                  </p>
                ))
              : "Chưa có thay đổi."}
            {(offset > 0 || data.data.more) && (
              <div className="erp-tools">
                <Button disabled={!offset} onClick={() => page(offset - 50)}>
                  Trước
                </Button>
                Trang {offset / 50 + 1}
                <Button disabled={!data.data.more} onClick={() => page(offset + 50)}>
                  Sau
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

type Draft = Edit & { price: string };
type Review = { rows: Draft[]; key: string; reason: string };
type Pending = Review & { busy: boolean };
const sku = (item: Item) => [item.name, item.barcode ?? item.code].filter(Boolean).join(" · ");
const customerLabel = (customer?: Customer) =>
  customer ? [customer.code, customer.name].filter(Boolean).join(" · ") : "Giá mặc định";
const same = (a: Edit, b: Edit) => a.item.id === b.item.id && a.customer?.id === b.customer?.id;
function body({ rows, key, reason }: Review) {
  const changes = rows.map(({ item, customer, cell, price }) => ({
    itemId: item.id,
    customerId: customer?.id ?? null,
    price,
    defaultRevision: Number(item.defaultRevision),
    generation: Number(cell?.generation ?? 0),
  }));
  return { key, reason, ...(changes.length === 1 ? changes[0] : { changes }) };
}

function usePriceDraft(enabled: boolean) {
  const { http, session } = useAdmin();
  const cache = useQueryClient();
  const principal = session?.kind === "http" ? session.principal : null;
  const queryKey = [
    "bibi-admin",
    "price-recovery",
    session?.userId,
    principal?.revision,
    principal?.permissions,
    principal?.fullAccess,
  ];
  // Keep a submitted command in this login's cache across route changes, never in local storage.
  const { data: pending } = useQuery<Pending | null>({
    queryKey,
    queryFn: skipToken,
    gcTime: Infinity,
  });
  const opener = useRef<HTMLElement | null>(null);
  const draftKey = ["bibi-admin", "price-draft", ...queryKey.slice(2)];
  type Staged = Pick<Review, "rows" | "reason">;
  const { data: staged } = useQuery<Staged | null>({
    queryKey: draftKey,
    queryFn: skipToken,
    gcTime: Infinity,
  });
  const { rows, reason } = staged ?? { rows: [], reason: "" };
  const stage = (next: Draft[], note = reason) =>
    cache.setQueryData(draftKey, next.length ? { rows: next, reason: note } : null);
  const removeButtons = useRef(new Map<Draft, HTMLButtonElement>());
  const [edit, select] = useState<Edit>();
  const [review, confirm] = useState<Review>();
  const [error, fail] = useState<Error>();
  const [saved, notify] = useState(0);
  const [collapsed, collapse] = useState(false);
  const current = pending ?? review;
  const find = (edit: Edit) => rows.find((row) => same(row, edit));
  const stale = error instanceof AdminHttpError && error.status === 409;
  function check(next: Draft[], note = reason) {
    if (!edit && document.activeElement instanceof HTMLElement)
      opener.current = document.activeElement;
    collapse(false);
    fail(undefined);
    confirm({ rows: next, reason: note.trim(), key: crypto.randomUUID() });
  }
  async function save(command: Review) {
    const live = () => cache.getQueryData<Pending | null>(queryKey);
    const previous = live();
    if (!enabled || previous?.busy || previous?.key !== pending?.key || stale) return;
    cache.setQueryData(queryKey, { ...command, busy: true });
    fail(undefined);
    try {
      const result = await http!.request<{ revision?: number; count?: number }>("/api/erp/prices", {
        method: "POST",
        body: body(command),
        retryOnUnauthorized: false,
      });
      const n = command.rows.length;
      const first = command.rows[0];
      const revision =
        Number(first.customer ? (first.cell?.generation ?? 0) : first.item.defaultRevision) + 1;
      if (!result || (n === 1 ? result.revision !== revision : result.count !== n))
        throw new Error("INVALID_RESPONSE");
      if (live()?.key !== command.key) return;
      cache.setQueryData(queryKey, null);
      confirm(undefined);
      stage([]);
      notify(n);
      void cache.invalidateQueries({ queryKey: ["bibi-admin", "erp"] });
    } catch (e) {
      if (live()?.key !== command.key) return;
      if (
        e instanceof AdminHttpError &&
        e.status < 500 &&
        ![408, 429].includes(e.status) &&
        (!previous || e.status === 409 || !allowRefresh(e))
      ) {
        collapse(false);
        cache.setQueryData(queryKey, null);
        if (!allowRefresh(e)) {
          stage([]);
          confirm(undefined);
          if (e.status !== 401) void cache.invalidateQueries({ queryKey: ["bibi-admin", "erp"] });
        } else {
          stage(command.rows, command.reason);
          confirm(command);
        }
        fail(e);
      } else {
        cache.setQueryData(queryKey, { ...command, busy: false });
      }
    }
  }
  const message = error && (
    <p role="alert">
      {stale
        ? error instanceof AdminHttpError && error.code.startsWith("OPERATION_")
          ? "Không thể xác minh kết quả. Kiểm tra lịch sử trước khi sửa tiếp."
          : "Dữ liệu đã thay đổi. Tải lại và kiểm tra các ô trước khi sửa tiếp."
        : lookupError(error, "Không thể lưu bảng giá. Kiểm tra dữ liệu và quyền truy cập.").message}
    </p>
  );
  const panel = enabled && (
    <>
      {!!saved && <p role="status">Đã lưu {saved} thay đổi giá.</p>}
      {!current && message}
      {pending && collapsed && (
        <Button onClick={() => collapse(false)}>Kiểm tra yêu cầu đang chờ</Button>
      )}
      {!current && rows.length > 0 && (
        <div className="erp-tools">
          <Button onClick={() => check(rows)}>Xem bản nháp ({rows.length}/50)</Button>
          <Button
            onClick={() => {
              stage([]);
              fail(undefined);
            }}
          >
            Bỏ bản nháp
          </Button>
        </div>
      )}
      {edit && (
        <PriceInput
          edit={edit}
          initial={find(edit)?.price}
          reason={reason}
          fallback={find({ item: edit.item })?.price ?? edit.item.defaultPrice}
          close={() => select(undefined)}
          apply={(price, review, note) => {
            const next = [...rows.filter((r) => !same(r, edit)), { ...edit, price }];
            stage(next, note);
            select(undefined);
            fail(undefined);
            if (review) check(next, note);
          }}
        />
      )}
      {current && !collapsed && (
        <Modal
          open
          returnFocus={opener}
          title="Xác nhận thay đổi"
          description="Lưu tất cả cùng lúc. Nếu một ô đã thay đổi, không ô nào được lưu."
          onOpenChange={(v) => {
            if (!v) {
              if (pending) collapse(true);
              else confirm(undefined);
            }
          }}
        >
          <div className="erp-panel erp-prices">
            {current.rows.map((row, index) => {
              const { item, customer, cell, price } = row;
              const fallback =
                current.rows.find((r) => r.item.id === item.id && !r.customer)?.price ??
                item.defaultPrice;
              return (
                <div key={item.id + ":" + customer?.id}>
                  <strong>
                    {sku(item)} · {customerLabel(customer)}
                  </strong>
                  <p>
                    {cell?.price ? "Giá riêng" : "Mặc định"}{" "}
                    {money(cell?.price ?? item.defaultPrice)} →{" "}
                    {customer && price !== "0" ? "Giá riêng" : "Mặc định"}{" "}
                    {money(price === "0" ? fallback : price)}
                  </p>
                  {!pending && (
                    <Button
                      aria-label={"Bỏ ô này · " + sku(item) + " · " + customerLabel(customer)}
                      ref={(node) => {
                        if (node) removeButtons.current.set(row, node);
                        else removeButtons.current.delete(row);
                      }}
                      onClick={() => {
                        const next = current.rows.filter((r) => r !== row);
                        stage(next, current.reason);
                        if (next.length) {
                          removeButtons.current
                            .get(next[Math.min(index, next.length - 1)])
                            ?.focus();
                          confirm({ ...current, rows: next, key: crypto.randomUUID() });
                        } else confirm(undefined);
                        fail(undefined);
                      }}
                    >
                      Bỏ ô này
                    </Button>
                  )}
                </div>
              );
            })}
            {pending ? (
              <p>Lý do: {pending.reason}</p>
            ) : (
              <Reason
                value={current.reason}
                onChange={(value) => {
                  stage(current.rows, value);
                  confirm({ ...current, reason: value });
                }}
              />
            )}
            {pending && !pending.busy && (
              <p role="alert">Chưa rõ kết quả. Thử lại cùng yêu cầu để tránh lưu trùng.</p>
            )}
            {message}
            <div className="erp-tools">
              {!pending && (
                <Button
                  onClick={() => {
                    confirm(undefined);
                    if (stale) void cache.invalidateQueries({ queryKey: ["bibi-admin", "erp"] });
                  }}
                >
                  {stale ? "Tải lại và giữ bản nháp" : "Tiếp tục sửa"}
                </Button>
              )}
              <Button
                variant="primary"
                disabled={!current.reason.trim() || stale}
                loading={pending?.busy}
                onClick={() => void save({ ...current, reason: current.reason.trim() })}
              >
                {pending ? (pending.busy ? "Đang lưu…" : "Thử lại cùng yêu cầu") : "Lưu"}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
  return {
    find,
    enabled,
    full: rows.length >= 50,
    locked: !!pending,
    panel,
    select: (row: Edit) => {
      opener.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      notify(0);
      select(row);
      collapse(false);
    },
  };
}

function Reason({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const hint = useId();
  const invalid = value.length > 0 && !value.trim();
  return (
    <>
      <label>
        Lý do
        <input
          aria-describedby={hint}
          aria-invalid={invalid}
          maxLength={1000}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      </label>
      <small id={hint} role={invalid ? "alert" : undefined}>
        {invalid
          ? "Nhập lý do, không chỉ dùng khoảng trắng."
          : "Cần lý do chung cho tất cả các ô trước khi lưu."}
      </small>
    </>
  );
}

function PriceInput({
  edit: { item, customer, cell },
  initial,
  reason: initialReason,
  fallback,
  apply,
  close,
}: {
  edit: Edit;
  initial?: string;
  reason: string;
  fallback: string;
  apply: (price: string, review: boolean, reason: string) => void;
  close: () => void;
}) {
  const [reason, explain] = useState(initialReason);
  const hint = useId();
  const focus = useRef<HTMLInputElement>(null);
  const [value, set] = useState(initial ?? (cell?.price ?? item.defaultPrice).replace(/\.0+$/, ""));
  const price = value.replace(",", ".");
  const valid = /^(?:(?:0|[1-9]\d{0,8})(?:\.\d{1,4})?|1000000000(?:\.0{1,4})?)$/.test(price);
  const reset = /^0(?:\.0+)?$/.test(price);
  const allowed = valid && (!reset || !!cell?.price);
  return (
    <Modal
      open
      title={customer ? "Giá riêng" : "Giá mặc định"}
      initialFocus={focus}
      description={sku(item)}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <form
        className="erp-panel erp-prices"
        onSubmit={(event) => {
          event.preventDefault();
          if (allowed && reason.trim()) apply(reset ? "0" : price, true, reason);
        }}
      >
        <strong>
          {customer ? customerLabel(customer) : "Áp dụng cho mọi khách không có giá riêng"}
        </strong>
        <p>
          Hiện tại: {cell?.price ? "Giá riêng" : "Mặc định"} ·{" "}
          {money(cell?.price ?? item.defaultPrice)}
        </p>
        <label>
          Giá (₫)
          <input
            ref={focus}
            inputMode="decimal"
            value={value}
            aria-describedby={hint}
            aria-invalid={!allowed}
            onChange={(e) => set(e.target.value)}
          />
        </label>
        <p id={hint} role={allowed ? undefined : "alert"}>
          {!value
            ? "Nhập giá bán."
            : reset && !allowed
              ? customer
                ? "Ô này đã dùng giá mặc định. Nhập giá dương để đặt giá riêng."
                : "Giá mặc định phải lớn hơn 0."
              : "Nhập giá dương đến 1.000.000.000 ₫, tối đa 4 chữ số thập phân, không phân cách hàng nghìn."}
          {cell?.price ? " Nhập 0 để bỏ giá riêng." : ""}
        </p>
        {cell?.price && <Button onClick={() => set("0")}>Dùng mặc định · {money(fallback)}</Button>}
        <Reason value={reason} onChange={explain} />
        <div className="erp-tools">
          <Button onClick={close}>Hủy</Button>
          <Button disabled={!allowed} onClick={() => apply(reset ? "0" : price, false, reason)}>
            Thêm vào bản nháp
          </Button>
          <Button variant="primary" disabled={!allowed || !reason.trim()} type="submit">
            Xem và lưu
          </Button>
        </div>
      </form>
    </Modal>
  );
}
