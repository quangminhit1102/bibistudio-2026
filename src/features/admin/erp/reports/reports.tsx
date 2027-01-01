import { groupSales } from "./groups";
import { saveExcel } from "../../shared/lib/save-excel";
import { Insights } from "./Insights";
import { useEffect, useState } from "react";
import { useAdmin } from "../../services/context";
import { can } from "../../accounts/permissions";
import {
  Users,
  ChartNoAxesCombined,
  Scale,
  Download,
  RefreshCw,
  Wallet,
  Package,
  ShoppingBag,
  ReceiptText,
} from "lucide-react";
import { Button, Modal } from "../../shared/ui/primitives";
import { money, num } from "../sales/model";
import type { AdminHttpClient } from "@/lib/admin-http";
import { Gate, Grid, Status, Orders, OrderDetail, Raw } from "./shared";
import {
  date,
  vnDay,
  reportUnits,
  reportDecimal,
  usePrivate,
  type Order,
  type Report,
} from "./model";

const periods = ["Năm", "Tháng", "Tuần", "Ngày", "Tùy chọn"];
function range(mode: string, day: string, end: string) {
  const year = day.slice(0, 4);
  const at = new Date(day);
  if (!Number.isFinite(+at)) return { from: "", to: "" };
  const add = (days: number) => new Date(+at + days * 86400000).toISOString().slice(0, 10);
  switch (mode) {
    case "Năm":
      return { from: year + "-01-01", to: year + "-12-31" };
    case "Tháng":
      return {
        from: day.slice(0, 7) + "-01",
        to: new Date(Date.UTC(+year, at.getUTCMonth() + 1, 0)).toISOString().slice(0, 10),
      };
    case "Tuần": {
      const n = (at.getUTCDay() + 6) % 7;
      return { from: add(-n), to: add(6 - n) };
    }
    default:
      return { from: day, to: mode === "Ngày" ? day : end };
  }
}
export function Reports() {
  return <Gate>{(http) => <Dashboard http={http} />}</Gate>;
}
function Dashboard({ http }: { http: AdminHttpClient }) {
  const { session } = useAdmin();
  const [customerId, chooseCustomer] = useState("");
  const [mode, setMode] = useState(periods[0]),
    [day, setDay] = useState(vnDay),
    [end, setEnd] = useState(vnDay);
  const state = usePrivate<Report>(),
    download = usePrivate<string>();
  const { run } = state;
  function load() {
    download.reset();
    const query = new URLSearchParams(range(mode, day, end));
    if (customerId) query.set("customerId", customerId);
    void run((signal) => http.request("/api/erp/reports?" + query, { signal }));
  }
  useEffect(() => {
    void run((signal) =>
      http.request("/api/erp/reports?" + new URLSearchParams(range("Năm", vnDay(), vnDay())), {
        signal,
      }),
    );
  }, [run, http]);
  const r = state.data;
  function save() {
    if (!r) return;
    const { from, to, revision } = r;
    void download.run(async (signal) => {
      const saved = await saveExcel(
        "bao-cao-" + from + "-" + to + ".xlsx",
        async () => {
          const file = await http.downloadReport(
            new URLSearchParams({
              from,
              to,
              revision,
              ...(r.customerId ? { customerId: r.customerId } : {}),
            }),
            signal,
          );
          return file;
        },
        signal,
      );
      if (!saved) return "Đã hủy xuất Excel.";
      return "Đã tạo tệp Excel cho kỳ đang xem.";
    });
  }
  return (
    <>
      <div className="erp-tools">
        <h1>Báo cáo kinh doanh</h1>
        {r && can(session, "reports", "export") && (
          <Button loading={download.loading} onClick={save}>
            <Download size={16} /> Xuất Excel
          </Button>
        )}
      </div>
      <form
        className="erp-tools rp-box"
        onSubmit={(e) => {
          e.preventDefault();
          load();
        }}
      >
        <label>
          Kỳ báo cáo
          <select value={mode} onChange={(e) => setMode(e.target.value)}>
            {periods.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </label>
        <label>
          Lọc khách hàng
          <select value={customerId} onChange={(e) => chooseCustomer(e.target.value)}>
            <option value="">Tất cả khách hàng</option>
            {customerId && !r?.customerOptions?.some((x) => x.id === customerId) && (
              <option value={customerId}>Khách đã chọn</option>
            )}
            {r?.customerOptions?.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name || "-"} · {x.code || "-"}
              </option>
            ))}
          </select>
        </label>
        {mode === "Năm" ? (
          <label>
            Năm
            <input
              type="number"
              required
              min="1001"
              max="9998"
              value={day.slice(0, -6)}
              onChange={(e) => setDay(e.target.value + "-01-01")}
            />
          </label>
        ) : (
          <label>
            {mode === "Tùy chọn" ? "Từ ngày" : "Ngày trong kỳ"}
            <input
              type="date"
              required
              min="1001-01-01"
              max="9998-12-31"
              value={day}
              onChange={(e) => setDay(e.target.value)}
            />
          </label>
        )}
        {mode === "Tùy chọn" && (
          <label>
            Đến ngày
            <input
              required
              min={day}
              max="9998-12-31"
              type="date"
              value={end}
              onChange={(e) => setEnd(e.target.value)}
            />
          </label>
        )}
        <Button type="submit" variant="primary" loading={state.loading} disabled={download.loading}>
          <RefreshCw size={15} /> Xem báo cáo
        </Button>
      </form>
      <Status state={state} retry={load} />
      <Status state={download} />
      {download.data && <p role="status">{download.data}</p>}
      {r && <Results r={r} />}
      {r && <AnnualCustomers http={http} />}
    </>
  );
}
const months = Array.from({ length: 12 }, (_, i) => "T" + (i + 1));
function Charts({ r }: { r: Report }) {
  const [basis, set] = useState("Khách hàng");
  const values = basis === "Khách hàng" ? r.monthlyC : r.monthlyD;
  const max = Math.max(1, ...values.map((v) => Math.abs(Number(v))));
  return (
    <section className="rp-box">
      <div className="erp-tools">
        <h2>Doanh thu theo tháng</h2>
        <select aria-label="Cơ sở biểu đồ" value={basis} onChange={(e) => set(e.target.value)}>
          <option>Khách hàng</option>
          <option>Sản phẩm</option>
        </select>
      </div>
      <div className="rp-charts">
        <div>
          <svg
            viewBox="0 0 360 132"
            role="img"
            aria-label={"Doanh thu " + basis + " theo tháng, đồng"}
          >
            {[20, 64, 108].map((y) => (
              <path key={y} d={"M0 " + y + "H360"} stroke="var(--a-border)" />
            ))}
            <polyline
              fill="none"
              stroke="var(--rp-0)"
              strokeWidth={2}
              points={values
                .map((v, i) => 15 + i * 30 + "," + (64 - (50 * Number(v)) / max))
                .join(" ")}
            />
            {values.map((v, i) => (
              <g key={i}>
                <circle cx={15 + i * 30} cy={64 - (50 * Number(v)) / max} r="4" fill="var(--rp-0)">
                  <title>
                    {months[i]} · {money(v)}
                  </title>
                </circle>
                <text x={15 + i * 30} y="128" textAnchor="middle" fill="currentColor" fontSize="10">
                  {months[i]}
                </text>
              </g>
            ))}
          </svg>
          <details>
            <summary>Giá trị từng tháng</summary>
            <div className="rp-pairs">
              {values.map((v, i) => (
                <p key={i}>
                  {months[i]} · {money(v)}
                </p>
              ))}
            </div>
          </details>
        </div>
      </div>
    </section>
  );
}
function Groups({ r }: { r: Report }) {
  const [byCount, setByCount] = useState(false);
  const [expanded, expand] = useState({ buyer: "", item: "" });
  if (!r.orders.length) return null;
  const { buyers, items, customerTotal, itemTotal, matrix, buyerDetails, itemDetails } = groupSales(
    r.orders,
  );
  const fmt = (n: bigint) => money(reportDecimal(n));
  function ranking(title: string, rows: [string, bigint][], total: bigint, axis: "buyer" | "item") {
    const buyer = axis === "buyer";
    const details = buyer ? buyerDetails : itemDetails;
    const label = buyer ? "Số phiếu" : "Số lượng";
    const formatCount = (count: bigint) =>
      buyer ? count.toLocaleString("vi") : num(reportDecimal(count));
    const groups = rows.map(([name, amount]) => {
      const members = [...details.get(name)!];
      const count = members.reduce((sum, [, m]) => sum + m.count, 0n);
      return { name, amount, count, members };
    });
    const metric = byCount ? "count" : "amount";
    const base = byCount ? groups.reduce((sum, g) => sum + g.count, 0n) : total;
    const compare = (a: bigint, b: bigint) => (a === b ? 0 : a > b ? -1 : 1);
    return (
      <section>
        <h3>{title}</h3>
        {groups
          .sort((a, b) => compare(a[metric], b[metric]))
          .map((group) => {
            const { name, amount, count, members } = group;
            const open = expanded[axis] === name;
            const pct = base > 0n ? Number((group[metric] * 1000n + base / 2n) / base) / 10 : 0;
            return (
              <div key={name}>
                <button
                  className="rp-group-row"
                  type="button"
                  aria-expanded={open}
                  onClick={() => expand({ ...expanded, [axis]: open ? "" : name })}
                >
                  <span>
                    {open ? "▾" : "▸"} {name}
                  </span>
                  <strong>
                    {byCount ? formatCount(count) + (buyer ? " phiếu" : " SP") : fmt(amount)}
                  </strong>
                  <small>{base > 0n ? pct.toLocaleString("vi") + "%" : "—"}</small>
                  <div aria-hidden>
                    <i style={{ width: Math.max(0, Math.min(100, pct)) + "%" }} />
                  </div>
                </button>
                {open && (
                  <div className="rp-members">
                    <table aria-label={"Chi tiết " + name}>
                      <thead>
                        <tr>
                          <th>{buyer ? "Khách hàng" : "Sản phẩm"}</th>
                          <th>
                            {label}
                            {byCount ? " ↓" : ""}
                          </th>
                          <th>Doanh thu{!byCount ? " ↓" : ""}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {members
                          .sort(([, a], [, b]) => compare(a[metric], b[metric]))
                          .map(([id, m]) => (
                            <tr key={id}>
                              <th scope="row">{m.name}</th>
                              <td>{formatCount(m.count)}</td>
                              <td>{fmt(m.amount)}</td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}
      </section>
    );
  }
  return (
    <details className="rp-groups">
      <summary>Doanh thu theo loại trong kỳ</summary>
      <p>
        Trước VAT · {date(r.from)} – {date(r.to)} · Tỷ trọng trong từng nhóm
      </p>
      {customerTotal !== itemTotal && (
        <p role="status">
          Tổng phiếu và tổng dòng hàng chênh {fmt(customerTotal - itemTotal)}. Bảng chéo tính theo
          dòng hàng.
        </p>
      )}
      <div className="rp-group-controls">
        <Button
          variant={byCount ? "outline" : "primary"}
          aria-pressed={!byCount}
          onClick={() => setByCount(false)}
        >
          Doanh thu
        </Button>
        <Button
          variant={byCount ? "primary" : "outline"}
          aria-pressed={byCount}
          onClick={() => setByCount(true)}
        >
          Số phiếu / Số lượng bán
        </Button>
        <small>Chọn từng loại để xem chi tiết.</small>
      </div>
      <div className="a-form-grid">
        {ranking("Loại khách hàng", buyers, customerTotal, "buyer")}
        {ranking("Loại sản phẩm", items, itemTotal, "item")}
      </div>
      <h3>Loại sản phẩm × Loại khách hàng</h3>
      <div style={{ overflowX: "auto" }}>
        <table aria-label="Doanh thu theo dòng hàng">
          <thead>
            <tr>
              <th>Loại sản phẩm</th>
              {buyers.map(([b]) => (
                <th key={b}>{b}</th>
              ))}
              <th>Tổng dòng hàng</th>
            </tr>
          </thead>
          <tbody>
            {items.map(([k, n]) => (
              <tr key={k}>
                <th scope="row">{k}</th>
                {buyers.map(([b]) => (
                  <td key={b}>{fmt(matrix.get(k)?.get(b) ?? 0n)}</td>
                ))}
                <td>{fmt(n)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th>Tổng</th>
              {buyers.map(([b]) => (
                <td key={b}>
                  {fmt(items.reduce((sum, [k]) => sum + (matrix.get(k)?.get(b) ?? 0n), 0n))}
                </td>
              ))}
              <td>{fmt(itemTotal)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <small>
        Phân loại theo thông tin lưu trên phiếu. Dữ liệu cũ thiếu loại được giữ trong nhóm “Chưa
        phân loại”.
      </small>
    </details>
  );
}
function Overview({ r }: { r: Report }) {
  const year = r.overview?.year ?? Number(vnDay().slice(0, 4));
  const revenue =
    r.overview?.revenue ??
    (r.from === year + "-01-01" && r.to === year + "-12-31" ? r.c : undefined);
  const cards = [
    {
      label: "Doanh thu năm " + year,
      value: revenue == null ? "—" : money(revenue),
      hint: r.customerId ? "Trước VAT · Khách đã chọn" : "Trước VAT",
      icon: Wallet,
    },
    {
      label: "Tổng số sản phẩm",
      value: r.overview ? num(String(r.overview.activeProducts)) : "—",
      hint: "Mã đang kinh doanh",
      icon: Package,
    },
    { label: "Số sản phẩm đã bán", value: num(r.qty), hint: "Đơn vị trong kỳ", icon: ShoppingBag },
    {
      label: "Số phiếu đã bán",
      value: num(String(r.orders.length)),
      hint: "Đã xác nhận trong kỳ",
      icon: ReceiptText,
    },
  ];
  return (
    <dl className="rp-stats rp-overview" aria-label="Tổng quan kinh doanh">
      {cards.map(({ label, value, hint, icon: Icon }) => (
        <div key={label}>
          <dt>
            <Icon aria-hidden size={17} />
            {label}
          </dt>
          <dd>
            {value}
            <small>{hint}</small>
          </dd>
        </div>
      ))}
    </dl>
  );
}
function Results({ r }: { r: Report }) {
  const [tab, select] = useState("Phiếu bán"),
    [detail, show] = useState<Order>(),
    [measure, metric] = useState("Doanh thu");
  const issues = r.orders.filter((o) => o.difference !== "0");
  const aliases = new Map<string, number>();
  for (const p of r.products) if (p.sku) aliases.set(p.sku, (aliases.get(p.sku) ?? 0) + 1);
  return (
    <>
      <Overview r={r} />
      <Groups r={r} />
      <details className={r.difference !== "0" ? "rp-alert" : "rp-note"}>
        <summary>
          Doanh thu trong kỳ · {date(r.from)} – {date(r.to)} · {money(r.c)}{" "}
          {r.difference !== "0" && " · Chênh lệch " + money(r.difference)}
        </summary>
        <p>
          Tiền khách trên phiếu (C) {money(r.c)} · Tổng dòng sản phẩm (D) {money(r.d)} · Chênh lệch{" "}
          {money(r.difference)}
        </p>
        <p>
          Trước VAT · Giờ Việt Nam · {r.voidCount ?? 0} phiếu hủy · Phiên dữ liệu {r.revision}. Chỉ
          tính phiên bản hiện hành.
        </p>
      </details>
      {r.from.slice(0, 4) !== r.to.slice(0, 4) && (
        <p>Kỳ qua năm: các ngày cùng số tháng được cộng vào một cột.</p>
      )}
      {r.onlyQty !== "0" && (
        <div className="rp-alert">
          Trong D có {num(r.onlyQty)} đơn vị chỉ báo cáo ({money(r.onlyAmount)}), không trừ kho.
        </div>
      )}
      {!r.orders.length ? (
        <section className="rp-box">Chưa có phiếu phù hợp. Hãy chọn kỳ khác.</section>
      ) : (
        <>
          <Insights r={r} />
          <Charts r={r} />
          <section className="rp-box">
            <div className="erp-tools">
              {["Khách hàng", "Sản phẩm", "Phiếu bán", "Chênh lệch", "Chỉ báo cáo"].map((t) => (
                <Button
                  key={t}
                  aria-pressed={tab === t}
                  variant={tab === t ? "primary" : "outline"}
                  onClick={() => select(t)}
                >
                  {t === "Khách hàng" ? (
                    <Users size={16} />
                  ) : t === "Sản phẩm" ? (
                    <Package size={16} />
                  ) : t === "Phiếu bán" ? (
                    <ReceiptText size={16} />
                  ) : t === "Chênh lệch" ? (
                    <Scale size={16} />
                  ) : (
                    <ChartNoAxesCombined size={16} />
                  )}{" "}
                  {t}
                </Button>
              ))}
            </div>
            {tab === "Khách hàng" ? (
              <Grid
                key={tab}
                title="Doanh thu khách hàng (C)"
                columns={["Tên trên phiếu gần nhất", "Tổng C", ...months]}
                rows={r.customers}
                values={(x) => [x.name, x.amount, ...x.months]}
                search={(x) => [x.name, x.code].join(" ")}
                cells={(x) => [x.name, num(x.amount), ...x.months.map(num)]}
              />
            ) : tab === "Sản phẩm" ? (
              <>
                <p>
                  Các khóa gốc cùng nhóm SKU trừ chung một sản phẩm trong kho. Nhãn nhóm chỉ dùng
                  trong báo cáo này.
                </p>
                <label>
                  Giá trị theo tháng
                  <select value={measure} onChange={(e) => metric(e.target.value)}>
                    <option>Doanh thu</option>
                    <option>Số lượng</option>
                  </select>
                </label>
                <Grid
                  key={tab}
                  title="Sản phẩm (D)"
                  columns={["Khóa gốc", "Nhóm kho", "Số lượng", "Tổng D", ...months]}
                  rows={r.products}
                  values={(x) => [
                    x.key,
                    x.sku ?? "",
                    x.qty,
                    x.amount,
                    ...(measure === "Doanh thu" ? x.months : x.quantities),
                  ]}
                  search={(x) => [x.key, x.name, x.sku].join(" ")}
                  cells={(x) => [
                    <>
                      <Raw text={x.key} />
                      <small>{x.name}</small>
                    </>,
                    x.sku ? x.sku + " · " + aliases.get(x.sku) + " khóa" : "Chỉ báo cáo",
                    num(x.qty),
                    num(x.amount),
                    ...(measure === "Doanh thu" ? x.months : x.quantities).map(num),
                  ]}
                />
              </>
            ) : (
              <Orders
                key={tab}
                orders={
                  tab === "Chênh lệch"
                    ? issues
                    : tab === "Chỉ báo cáo"
                      ? r.orders.filter((o) => o.lines.some((l) => l.policy === "only"))
                      : r.orders
                }
                select={show}
              />
            )}
          </section>
          {detail && (
            <Modal
              wide
              open
              onOpenChange={() => show(undefined)}
              title={detail.code}
              description="Phiên bản hiện hành trong báo cáo"
            >
              <OrderDetail order={detail} />
            </Modal>
          )}
        </>
      )}
    </>
  );
}

type Annual = {
  years: number[];
  customers: { id: string; code: string; name: string; amounts: string[] }[];
};
function AnnualCustomers({ http }: { http: AdminHttpClient }) {
  const year = Number(vnDay().slice(0, 4));
  const [first, start] = useState(String(year - 2)),
    [last, end] = useState(String(year)),
    [q, search] = useState(""),
    [buyer, select] = useState("");
  const state = usePrivate<Annual>();
  const { run } = state;
  useEffect(() => {
    void run((signal) =>
      http.request("/api/erp/reports/years?first=" + (year - 2) + "&last=" + year, { signal }),
    );
  }, [http, run, year]);
  const data = state.data?.years ? state.data : undefined;
  const matches =
    data?.customers.filter((x) =>
      (x.code + " " + x.name).toLocaleLowerCase("vi").includes(q.trim().toLocaleLowerCase("vi")),
    ) ?? [];
  const rows = matches.filter((x) => !buyer || buyer === "id:" + x.id);
  const sums =
    data?.years.map((_, i) => rows.reduce((s, x) => s + reportUnits(x.amounts[i]), 0n)) ?? [];
  const peak = sums.reduce((a, x) => (x > a ? x : a), 1n);
  return (
    <details open className="rp-box">
      <summary style={{ cursor: "pointer", fontWeight: 600 }}>
        So sánh doanh thu khách hàng nhiều năm
      </summary>
      <p>
        Phiếu xác nhận · Trước VAT · Giờ Việt Nam · Chọn tối đa 10 năm. Bộ lọc riêng cho phần so
        sánh.
      </p>
      <form
        className="erp-tools"
        onSubmit={(e) => {
          e.preventDefault();
          select("");
          search("");
          void state.run((signal) =>
            http.request("/api/erp/reports/years?" + new URLSearchParams({ first, last }), {
              signal,
            }),
          );
        }}
      >
        <label>
          Từ năm
          <input
            type="number"
            required
            min="1001"
            max="9998"
            value={first}
            onChange={(e) => {
              start(e.target.value);
              state.reset();
            }}
          />
        </label>
        <label>
          Đến năm
          <input
            type="number"
            required
            min={Number(first)}
            max={Math.min(9998, Number(first) + 9)}
            value={last}
            onChange={(e) => {
              end(e.target.value);
              state.reset();
            }}
          />
        </label>
        <Button type="submit" disabled={state.loading}>
          <Scale size={16} /> So sánh
        </Button>
      </form>
      <Status state={state} />
      {data && (
        <>
          <div className="erp-tools">
            <input
              aria-label="Tìm khách nhiều năm"
              type="search"
              placeholder="Mã hoặc tên khách"
              value={q}
              onChange={(e) => {
                search(e.target.value);
                select("");
              }}
            />
            <select
              aria-label="Chọn khách nhiều năm"
              value={buyer}
              onChange={(e) => select(e.target.value)}
            >
              <option value="">Tất cả khách phù hợp</option>
              {matches.map((x) => (
                <option key={x.id} value={"id:" + x.id}>
                  {x.name} · {x.code || x.id.slice(0, 8)}
                </option>
              ))}
            </select>
          </div>
          {!rows.length ? (
            <p>Không có khách phù hợp.</p>
          ) : (
            <>
              {data.years.map((y, i) => (
                <div
                  key={y}
                  style={{
                    display: "grid",
                    alignItems: "center",
                    gap: 12,
                    gridTemplateColumns: "44px 1fr auto",
                    marginBlock: 12,
                  }}
                >
                  <b>{y}</b>
                  <span
                    style={{
                      background: "var(--rp-0)",
                      height: 12,
                      width: Math.max(0, Number((sums[i] * 10000n) / peak) / 100) + "%",
                    }}
                  />
                  <strong>{money(reportDecimal(sums[i]))}</strong>
                </div>
              ))}
              <Grid
                title="Doanh thu theo năm (₫)"
                columns={["Khách hàng", ...data.years.map(String)]}
                rows={rows}
                cells={(x) => [
                  x.name + " · " + (x.code || x.id.slice(0, 8)),
                  ...x.amounts.map((v) => num(v)),
                ]}
                values={(x) => [x.name, ...x.amounts]}
              />
            </>
          )}
        </>
      )}
    </details>
  );
}
