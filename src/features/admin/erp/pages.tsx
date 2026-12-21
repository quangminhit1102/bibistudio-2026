import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAdmin } from "../services/context";

import { ErrorState, Skeleton, Button } from "../shared/ui/primitives";
import { lookupError } from "../../../lib/admin-http";
import "./workspace.css";

type Master = {
  id: string;
  name: string;
  code: string | null;
  active: number;
  deleted: string | null;
  archived?: string | null;
};
type Item = Master & {
  barcode: string | null;
  unit: string | null;
  defaultPrice: string;
  defaultRevision: string;
};
export { Prices } from "./pricing";
type Result = { items: Item[]; moreItems: boolean };
const titles = { items: "Sản phẩm" };
export const Items = () => <Workspace page="items" />;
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

  const [filters, set] = useState({ row: 0, column: 0, q: "", customer: "", status: "all" });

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
  const { items = [] } = data.data ?? {};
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
  const headers = ["Sản phẩm", "Mã SKU", "Mã vạch", "Đơn vị", "Giá mặc định", "Trạng thái"];
  return (
    <section className="erp-panel">
      <div className="erp-tools">
        <h1>{titles[page]}</h1>
        <Button onClick={() => void data.refetch()}>Tải lại</Button>
      </div>
      <p>Dữ liệu kinh doanh · Chỉ xem</p>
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
        <select name="status" aria-label="Trạng thái">
          <option value="all">Mọi trạng thái</option>
          <option value="active">Hoạt động</option>
          <option value="hidden">Không hoạt động</option>
        </select>
        <Button type="submit">Tìm kiếm</Button>
      </form>
      {data.isPending ? (
        <Skeleton />
      ) : data.error ? (
        <ErrorState error={lookupError(data.error)} onRetry={() => void data.refetch()} />
      ) : (
        <>
          <div className="erp-scroll" role="region" tabIndex={0} aria-label={titles[page]}>
            <table>
              <thead>
                <tr>
                  {headers.map((h) => (
                    <th key={h}>{h}</th>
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
                    <td>{i.code ?? "—"}</td>
                    <td>{i.barcode ?? "—"}</td>
                    <td>{i.unit ?? "—"}</td>
                    <td>{money(i.defaultPrice)}</td>
                    <td>{state(i)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!items.length && <p>Không có dữ liệu phù hợp.</p>}
          {pager("row", data.data.moreItems)}
        </>
      )}
    </section>
  );
}
