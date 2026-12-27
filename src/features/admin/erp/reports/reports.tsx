import { Insights } from "./Insights";
import { useEffect, useState } from "react";
import { useAdmin } from "../../services/context";
import { can } from "../../accounts/permissions";
import { Download, RefreshCw } from "lucide-react";
import { Button, Modal } from "../../shared/ui/primitives";
import { money, num } from "../sales/model";
import type { AdminHttpClient } from "@/lib/admin-http";
import { Gate, Grid, Status, Totals, Orders, OrderDetail, Raw } from "./shared";
import { date, vnDay, usePrivate, type Order, type Report } from "./model";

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
      const file = await http.downloadReport(
        new URLSearchParams({
          from,
          to,
          revision,
          ...(r.customerId ? { customerId: r.customerId } : {}),
        }),
        signal,
      );
      signal.throwIfAborted();
      const link = document.createElement("a");
      link.download = "bao-cao-" + from + "-" + to + ".xlsx";
      link.href = URL.createObjectURL(file);
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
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
      {r && <AnnualCustomers http={http} />}
      <Status state={state} retry={load} />
      <Status state={download} />
      {download.data && <p role="status">{download.data}</p>}
      {r && <Results r={r} />}
    </>
  );
}
const months = Array.from({ length: 12 }, (_, i) => "T" + (i + 1));
function Charts({ r }: { r: Report }) {
  const [basis, set] = useState("Khách hàng");
  const rows = basis === "Khách hàng" ? r.customers : r.products;
  const values = basis === "Khách hàng" ? r.monthlyC : r.monthlyD;
  const max = Math.max(1, ...values.map((v) => Math.abs(Number(v))));
  const top = rows.slice(0, 5),
    high = Math.max(1, ...top.map((x) => Math.abs(Number(x.amount))));
  const positive = top.filter((x) => Number(x.amount) > 0),
    sum = positive.reduce((s, x) => s + Number(x.amount), 0);
  let offset = 0;
  const stops = positive.map((x, i) => {
    const start = offset;
    offset += (Number(x.amount) / sum) * 100;
    return "var(--rp-" + i + ") " + start + "% " + offset + "%";
  });
  return (
    <section className="rp-box">
      <div className="erp-tools">
        <h2>Diễn biến trong kỳ</h2>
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
        <div>
          <h3>Top 5 theo doanh thu</h3>
          <div className="rp-top">
            {sum > 0 && (
              <span
                className="rp-ring"
                aria-hidden
                style={{ background: "conic-gradient(" + stops.join(",") + ")" }}
              />
            )}
            <ol>
              {top.map((x, i) => (
                <li key={i}>
                  <span>{"key" in x ? x.name + " · " + String(x.key) : x.name}</span>
                  <strong>{money(x.amount)}</strong>
                  <i
                    style={{
                      width: (Math.abs(Number(x.amount)) / high) * 100 + "%",
                      background: "var(--rp-" + i + ")",
                    }}
                  />
                </li>
              ))}
            </ol>
          </div>
          {sum > 0 && <small>Vòng tròn: tỷ trọng các giá trị dương trong nhóm trên.</small>}
        </div>
      </div>
    </section>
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
      <p role="status">
        {date(r.from)} – {date(r.to)} · Giờ Việt Nam · Phiên dữ liệu {r.revision} ·{" "}
        {r.orders.length} phiếu xác nhận đang hiện · {r.voidCount ?? 0} phiếu hủy{" "}
        {r.customerId && " · Đang lọc theo khách"}
      </p>
      <Totals data={r} />
      {r.from.slice(0, 4) !== r.to.slice(0, 4) && (
        <p>Kỳ qua năm: các ngày cùng số tháng được cộng vào một cột.</p>
      )}
      <p>
        Trước VAT · C là tiền khách trên phiếu; D là tổng dòng sản phẩm. Hai cách tính độc lập,
        không cộng chung. Chỉ dùng phiên bản hiện hành.
      </p>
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
          <Ranking r={r} />
          <section className="rp-box">
            <div className="erp-tools">
              {["Khách hàng", "Sản phẩm", "Phiếu bán", "Chênh lệch", "Chỉ báo cáo"].map((t) => (
                <Button
                  key={t}
                  aria-pressed={tab === t}
                  variant={tab === t ? "primary" : "outline"}
                  onClick={() => select(t)}
                >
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
                search={(x) => x.name}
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

function Ranking({ r }: { r: Report }) {
  const [metric, choose] = useState<"qty" | "amount">("qty");
  const [query, search] = useState("");
  const rows = r.products
    .filter((p) => (p.key + " " + p.name).toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => Number(b[metric]) - Number(a[metric]))
    .slice(0, 10);
  const max = Math.max(1, ...rows.map((p) => Math.abs(Number(p[metric]))));
  return (
    <section className="rp-box">
      <div className="erp-tools">
        <h2>Top 10 sản phẩm</h2>
        <input
          type="search"
          aria-label="Lọc xếp hạng sản phẩm"
          placeholder="Tên hoặc mã hàng"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <select
          aria-label="Xếp hạng theo"
          value={metric}
          onChange={(e) => choose(e.target.value === "qty" ? "qty" : "amount")}
        >
          <option value="qty">Số lượng bán</option>
          <option value="amount">Doanh thu trước VAT</option>
        </select>
      </div>
      {!rows.length && <p>Không có sản phẩm phù hợp.</p>}
      {rows.map((p) => (
        <div key={p.key} style={{ marginBlock: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
            <span>
              {p.name} · {p.key}
            </span>
            <strong>{metric === "qty" ? num(p.qty) : money(p.amount)}</strong>
          </div>
          <div
            aria-hidden
            style={{
              height: 7,
              borderRadius: 8,
              background: "var(--rp-0)",
              width: (Math.max(0, Number(p[metric])) / max) * 100 + "%",
            }}
          />
        </div>
      ))}
    </section>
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
    data?.years.map((_, i) =>
      rows.reduce((s, x) => {
        const v = x.amounts[i];
        const [whole, frac = ""] = v.split(".");
        return s + BigInt(whole + frac.padEnd(8, "0"));
      }, 0n),
    ) ?? [];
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
          So sánh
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
                      borderRadius: 6,
                      width: Math.max(0, Number((sums[i] * 10000n) / peak) / 100) + "%",
                    }}
                  />
                  <strong>
                    {num(
                      (sums[i] < 0n ? "-" : "") +
                        (sums[i] < 0n ? -sums[i] : sums[i])
                          .toString()
                          .padStart(9, "0")
                          .replace(/(\d{8})$/, ".$1"),
                    )}{" "}
                    ₫
                  </strong>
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
