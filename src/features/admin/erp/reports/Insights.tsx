import { useState } from "react";
import type { Report } from "./model";
import { num } from "../sales/model";
const palette = ["#0b9987", "#5581ce", "#c97a29", "#9770cc", "#ca5875", "#89929f"];
function Shares({
  title,
  entries,
  unit,
}: {
  title: string;
  entries: { name: string; value: number }[];
  unit: string;
}) {
  const ranked = entries.filter((x) => x.value > 0).sort((a, b) => b.value - a.value);
  const total = ranked.reduce((s, x) => s + x.value, 0);
  const top = ranked.slice(0, 5);
  if (ranked.length > 5)
    top.push({ name: "Còn lại", value: ranked.slice(5).reduce((s, x) => s + x.value, 0) });
  let offset = 0;
  const gradient = top
    .map((x, i) => {
      const start = offset;
      offset += (x.value * 100) / total;
      return palette[i] + " " + start + "% " + offset + "%";
    })
    .join(",");
  return (
    <section className="rp-box">
      <h2>{title}</h2>
      {!total ? (
        <p>Chưa có doanh số</p>
      ) : (
        <>
          <div
            className="v4-ring"
            aria-hidden
            style={{ background: "conic-gradient(" + gradient + ")" }}
          >
            <b>
              {((top[0].value * 100) / total).toFixed(1)}%<small>Đứng đầu</small>
            </b>
          </div>
          {top.map((x, i) => (
            <div key={i} className="v4-key">
              <i style={{ background: palette[i] }} />
              <span>{x.name}</span>
              <strong>
                {x.value.toLocaleString("vi-VN", { maximumFractionDigits: 4 })} {unit}
              </strong>
            </div>
          ))}
        </>
      )}
    </section>
  );
}
export function Insights({ r }: { r: Report }) {
  const [q, set] = useState("");
  const buyers = r.customers
    .filter((c) => c.name.toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => Number(b.amount) - Number(a.amount));
  const max = Math.max(1, ...buyers.map((b) => Number(b.amount)));
  return (
    <>
      <div className="v4-insights">
        <section className="rp-box">
          <h2>Doanh thu theo khách hàng</h2>
          <input
            type="search"
            aria-label="Tìm khách trong kỳ"
            placeholder="Tên khách hàng"
            value={q}
            onChange={(e) => set(e.target.value)}
          />
          {buyers.length === 0 && <p>Không tìm thấy khách</p>}
          {buyers.slice(0, 6).map((b, i) => (
            <div className="v4-buyer" key={i}>
              <span>{b.name}</span>
              <strong>{num(b.amount)} ₫</strong>
              <i style={{ width: (Number(b.amount) * 100) / max + "%" }} />
            </div>
          ))}
        </section>
        <Shares
          title="Tỷ trọng số lượng bán"
          entries={r.products.map((p) => ({ name: p.name, value: Number(p.qty) }))}
          unit=""
        />
        <Shares
          title="Tỷ trọng doanh thu sản phẩm"
          entries={r.products.map((p) => ({ name: p.name, value: Number(p.amount) }))}
          unit="₫"
        />
      </div>
    </>
  );
}
