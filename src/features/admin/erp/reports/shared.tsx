import { DataTable, type TableState } from "../../shared/tables/data-table";
import { useState, type ReactNode } from "react";
import { Button } from "../../shared/ui/primitives";
import { type AdminHttpClient } from "@/lib/admin-http";
import { useAdmin } from "../../services/context";
import { can } from "../../accounts/permissions";
import { num } from "../sales/model";
import { date, type Summary, type Order } from "./model";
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
function compareReportValues(a: string, b: string) {
  if (!/^-?\d+(?:\.\d+)?$/.test(a) || !/^-?\d+(?:\.\d+)?$/.test(b))
    return a.localeCompare(b, "vi", { numeric: true });
  const [ai, af = ""] = a.split("."),
    [bi, bf = ""] = b.split(".");
  const scale = Math.max(af.length, bf.length);
  const diff = BigInt(ai + af.padEnd(scale, "0")) - BigInt(bi + bf.padEnd(scale, "0"));
  return diff < 0n ? -1 : diff > 0n ? 1 : 0;
}

export function Grid<T>({
  title,
  columns,
  rows,
  cells,
  search,
  values,
}: {
  title: string;
  columns: string[];
  rows: T[];
  cells: (row: T) => ReactNode[];
  search?: (row: T) => string;
  values?: (row: T) => string[];
}) {
  const [q, filter] = useState("");
  const [state, set] = useState<TableState>({ page: 1, pageSize: 25, filters: {}, search: "" });
  const found =
    search && q
      ? rows.filter((r) =>
          search(r).toLocaleLowerCase("vi").includes(q.trim().toLocaleLowerCase("vi")),
        )
      : rows;
  const items = found.map((row, i) => ({ id: String(i), row, values: values?.(row) }));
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
              set({ ...state, page: 1 });
            }}
          />
        )}
      </div>
      {!found.length ? (
        <p>Không có dòng phù hợp.</p>
      ) : (
        <DataTable<(typeof items)[number]>
          hideSearch
          selectable={false}
          tableLabel={title}
          clientRows={items}
          state={state}
          onStateChange={set}
          result={{ items, total: items.length, page: state.page, pageSize: state.pageSize }}
          columns={columns.map((header, j) => ({
            header,
            id: String(j),
            enableHiding: j !== 0,
            enableSorting: !!values,
            sortDescFirst: false,
            accessorFn: (r) => r.values?.[j] ?? "",
            sortingFn: (a, b, id) => compareReportValues(a.getValue(id), b.getValue(id)),
            cell: ({ row }) => cells(row.original.row)[j],
            size: j === 0 ? 220 : 140,
          }))}
        />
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
export const Raw = ({ text: key }: { text: string }) => <span className="rp-key">{key}</span>;
export function Orders({ orders, select }: { orders: Order[]; select: (o: Order) => void }) {
  return (
    <Grid
      title="Phiếu trong kỳ"
      rows={orders}
      values={(o) => [
        o.code,
        o.day,
        o.customer,
        o.origin,
        o.lines.map((l) => l.name).join(" "),
        o.vat ? "Có" : "Không",
        o.total ?? "",
        o.c,
        o.d,
        o.difference,
      ]}
      columns={[
        "Phiếu",
        "Ngày",
        "Khách hàng",
        "Nguồn",
        "Sản phẩm · SL × đơn giá",
        "VAT",
        "Tổng phiếu (₫)",
        "C",
        "D",
        "C − D",
      ]}
      search={(o) =>
        [o.code, o.day, o.customer, o.origin, ...o.lines.map((l) => l.key + " " + l.name)].join(" ")
      }
      cells={(o) => [
        <button type="button" onClick={() => select(o)}>
          {o.code}
        </button>,
        date(o.day),
        o.customer,
        o.origin + (o.version ? " · v" + o.version : ""),
        <div>
          {o.lines.map((l, i) => (
            <div key={i}>
              {l.name} · {num(l.qty)} × {l.price == null ? "—" : num(l.price)}
            </div>
          ))}
        </div>,
        o.vat == null ? "—" : o.vat ? "Có" : "Không",
        o.total == null ? "—" : num(o.total),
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
        values={(l) => [l.key, l.name, l.qty, l.amount, l.sku ?? ""]}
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
