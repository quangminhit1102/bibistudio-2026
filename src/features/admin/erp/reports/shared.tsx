import { useState, type ReactNode } from "react";
import { Button } from "../../shared/ui/primitives";
import { type AdminHttpClient } from "@/lib/admin-http";
import { useAdmin } from "../../services/context";
import { can } from "../../accounts/permissions";
import { num } from "../sales/model";
import { date, labelKey, type Summary, type Order } from "./model";
import "../workspace.css";
import "./reports.css";

export function Gate({
  children,
  reconcile = false,
}: {
  children: (http: AdminHttpClient) => ReactNode;
  reconcile?: boolean;
}) {
  const { session, http } = useAdmin();
  if (
    !http ||
    session?.kind !== "http" ||
    !(reconcile ? can(session, "imports", "reconcile") : can(session, "reports", "view"))
  )
    return <p role="alert">Bạn không có quyền xem dữ liệu này.</p>;
  return (
    <div
      key={JSON.stringify([
        session.userId,
        session.principal.revision,
        session.principal.permissions,
        session.principal.fullAccess,
      ])}
      className="erp-panel rp"
    >
      {children(http)}
    </div>
  );
}

export function Status({
  state,
  retry,
}: {
  state: { loading?: boolean; error?: Error };
  retry?: () => void;
}) {
  if (state.error)
    return (
      <div role="alert" className="rp-alert">
        {state.error.message} {retry && <Button onClick={retry}>Thử lại</Button>}
      </div>
    );
  if (state.loading) return <p role="status">Đang xử lý trên máy chủ…</p>;
  return null;
}
export function Grid<T>({
  title,
  columns,
  rows,
  cells,
  search,
}: {
  title: string;
  columns: string[];
  rows: T[];
  cells: (row: T) => ReactNode[];
  search?: (row: T) => string;
}) {
  const [q, filter] = useState(""),
    [index, page] = useState(0);
  const found =
    search && q
      ? rows.filter((r) =>
          search(r).toLocaleLowerCase("vi").includes(q.trim().toLocaleLowerCase("vi")),
        )
      : rows;
  const start = index * 25;
  return (
    <div className="rp-grid">
      <div className="erp-tools">
        <h3>
          {title} · {found.length}
        </h3>
        {search && (
          <input
            type="search"
            placeholder="Tìm nhanh…"
            aria-label={"Tìm trong " + title}
            value={q}
            onChange={(e) => {
              filter(e.target.value);
              page(0);
            }}
          />
        )}
      </div>
      {!found.length ? (
        <p>Không có dòng phù hợp.</p>
      ) : (
        <div tabIndex={0} role="region" aria-label={title} className="erp-scroll">
          <table aria-label={title}>
            <thead>
              <tr>
                {columns.map((col) => (
                  <th scope="col" key={col}>
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {found.slice(start, start + 25).map((row, i) => (
                <tr key={start + i}>
                  {cells(row).map((item, j) =>
                    j ? (
                      <td key={j}>{item}</td>
                    ) : (
                      <th key={j} scope="row">
                        {item}
                      </th>
                    ),
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {found.length > 25 && (
        <div className="erp-tools">
          <Button disabled={!index} onClick={() => page(index - 1)}>
            Trước
          </Button>
          <span aria-live="polite">
            Trang {index + 1} / {Math.ceil(found.length / 25)}
          </span>
          <Button disabled={start + 25 >= found.length} onClick={() => page(index + 1)}>
            Tiếp
          </Button>
        </div>
      )}
    </div>
  );
}
export function Totals({ data }: { data: Summary }) {
  return (
    <dl className="rp-stats">
      {[
        ["Khách hàng · C", data.c],
        ["Sản phẩm · D", data.d],
        ["Chênh C − D", data.difference],
        ["Số lượng bán", data.qty],
      ].map(([label, n], i) => (
        <div key={label} className={i === 2 && n !== "0" ? "rp-warn" : ""}>
          <dt>{label}</dt>
          <dd>
            {num(n)}
            {i !== 3 && " ₫"}
          </dd>
        </div>
      ))}
    </dl>
  );
}
export const Raw = ({ text: key }: { text: string }) => (
  <span className="rp-key">{labelKey(key)}</span>
);
export function Orders({ orders, select }: { orders: Order[]; select: (o: Order) => void }) {
  return (
    <Grid
      title="Phiếu trong kỳ"
      rows={orders}
      columns={["Phiếu", "Ngày", "Khách hàng", "Nguồn", "C", "D", "C − D"]}
      search={(o) => [o.code, o.day, o.customer, o.origin, ...o.lines.map((l) => l.key)].join(" ")}
      cells={(o) => [
        <button type="button" onClick={() => select(o)}>
          {o.code}
        </button>,
        date(o.day),
        o.customer,
        o.origin + (o.version ? " · v" + o.version : ""),
        num(o.c),
        num(o.d),
        num(o.difference),
      ]}
    />
  );
}
export function OrderDetail({ order }: { order: Order }) {
  return (
    <div className="erp-panel rp">
      <h3>
        {order.customer} · {date(order.day)}
      </h3>
      <p>
        {order.origin} {order.version && "· phiên bản " + order.version} · C {num(order.c)} ₫ · D{" "}
        {num(order.d)} ₫ · Chênh {num(order.difference)} ₫
      </p>
      <Grid
        title="Chi tiết D"
        rows={order.lines}
        columns={["Khóa gốc", "Tên lưu trên phiếu", "Số lượng", "Thành tiền", "Nhóm kho"]}
        cells={(l) => [
          <Raw text={l.key} />,
          l.name,
          num(l.qty),
          num(l.amount),
          l.policy === "only" ? "Chỉ báo cáo" : (l.sku ?? "Chưa ánh xạ"),
        ]}
      />
    </div>
  );
}
