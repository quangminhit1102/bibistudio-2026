import { FileDown, X } from "lucide-react";
import { useState, useRef } from "react";
import { Button } from "../shared/ui/primitives";
import { type Draft, type Result } from "./pricing/model";

import { useAdmin } from "../services/context";
import type { Page, Sku, Line } from "./inventory/model";
type Props =
  | { prices: (rows: Draft[]) => boolean; stock?: never }
  | { stock: (rows: Line[]) => boolean; prices?: never };
import { headings, validateRows } from "./validate-rows";
export function Workbook(props: Props) {
  const { http } = useAdmin(),
    price = !!props.prices;
  const [busy, set] = useState(false),
    [error, fail] = useState(""),
    [rows, preview] = useState<(Draft | Line)[]>([]);
  const input = useRef<HTMLInputElement>(null);
  async function read(file: File) {
    set(true);
    fail("");
    preview([]);
    try {
      if (!/\.xlsx$/i.test(file.name) || file.size > 2000000)
        throw Error("Chọn .xlsx tối đa 2 MB.");
      const { unzipSync, strFromU8 } = await import("fflate");
      let bytes = 0;
      const entries = unzipSync(new Uint8Array(await file.arrayBuffer()), {
        filter: (f) => {
          bytes += f.originalSize;
          if (bytes > 8000000) throw Error("Tệp giải nén quá lớn.");
          return f.name.startsWith("xl/worksheets/");
        },
      });
      if (Object.values(entries).some((v) => /<(?:\w+:)?f[\s>]/.test(strFromU8(v))))
        throw Error("Hãy dán giá trị thay cho công thức.");
      const sheets = await (await import("read-excel-file/browser")).default(file);
      if (sheets.length !== 1) throw Error("Chỉ dùng một trang tính.");
      const wanted = validateRows(sheets[0].data, price);
      const result: (Draft | Line)[] = [];
      if (price) {
        const seen = new Set<string>();
        for (let offset = 0; offset < wanted.length; offset += 250) {
          const batch = wanted.slice(offset, offset + 250);
          const data = await http!.request<{
            items: (Result["items"][number] & { source: string })[];
            customers: (Result["customers"][number] & { source: string })[];
            cells: NonNullable<Result["cells"]>;
          }>("/api/erp/prices/lookup", {
            method: "POST",
            body: { rows: batch.map(({ sku, customer }) => ({ sku, customer })) },
          });
          for (const { sku, customer, value, bad } of batch) {
            const item =
              data.items.find((i) => i.source === sku) ??
              bad("Mã sản phẩm không có, trùng hoặc đã ngừng.");
            const buyer = customer
              ? (data.customers.find((i) => i.source === customer) ??
                bad("Mã khách không có, trùng hoặc đã ngừng."))
              : undefined;
            const key = JSON.stringify([item.id, buyer?.id]);
            if (seen.has(key)) bad("Trùng sản phẩm và khách hàng sau khi đối chiếu mã.");
            seen.add(key);
            result.push({
              item,
              customer: buyer,
              price: value,
              cell: data.cells.find((c) => c.customerId === buyer?.id && c.itemId === item.id),
            });
          }
        }
      } else {
        const products = new Map<string, Sku>();
        for (let offset = 0; ;) {
          const page = await http!.request<Page<Sku>>("/api/erp/stock?active=1&offset=" + offset);
          for (const s of page.rows) if (s.code) products.set(s.code, s);
          offset += page.rows.length;
          if (!page.rows.length || (!page.more && offset >= (page.total ?? 0))) break;
        }
        for (const { sku, value, bad } of wanted) {
          const s = products.get(sku) ?? bad("SKU không hoạt động hoặc không tồn tại.");
          result.push({ ...s, itemId: s.id, qty: value });
        }
      }
      preview(result);
    } catch (e) {
      fail(e instanceof Error ? e.message : "Không đọc được Excel.");
    } finally {
      set(false);
    }
  }
  return (
    <div className="v4-import">
      <input
        hidden
        type="file"
        ref={input}
        accept=".xlsx"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void read(f);
        }}
      />
      <Button disabled={busy} onClick={() => input.current?.click()}>
        {busy ? "Đang kiểm tra…" : "Nhập Excel"}
      </Button>
      <Button
        onClick={async () => {
          const write = (await import("write-excel-file/browser")).default;
          await write(
            [
              headings(price),
              ...(price
                ? [
                    ["DEMO01", "", "25000"],
                    ["DEMO01", "KH01", "X"],
                  ]
                : [["DEMO01", "10"]]),
            ].map((r) => r.map((value) => ({ value, type: String }))),
          ).toFile(price ? "bang-gia.xlsx" : "nhap-kho.xlsx");
        }}
      >
        <FileDown size={16} aria-hidden /> Tải mẫu
      </Button>
      {error && <p role="alert">{error}</p>}
      {!!rows.length && (
        <section>
          <strong>Kiểm tra {rows.length} dòng</strong>
          <div style={{ maxHeight: 190, overflow: "auto" }}>
            {rows.map((r, i) => (
              <p key={i}>
                {"item" in r
                  ? [
                      r.item.code,
                      r.item.name,
                      r.customer?.name ?? "Giá mặc định",
                      r.price === "X" ? "Không bán" : r.price === "0" ? "Dùng mặc định" : r.price,
                    ].join(" · ")
                  : r.code + " · " + r.name + " × " + r.qty}
              </p>
            ))}
          </div>
          <Button
            onClick={() => {
              if (props.prices ? props.prices(rows as Draft[]) : props.stock(rows as Line[])) {
                preview([]);
                fail("");
              } else fail("Không thể áp dụng. Kiểm tra số dòng, mã trùng hoặc yêu cầu đang lưu.");
            }}
          >
            {price ? "Áp dụng giá" : "Thêm vào phiếu nhập"}
          </Button>
          <Button onClick={() => preview([])}>
            <X size={16} aria-hidden /> Hủy nhập
          </Button>
        </section>
      )}
    </div>
  );
}
