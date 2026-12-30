import { money, num, type Preview } from "./model";
export function Impact({ data: s }: { data: Preview }) {
  return (
    <div className="sale-card">
      <h2>Ảnh hưởng sau khi lưu</h2>
      <p>
        {s.status === "draft"
          ? "Phiếu nháp chưa ghi doanh thu hoặc trừ kho."
          : s.status === "void" || !s.visible
            ? "Không tính vào doanh thu và hàng đã bán."
            : "Tính vào doanh thu và hàng đã bán."}
      </p>
      {s.changeBasis && (
        <p className="sale-warning">
          Chuyển từ số gốc Excel sang tổng dòng.
          <br />
          Doanh thu khách: {money(s.previousCustomer!)} → {money(s.customerSubtotal)}
          <br />
          Doanh thu sản phẩm: {money(s.previousLines!)} → {money(s.subtotal)}
        </p>
      )}
      {s.stock.map((row) => (
        <div key={row.itemId} className={row.short ? "sale-warning" : ""}>
          <b>{row.name}</b> · SL {num(row.demand)} · Tồn kho {num(row.before)} → {num(row.after)}{" "}
          {row.short && " · Thiếu " + num(row.shortage)}
        </div>
      ))}
    </div>
  );
}
