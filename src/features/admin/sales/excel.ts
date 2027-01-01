import {saveExcel} from "../shared/lib/save-excel";
import type { SheetData, CellObject } from "write-excel-file/browser";
import type { PrintDraft } from "./print-draft";
import type { OrderAmounts } from "./print-document";
export function deliverySheet(d: PrintDraft, a: OrderAmounts) {
  const data: SheetData = [];
  const line = (value: string, bold = false) =>
    data.push([
      { value, type: String, columnSpan: 7, fontWeight: bold ? "bold" : undefined, wrap: true },
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
  line(d.company, true);
  line(d.companyAddress);
  line(d.phone);
  line(d.title, true);
  line([d.number, d.date.split("-").reverse().join("/")].filter(Boolean).join(" · "));
  line("Khách hàng: " + d.customer, true);
  line("Địa chỉ: " + d.customerAddress);
  if (d.invoice) {
    line("Thông tin xuất hóa đơn", true);
    for (const [k, v] of invoiceRows(d.invoice)) line(k + ": " + v);
  }
  data.push(
    ["STT", "Mã hàng", "Sản phẩm", "Đơn vị", "Số lượng", "Đơn giá", "Thành tiền"].map(
      (value): CellObject => ({
        value,
        fontWeight: "bold",
        backgroundColor: "#324C45",
        textColor: "#FFFFFF",
        align: "center",
      }),
    ),
  );
  function amount(raw: string | number): CellObject {
    const value = Number(raw);
    if (
      !Number.isFinite(value) ||
      (String(raw).replace(/\.0+$/, "").replace(/\D/g, "").length > 15 &&
        !Number.isSafeInteger(value))
    )
      return { value: String(raw), type: String };
    return {
      value,
      type: Number,
      format: Number.isInteger(value) ? "#,##0" : "#,##0.##########",
      align: "right",
    };
  }
  d.items.forEach((l, i) => {
    const cells: CellObject[] = [
      { value: i + 1 },
      { value: l.code, type: String },
      { value: l.name, type: String, wrap: true },
      { value: l.unit },
      amount(l.quantity),
      amount(l.price),
      amount(a.amounts[i]),
    ];
    data.push(cells.map((cell) => ({ ...cell, backgroundColor: i % 2 ? "#EFF3F1" : "#FFFFFF" })));
  });
  function sum(label: string, n: string) {
    const style = { backgroundColor: "#E1EBE4", fontWeight: "bold" as const };
    data.push([
      null,
      null,
      null,
      null,
      null,
      { value: label, ...style },
      { ...amount(n), ...style },
    ]);
  }
  sum("Tổng", a.subtotal);
  if (d.vat) sum(d.vatRate + "% VAT", a.vatAmount);
  sum("Thành tiền", a.total);
  line("Bằng chữ: " + a.words);
  data.push(
    [],
    [
      { value: d.receiverRole, columnSpan: 3 },
      null,
      null,
      null,
      { value: d.issuerRole, columnSpan: 3 },
      null,
      null,
    ],
    [
      { value: d.receiverName, columnSpan: 3 },
      null,
      null,
      null,
      { value: d.issuerName, columnSpan: 3 },
      null,
      null,
    ],
  );
  return data;
}
import { invoiceRows } from "../erp/Invoice";
export async function exportDelivery(d: PrintDraft, a: OrderAmounts) {

  const name =
    d.customer
      .replace(/[\\/:*?"<>|]/g, "-")
      .trim()
      .slice(0, 90) || "khach-hang";
return saveExcel("phieu-giao-hang-" + name + "-" + d.date.split("-").reverse().join("") + ".xlsx",async()=>{
 const write = (await import("write-excel-file/browser")).default;
 return write(deliverySheet(d, a), {
    columns: [6, 20, 35, 10, 11, 16, 18].map((width) => ({ width })),
  }).toBlob()})}
