import { useMemo, useState } from "react";
import { List, ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Search } from "lucide-react";
import { reportUnits, reportDecimal, compareReportValues, type Report } from "./model";
import { money, num } from "../sales/model";

const pageSize = 8;
function fold(text: string) {
  return text
    .toLocaleLowerCase("vi")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replaceAll("đ", "d")
    .trim();
}
type Metric = "qty" | "amount";
function Ranking({ r, product = false }: { r: Report; product?: boolean }) {
  const [metric, choose] = useState<Metric>(product ? "qty" : "amount");
  const [query, search] = useState(""),
    [limit, setLimit] = useState("");
  const [ascending, sort] = useState(false),
    [page, go] = useState(0);
  const subject = product ? "sản phẩm" : "khách hàng";
  const title = product ? "Xếp hạng sản phẩm" : "Doanh thu theo khách hàng";
  const label = metric === "qty" ? "Số lượng" : "Doanh thu";
  const ranked = useMemo(() => {
    const rows = product
      ? r.products.map((p) => ({ code: p.key, name: p.name, value: p[metric] }))
      : r.customers.map((c) => ({ code: c.code, name: c.name, value: c.amount }));
    const q = fold(query);
    return rows
      .filter((x) => !q || fold((x.code ?? "") + " " + x.name).includes(q))
      .sort(
        (a, b) =>
          compareReportValues(b.value, a.value) ||
          a.name.localeCompare(b.name, "vi") ||
          compareReportValues(a.code ?? "", b.code ?? ""),
      );
  }, [metric, product, query, r]);
  // Top N always selects the largest values. Reversing the view retains their ranks.
  const count = Math.min(ranked.length, Number(limit) || ranked.length);
  const start = page * pageSize,
    end = Math.min(start + pageSize, count);
  const peak = Math.max(0, Number(ranked[0]?.value ?? 0));
  const visible = Array.from({ length: end - start }, (_, i) =>
    ascending ? count - start - i : start + i + 1,
  );
  const Arrow = ascending ? ArrowUp : ArrowDown;
  return (
    <section className="rp-box rp-rank" aria-label={title}>
      <div className="rp-rank-head">
        <h2>{title}</h2>
        {product && (
          <select
            aria-label="Xếp hạng theo"
            value={metric}
            onChange={(e) => {
              choose(e.target.value === "qty" ? "qty" : "amount");
              go(0);
            }}
          >
            <option value="qty">Số lượng bán</option>
            <option value="amount">Doanh thu trước VAT</option>
          </select>
        )}
      </div>
      <div className="rp-controls">
        <div>
          <Search size={16} aria-hidden />
          <input
            type="search"
            aria-label={product ? "Lọc xếp hạng sản phẩm" : "Tìm khách trong kỳ"}
            placeholder={product ? "Tên hoặc mã hàng" : "Tên hoặc mã khách"}
            value={query}
            onChange={(e) => {
              search(e.target.value);
              go(0);
            }}
          />
        </div>
        <label>
          Top{" "}
          <input
            type="number"
            min="1"
            inputMode="numeric"
            placeholder="Tất cả"
            aria-label={"Top " + subject}
            value={limit}
            onChange={(e) => {
              const n = e.target.valueAsNumber;
              setLimit(Number.isSafeInteger(n) && n > 0 ? String(n) : "");
              go(0);
            }}
          />
        </label>
      </div>
      {count === 0 ? (
        <p role="status">Không có {subject} phù hợp.</p>
      ) : (
        <>
          <table aria-label={title}>
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">{product ? "Sản phẩm" : "Khách hàng"}</th>
                <th scope="col" aria-sort={ascending ? "ascending" : "descending"}>
                  <button
                    type="button"
                    aria-label={
                      "Sắp xếp " +
                      subject +
                      " theo " +
                      label.toLowerCase() +
                      " " +
                      (ascending ? "giảm dần" : "tăng dần")
                    }
                    onClick={() => {
                      sort(!ascending);
                      go(0);
                    }}
                  >
                    {label} <Arrow size={15} />
                  </button>
                </th>
              </tr>
            </thead>
            <tbody>
              {visible.map((rank) => {
                const x = ranked[rank - 1];
                return (
                  <tr key={rank}>
                    <td>{rank}</td>
                    <th scope="row">
                      <span>{x.name}</span>
                      {x.code && <small>Mã {x.code}</small>}
                    </th>
                    <td>
                      <div className={metric === "amount" ? "rp-plot rp-currency" : "rp-plot"}>
                        <span aria-hidden>
                          <i
                            style={{
                              width: peak ? Math.max(0, Number(x.value) / peak) * 100 + "%" : "0%",
                              background: product ? "var(--rp-1)" : "var(--rp-0)",
                            }}
                          />
                        </span>
                        <strong>{metric === "qty" ? num(x.value) : money(x.value)}</strong>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="rp-pages">
            <span aria-live="polite">
              {start + 1}–{end} / {count} {subject}
            </span>
            {limit && (
              <button
                type="button"
                aria-label={"Xem tất cả " + subject}
                onClick={() => {
                  setLimit("");
                  go(0);
                }}
              >
                <List size={16} /> Tất cả
              </button>
            )}
            <button
              type="button"
              aria-label={"Trang trước " + subject}
              disabled={!page}
              onClick={() => go(page - 1)}
            >
              <ChevronLeft size={16} />
            </button>
            <button
              type="button"
              aria-label={"Trang sau " + subject}
              disabled={end === count}
              onClick={() => go(page + 1)}
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </>
      )}
    </section>
  );
}
function Shares({ products, metric }: { products: Report["products"]; metric: Metric }) {
  const ranked = products
    .filter((p) => Number(p[metric]) > 0)
    .sort((a, b) => compareReportValues(b[metric], a[metric]));
  const total = ranked.reduce((s, p) => s + reportUnits(p[metric]), 0n);
  const top = ranked
    .slice(0, 5)
    .map((p, i) => ({ name: p.name, value: p[metric], color: "var(--rp-" + i + ")" }));
  if (ranked.length > 5)
    top.push({
      name: "Các sản phẩm khác",
      value: reportDecimal(total - top.reduce((s, x) => s + reportUnits(x.value), 0n)),
      color: "#98a2b1",
    });
  const share = (value: string) => Number(reportUnits(value)) / Number(total);
  let offset = 0;
  const gradient = top
    .map((x) => {
      const start = offset;
      offset += share(x.value) * 100;
      return x.color + " " + start + "% " + offset + "%";
    })
    .join(",");
  return (
    <section className="rp-box">
      <h2>
        {metric === "qty"
          ? "Sản phẩm nào bán được nhiều nhất?"
          : "Sản phẩm nào mang về nhiều doanh thu nhất?"}
      </h2>
      <small>
        {metric === "qty"
          ? "Tỷ lệ trên tổng số lượng bán trong kỳ"
          : "Tỷ lệ trên doanh thu sản phẩm trước VAT trong kỳ"}
      </small>
      {!total ? (
        <p>Chưa có doanh số</p>
      ) : (
        <div className="rp-composition">
          <div
            className="rp-donut"
            aria-hidden
            style={{ background: "conic-gradient(" + gradient + ")" }}
          >
            <b>
              {ranked.length}
              <small>mã hàng</small>
            </b>
          </div>
          <ol>
            {top.map((x, i) => (
              <li key={i}>
                <i style={{ background: x.color }} />
                <span>
                  {x.name}
                  <small>{metric === "qty" ? num(x.value) + " đơn vị" : money(x.value)}</small>
                </span>
                <strong>
                  {share(x.value).toLocaleString("vi-VN", {
                    style: "percent",
                    minimumFractionDigits: 1,
                    maximumFractionDigits: 1,
                  })}
                </strong>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}
export function Insights({ r }: { r: Report }) {
  return (
    <>
      <div className="rp-duo">
        <Ranking r={r} />
        <Ranking r={r} product />
      </div>
      <div className="rp-duo">
        <Shares products={r.products} metric="qty" />
        <Shares products={r.products} metric="amount" />
      </div>
    </>
  );
}
