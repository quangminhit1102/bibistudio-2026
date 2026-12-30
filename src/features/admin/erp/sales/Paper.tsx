import { createPortal } from "react-dom";
import { day, money, num, state, type Slip } from "./model";

export function Totals({
  data,
  vat,
}: {
  data: { total: string; subtotal: string; vatAmount: string; vatRate?: number };
  vat: boolean;
}) {
  return (
    <dl className="sale-totals">
      <dt>Tiền hàng</dt>
      <dd>{money(data.subtotal)}</dd>
      {vat && (
        <>
          <dt>VAT {data.vatRate ?? 8}%</dt>
          <dd>{money(data.vatAmount)}</dd>
        </>
      )}
      <dt>Tổng cộng</dt>
      <dd>{money(data.total)}</dd>
    </dl>
  );
}

export function Document({
  slip: s,
  paper = false,
  preview = false,
}: {
  slip: Slip;
  paper?: boolean;
  preview?: boolean;
}) {
  const dual = s.legacy && s.customerSubtotal !== s.subtotal;
  const doc = (
    <article className={paper ? "sale-paper" : "sale-card sale-doc"}>
      <header>
        <strong>{s.company}</strong>
        <span>
          {s.code} {s.revision > 0 && !preview && " · Lần " + s.revision}
        </span>
      </header>
      {paper && <h1>PHIẾU BÁN HÀNG</h1>}
      <header>
        {preview ? <b>BẢN XEM TRƯỚC · CHƯA LƯU</b> : paper ? <b>{state(s)}</b> : null}
        <time>{day(s.day)}</time>
      </header>
      <h2>{s.name}</h2>
      <p>{s.address}</p>
      {s.legacy && (
        <p className="sale-warning">
          Tái dựng / inferred{dual && " — C lịch sử khác tổng dòng"} · Tổng theo khách:{" "}
          {money(s.customerSubtotal)} · Tổng dòng: {money(s.subtotal)}
        </p>
      )}
      {!!s.inferred?.length && <p>Suy ra từ dữ liệu gốc: {s.inferred.join(", ")}</p>}
      <div className="sale-lines">
        <table>
          <thead>
            <tr>
              {["STT", "Mã / Tên hàng", "ĐVT", "SL", "Đơn giá", "Thành tiền"].map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {s.lines.map((l, i) => (
              <tr key={i}>
                <td>{i + 1}</td>
                <td>
                  <small>{l.barcode}</small>
                  {l.name}
                  {!paper && (
                    <small>
                      {
                        {
                          manual: "Nhập tay",
                          excel: "Giá Excel",
                          default: "Giá mặc định",
                          custom: "Giá riêng",
                        }[l.priceSource]
                      }
                      {l.priceCustomerId &&
                        l.priceCustomerId !== s.customerId &&
                        " · Giữ giá khách khác"}
                    </small>
                  )}
                  {l.reportOnly && <small>Chỉ báo cáo · Không trừ kho</small>}
                  {l.price === "0" && <small>Giá 0 lịch sử Excel</small>}
                  {!!l.inferred?.length && <small>Suy ra: {l.inferred.join(", ")}</small>}
                </td>
                <td>{l.unit}</td>
                <td>{num(l.qty)}</td>
                <td>{num(l.price)}</td>
                <td>{num(l.amount!)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <section>
        <Totals data={s} vat={s.vat} />
        <p>
          <b>Bằng chữ:</b> {s.words}
        </p>
        {s.notes && <p>Ghi chú: {s.notes}</p>}
      </section>
      {paper && (
        <footer>
          <div>Người nhận hàng</div>
          <div>Người giao hàng</div>
          <div>Người lập phiếu</div>
        </footer>
      )}
    </article>
  );
  return paper ? createPortal(doc, document.body) : doc;
}
