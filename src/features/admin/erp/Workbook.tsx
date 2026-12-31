import { FileDown, X } from "lucide-react";
import { useState, useRef } from "react";
import { Button } from "../shared/ui/primitives";
import { useAdmin } from "../services/context";
import type { Page, Sku, Line } from "./inventory/model";
type Props = { stock: (rows: Line[]) => boolean };
import { headings, validateRows } from "./validate-rows";
export function Workbook(props: Props) {
  const { http } = useAdmin();
  const [busy, set] = useState(false),
    [error, fail] = useState(""),
    [rows, preview] = useState<Line[]>([]);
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
      const wanted = validateRows(sheets[0].data);
      const result: Line[] = [];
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
            [headings, ["DEMO01", "10"]].map((r) => r.map((value) => ({ value, type: String }))),
          ).toFile("nhap-kho.xlsx");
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
              <p key={i}>{r.code + " · " + r.name + " × " + r.qty}</p>
            ))}
          </div>
          <Button
            onClick={() => {
              if (props.stock(rows)) {
                preview([]);
                fail("");
              } else fail("Không thể áp dụng. Kiểm tra số dòng, mã trùng hoặc yêu cầu đang lưu.");
            }}
          >
            Thêm vào phiếu nhập
          </Button>
          <Button onClick={() => preview([])}>
            <X size={16} aria-hidden /> Hủy nhập
          </Button>
        </section>
      )}
    </div>
  );
}
