import { useMemo, useState } from "react";
import { Users, Package, ChevronRight } from "lucide-react";
import { money, num } from "../sales/model";
import { date, reportDecimal, type Report } from "./model";
import { groupSales, type Breakdown } from "./groups";

const currency = (n: bigint) => money(reportDecimal(n));
const compare = (a: bigint, b: bigint) => (a === b ? 0 : a > b ? -1 : 1);

function CategoryPanel({
  buyer = false,
  details,
  total,
}: {
  buyer?: boolean;
  details: Breakdown;
  total: bigint;
}) {
  const [metric, setMetric] = useState<"amount" | "count">("amount");
  const [selection, select] = useState("");
  const title = buyer ? "Loại khách hàng" : "Loại sản phẩm";
  const label = buyer ? "Số phiếu" : "Số lượng bán";
  const Icon = buyer ? Users : Package;
  const countText = (n: bigint) => (buyer ? n.toLocaleString("vi") : num(reportDecimal(n)));
  const groups = useMemo(
    () =>
      Array.from(details, ([name, entries]) => {
        const members = Array.from(entries);
        let amount = 0n,
          count = 0n;
        for (const [, row] of members) {
          amount += row.amount;
          count += row.count;
        }
        return { name, amount, count, members };
      }).sort((a, b) => compare(a[metric], b[metric]) || a.name.localeCompare(b.name, "vi")),
    [details, metric],
  );
  const base = metric === "amount" ? total : groups.reduce((n, g) => n + g.count, 0n);
  const active = groups.find((g) => g.name === selection) ?? groups[0];
  const members = useMemo(
    () =>
      active
        ? [...active.members].sort(
            ([, a], [, b]) => compare(a[metric], b[metric]) || a.name.localeCompare(b.name, "vi"),
          )
        : [],
    [active, metric],
  );
  return (
    <section className={"rp-category " + (buyer ? "rp-buyers" : "rp-products")} aria-label={title}>
      <header>
        <h3>
          <Icon size={18} />
          {title}
        </h3>
        <div className="rp-switch" role="group" aria-label={"Xếp hạng theo " + title.toLowerCase()}>
          <button
            type="button"
            aria-pressed={metric === "amount"}
            onClick={() => setMetric("amount")}
          >
            Doanh thu
          </button>
          <button
            type="button"
            aria-pressed={metric === "count"}
            onClick={() => setMetric("count")}
          >
            {label}
          </button>
        </div>
      </header>
      <div className="rp-ranking">
        {groups.map((g, i) => {
          const pct = base > 0n ? Number((g[metric] * 1000n + base / 2n) / base) / 10 : 0;
          return (
            <button
              type="button"
              className="rp-group-row"
              key={g.name}
              aria-pressed={active === g}
              onClick={() => select(g.name)}
            >
              <span className="rp-cat-rank">{i + 1}</span>
              <span className="rp-cat-name">{g.name}</span>
              <strong>{metric === "amount" ? currency(g.amount) : countText(g.count)}</strong>
              <span className="rp-share">{base > 0n ? pct.toLocaleString("vi") + "%" : "—"}</span>
              <ChevronRight size={15} aria-hidden />
              <span className="rp-track" aria-hidden>
                <span style={{ width: Math.max(0, Math.min(100, pct)) + "%" }} />
              </span>
            </button>
          );
        })}
      </div>
      {active ? (
        <div className="rp-breakdown">
          <div className="rp-cat-detail">
            <strong>{active.name}</strong>
            <span>
              {members.length} {buyer ? "khách hàng" : "sản phẩm"}
            </span>
          </div>
          <div className="rp-members">
            <table aria-label={"Chi tiết " + active.name}>
              <thead>
                <tr>
                  <th>{buyer ? "Khách hàng" : "Sản phẩm"}</th>
                  <th aria-sort={metric === "count" ? "descending" : undefined}>
                    {buyer ? "Số phiếu" : "SL bán"}
                    {metric === "count" ? " ↓" : ""}
                  </th>
                  <th aria-sort={metric === "amount" ? "descending" : undefined}>
                    Doanh thu{metric === "amount" ? " ↓" : ""}
                  </th>
                </tr>
              </thead>
              <tbody>
                {members.map(([id, m]) => (
                  <tr key={id}>
                    <th scope="row">{m.name}</th>
                    <td>{countText(m.count)}</td>
                    <td>{currency(m.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <p>Chưa có dữ liệu trong kỳ.</p>
      )}
    </section>
  );
}
export function Groups({ r }: { r: Report }) {
  const { customerTotal, itemTotal, buyerDetails, itemDetails } = useMemo(
    () => groupSales(r.orders),
    [r.orders],
  );
  if (!r.orders.length) return null;
  return (
    <details className="rp-groups">
      <summary>Doanh thu theo loại trong kỳ</summary>
      <div className="rp-cat-meta">
        Trước VAT · {date(r.from)} – {date(r.to)} · Chọn một loại để xem chi tiết.
      </div>
      {customerTotal !== itemTotal && (
        <p role="status">
          Doanh thu theo khách hàng tính từ tổng phiếu ({currency(customerTotal)}). Doanh thu theo
          sản phẩm tính từ dòng hàng ({currency(itemTotal)}). Chênh lệch{" "}
          {currency(customerTotal - itemTotal)}.
        </p>
      )}
      <div className="rp-categories">
        <CategoryPanel buyer details={buyerDetails} total={customerTotal} />
        <CategoryPanel details={itemDetails} total={itemTotal} />
      </div>
      {(buyerDetails.has("Chưa phân loại") || itemDetails.has("Chưa phân loại")) && (
        <small>Phiếu thiếu thông tin phân loại được giữ trong nhóm “Chưa phân loại”.</small>
      )}
    </details>
  );
}
