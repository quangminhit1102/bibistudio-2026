import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAdmin } from "../services/context";
import { canCode } from "../accounts/permissions";
import { Modal, ErrorState, Skeleton, Button } from "../shared/ui/primitives";
import { AdminHttpError } from "../../../lib/admin-http";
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
  history?: Entry[];
};
type Edit = { item: Item; customer?: Customer; cell?: Cell };
const titles = { customers: "Khách hàng", items: "Sản phẩm", prices: "Bảng giá" };
export const Customers = () => <Workspace page="customers" />;
export const Items = () => <Workspace page="items" />;
export const Prices = () => <Workspace page="prices" />;
function money(value: string | null) {
  if (value === null) return "Mặc định";
  const [whole, part] = value.split(".");
  const fraction = part?.replace(/0+$/, "");
  return BigInt(whole).toLocaleString("vi-VN") + (fraction ? "," + fraction : "") + " ₫";
}
function state(m: Master) {
  return m.deleted ? "Đã xóa" : m.archived ? "Lưu trữ" : m.active ? "Hoạt động" : "Đã ẩn";
}
function Workspace({ page }: { page: keyof typeof titles }) {
  const { http, session } = useAdmin();
  const matrix = page === "prices",
    clients = page === "customers";
  const [filters, set] = useState({ row: 0, column: 0, q: "", customer: "", status: "all" });
  const [edit, select] = useState<Edit>();
  const [history, show] = useState(false);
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
    queryFn: ({ signal }) => http!.request<Result>("/api/erp/" + page + "?" + params, { signal }),
    enabled: !!http,
    retry: false,
    gcTime: 0,
  });
  const { items = [], customers = [], cells = [] } = data.data ?? {};
  const prices = new Map(cells.map((c) => [c.itemId + ":" + c.customerId, c]));
  function price(item: Item, customer?: Customer) {
    const cell = customer ? prices.get(item.id + ":" + customer.id) : undefined;
    const label = money(cell?.price ?? item.defaultPrice);
    return (
      <td key={customer?.id ?? "default"} className={cell?.price ? "erp-custom" : "erp-fallback"}>
        {canCode(session, "pricing.update") ? (
          <button onClick={() => select({ item, customer, cell })}>{label}</button>
        ) : (
          label
        )}
      </td>
    );
  }
  function pager(field: "row" | "column", more = false) {
    const offset = filters[field],
      step = field === "row" ? 50 : 10;
    if (!offset && !more) return null;
    return (
      <div className="erp-tools">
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
  const headers = clients
    ? ["Khách hàng", "Địa chỉ", "Liên hệ", "VAT", "Trạng thái"]
    : matrix
      ? ["Sản phẩm", "Mặc định"]
      : ["Sản phẩm", "Mã SKU", "Mã vạch", "Đơn vị", "Giá mặc định", "Trạng thái"];
  return (
    <section className="erp-panel">
      <div className="erp-tools">
        <h1>{titles[page]}</h1>
        {matrix && <Button onClick={() => show(true)}>Lịch sử thay đổi</Button>}
        <Button onClick={() => void data.refetch()}>Tải lại</Button>
      </div>
      <p>
        {matrix
          ? "Giá riêng màu xanh · Ô còn lại dùng giá mặc định. Chỉ hiển thị khách và sản phẩm đang hoạt động."
          : "Dữ liệu kinh doanh · Chỉ xem"}
      </p>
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
        <input
          name="q"
          maxLength={100}
          aria-label="Từ khóa"
          placeholder={clients ? "Tên, mã, địa chỉ, điện thoại" : "Tên, mã SKU, mã vạch"}
        />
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
        <ErrorState error={data.error} onRetry={() => void data.refetch()} />
      ) : (
        <>
          {matrix && pager("column", data.data.moreCustomers)}
          <div className="erp-scroll">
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
                {clients
                  ? customers.map((c) => (
                      <tr key={c.id}>
                        <th>
                          {c.name}
                          <small>{c.code}</small>
                        </th>
                        <td>{c.address || "—"}</td>
                        <td>
                          {c.representative}
                          <small>
                            {c.phone} {c.email}
                          </small>
                        </td>
                        <td>{c.vat ? "8%" : "Không"}</td>
                        <td>{state(c)}</td>
                      </tr>
                    ))
                  : items.map((i) => (
                      <tr key={i.id}>
                        <th>
                          {i.name}
                          <small>{i.barcode ?? i.code ?? i.id}</small>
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
          {!(clients ? customers : items).length && <p>Không có dữ liệu phù hợp.</p>}
          {matrix && !customers.length && <p>Không có khách hàng phù hợp.</p>}
          {pager("row", clients ? data.data.moreCustomers : data.data.moreItems)}
          <Modal
            open={history}
            onOpenChange={show}
            title="Lịch sử thay đổi"
            description="50 lần thay đổi giá gần nhất · UTC"
          >
            {data.data.history?.length
              ? data.data.history.map((h, i) => (
                  <p key={i}>
                    {h.created} · {h.name} ({h.barcode}) · {h.code ?? "Giá mặc định"}
                    <br />
                    {money(h.beforePrice)} → {money(h.afterPrice)} · {h.reason}
                  </p>
                ))
              : "Chưa có thay đổi."}
          </Modal>
          {edit && <Editor edit={edit} close={() => select(undefined)} />}
        </>
      )}
    </section>
  );
}

function Editor({ edit: { item, customer, cell }, close }: { edit: Edit; close: () => void }) {
  const { http } = useAdmin(),
    cache = useQueryClient();
  const [value, set] = useState((cell?.price ?? item.defaultPrice).replace(/\.0+$/, ""));
  const [reason, explain] = useState("");
  const [key, review] = useState("");
  const save = useMutation({
    mutationFn: () =>
      http!.request("/api/erp/prices", {
        method: "POST",
        body: {
          key,
          itemId: item.id,
          customerId: customer?.id ?? null,
          price: value,
          defaultRevision: Number(item.defaultRevision),
          generation: Number(cell?.generation ?? 0),
          reason,
        },
      }),
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: ["bibi-admin", "erp"] });
      close();
    },
  });
  const valid =
    /^(0|[1-9][0-9]{0,9})$/.test(value) &&
    Number(value) <= 1000000000 &&
    (value !== "0" || !!cell?.price);
  const stale = save.error instanceof AdminHttpError && save.error.status === 409;
  return (
    <Modal
      open
      onOpenChange={(v) => {
        if (!v && !save.isPending) close();
      }}
      title={key ? "Xác nhận thay đổi" : customer ? "Giá riêng" : "Giá mặc định"}
      description={item.name + " · " + (item.barcode ?? item.code ?? item.id)}
    >
      <div className="erp-panel">
        <strong>
          {customer
            ? customer.code + " · " + customer.name
            : "Áp dụng cho mọi khách không có giá riêng"}
        </strong>
        <p>Hiện tại: {money(cell?.price ?? item.defaultPrice)}</p>
        {key ? (
          <>
            <p>
              Giá mới: {value === "0" ? "Mặc định · " + money(item.defaultPrice) : money(value)}
            </p>
            <p>{reason}</p>
          </>
        ) : (
          <>
            <label>
              Giá (₫){" "}
              <input inputMode="numeric" value={value} onChange={(e) => set(e.target.value)} />
            </label>
            {cell?.price && (
              <Button onClick={() => set("0")}>Dùng mặc định · {money(item.defaultPrice)}</Button>
            )}
            {!valid && <p role="alert">Nhập số nguyên từ 1 đến 1.000.000.000.</p>}
            <label>
              Lý do{" "}
              <input maxLength={1000} value={reason} onChange={(e) => explain(e.target.value)} />
            </label>
          </>
        )}
        {save.error && (
          <p role="alert">
            {stale ? "Dữ liệu đã thay đổi. Đóng và tải lại trước khi sửa." : save.error.message}
          </p>
        )}
        <div className="erp-tools">
          <Button disabled={save.isPending} onClick={close}>
            Hủy
          </Button>
          <Button
            disabled={!valid || !reason.trim() || save.isPending || stale}
            onClick={() => (key ? save.mutate() : review(crypto.randomUUID()))}
          >
            {key ? "Lưu" : "Xem và lưu"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
