import { Scale, X, RefreshCw, BadgeCheck, ChevronLeft, ChevronRight } from "lucide-react";
import { useState, useEffect } from "react";
import { FileSpreadsheet } from "lucide-react";
import { Button, Modal } from "../../shared/ui/primitives";
import { useAdmin } from "../../services/context";
import { can } from "../../accounts/permissions";
import type { AdminHttpClient } from "@/lib/admin-http";
import { Gate, Grid, Status, Totals, Orders, OrderDetail, Raw } from "./shared";
import { vnDay, usePrivate, value, type Summary, type Order } from "./model";

type Pair = { excel: string | null; erp: string | null; difference: string | null };
const stockLabel = {
  matched: "Khớp",
  different: "Lệch tồn",
  missing_excel: "Thiếu bên Excel",
  missing_erp: "Thiếu bên ERP",
  ambiguous_excel: "Trùng khóa Excel",
  ambiguous_erp: "Trùng khóa ERP",
  ambiguous_both: "Trùng khóa cả hai bên",
};
type Preview = {
  year: string;
  hash: string;
  revision: string;
  issues: {
    sheet: string;
    cell: string;
    tokenOrdinal?: number;
    message: string;
    name: string;
    barcode: string | null;
  }[];
  excel: Summary & { orders: Order[] };
  erp: Summary;
  differences: (Pair & { key: string; field: string })[];
  canStock: boolean;
  stockAvailable: boolean;
  stock: {
    row: number | null;
    status: keyof typeof stockLabel;
    name: string;
    code: string | null;
    ending: string | null;
    erp: string | null;
    difference: string | null;
  }[];
};
type Batch = {
  batchId: string;
  date: string;
  hash: string | null;
  state: number;
  revision: string | null;
  publication: string | null;
  file: string;
  source: string;
  mapping: string;
};
type Comparison = { key: string; expected: string; source: string; actual: string };
type Receipt = {
  live: boolean;
  revision: string;
  published: string | null;
  year?: string;
  exceptions: {
    sheet: string;
    row: number;
    tokenOrdinal?: number;
    key: string | null;
    kind: number;
    qty: string | null;
    expected: string | null;
    actual: string | null;
    reference: string | null;
  }[];
  result: {
    ok: boolean;
    customerSubtotal: string;
    productSubtotal: string;
    discrepancy: string;
    revenueQty: string;
    stockSoldQty: string;
    reportOnlyQty: string;
    reportOnlyAmount: string;
    pending: string[];
    stockMismatches: string[];
    comparisons: Record<"products" | "customerMonths" | "stock", Comparison[]>;
  };
};
export function Reconciliation() {
  const { session } = useAdmin();
  return (
    <Gate reconcile>
      {(http) => (
        <>
          <h1>Đối soát Excel</h1>
          {can(session, "imports", "preview") && can(session, "reports", "view") ? (
            <Upload http={http} />
          ) : (
            <p>Cần quyền xem trước nhập liệu và xem báo cáo để so sánh tệp.</p>
          )}
          <History http={http} />
        </>
      )}
    </Gate>
  );
}
function Upload({ http }: { http: AdminHttpClient }) {
  const [year, setYear] = useState(vnDay().slice(0, 4)),
    [file, setFile] = useState<File>();
  const state = usePrivate<Preview>();
  const valid = file && /\.xls[mx]$/i.test(file.name);
  return (
    <section className="rp-box">
      <h2>
        <FileSpreadsheet size={18} /> So sánh tệp với ERP hiện tại
      </h2>
      <p>
        Chỉ đọc tạm thời .xlsx hoặc .xlsm, không chạy macro, không lưu tệp, không nhập hay phê
        duyệt. Lưu lại sau khi tính công thức trong Excel.
      </p>
      <form
        className="erp-tools"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) void state.run((signal) => http.previewWorkbook(year, file, signal));
        }}
      >
        <label>
          Tệp Excel
          <input
            type="file"
            aria-required="true"
            accept=".xlsx,.xlsm"
            onChange={(e) => {
              state.reset();
              setFile(e.target.files?.[0]);
            }}
          />
        </label>
        <label>
          Năm bán
          <input
            type="number"
            min="1001"
            max="9998"
            value={year}
            required
            onChange={(e) => {
              state.reset();
              setYear(e.target.value);
            }}
          />
        </label>
        <Button variant="primary" type="submit" disabled={!valid} loading={state.loading}>
          <Scale size={16} aria-hidden /> So sánh
        </Button>
        {state.loading && (
          <Button type="button" onClick={state.reset}>
            <X size={16} aria-hidden /> Hủy
          </Button>
        )}
      </form>
      {file && !valid && <p role="alert">Chọn tệp .xlsx hoặc .xlsm.</p>}
      <Status state={state} />
      {state.data && <ComparisonView data={state.data} />}
    </section>
  );
}
function ComparisonView({ data: x }: { data: Preview }) {
  const [order, show] = useState<Order>();
  const [onlyDifferences, filter] = useState(false);
  const [stockExceptions, showExceptions] = useState(false);
  if (x.issues.length)
    return (
      <>
        <p role="alert">Sửa các ô sau trong tệp gốc rồi chọn lại tệp. Hiển thị tối đa 500 lỗi.</p>
        <Grid
          title="Lỗi nguồn"
          rows={x.issues}
          columns={["Ô", "Mục", "Tên / mã", "Cách sửa"]}
          cells={(i) => [
            i.sheet + "!" + i.cell,
            i.tokenOrdinal ?? "—",
            [i.name, i.barcode].filter(Boolean).join(" · "),
            i.message,
          ]}
        />
      </>
    );
  return (
    <>
      <p role="status">
        Đã đọc năm {x.year} · SHA-256 {x.hash}
      </p>
      <h3>Excel · Lịch sử đơn hàng đang hiện</h3>
      <Totals data={x.excel} />
      <h3>ERP · Phiên {x.revision}</h3>
      <Totals data={x.erp} />
      <p>
        Đối chiếu C theo tên khách đã bỏ khoảng trắng hai đầu và tháng, D theo khóa gốc cả năm. Tên
        trùng được cộng chung, không xác nhận danh tính hay chính sách kho. Chênh = Excel − ERP; —
        là thiếu dữ liệu.
      </p>
      <Grid
        title="Khác biệt doanh số"
        rows={x.differences}
        columns={["Tên / khóa", "Chỉ tiêu", "Excel", "ERP", "Chênh"]}
        search={(i) => i.key + " " + i.field}
        cells={(i) => [
          <Raw text={i.key} />,
          i.field,
          value(i.excel),
          value(i.erp),
          value(i.difference),
        ]}
      />
      <label className="erp-tools">
        <input
          type="checkbox"
          checked={onlyDifferences}
          onChange={(e) => filter(e.target.checked)}
        />
        Chỉ xem phiếu Excel lệch C và D
      </label>
      <Orders
        key={String(onlyDifferences)}
        orders={
          onlyDifferences ? x.excel.orders.filter((o) => o.difference !== "0") : x.excel.orders
        }
        select={show}
      />
      {order && (
        <Modal
          wide
          open
          title={order.code}
          description="Dữ liệu tệp, chưa ánh xạ"
          onOpenChange={() => show(undefined)}
        >
          <OrderDetail order={order} />
        </Modal>
      )}
      <h3>Tồn cuối · Không lọc theo năm bán</h3>
      <p>
        So sánh cột G đã lưu với tồn ERP hiện tại theo tên và mã vạch. Không kiểm tra lịch sử nhập
        xuất. Khi trùng tên và mã vạch, từng dòng được giữ riêng để kiểm tra, không tự ghép. Dấu —
        không phải số 0.
      </p>
      {!x.canStock ? (
        <p>Cần quyền xem kho để đối chiếu.</p>
      ) : !x.stockAvailable ? (
        <p role="alert">Không thể đối chiếu tồn cuối. Trang tính “Tồn Kho” bị thiếu hoặc trống.</p>
      ) : (
        <>
          <label className="erp-tools">
            <input
              type="checkbox"
              checked={stockExceptions}
              onChange={(e) => showExceptions(e.target.checked)}
            />
            Chỉ xem tồn chưa khớp
          </label>
          <Grid
            key={String(stockExceptions)}
            title="Tồn cuối theo dòng"
            rows={stockExceptions ? x.stock.filter((i) => i.status !== "matched") : x.stock}
            columns={["Nguồn", "Kết quả", "Tên", "Mã vạch", "Excel", "ERP", "Chênh"]}
            search={(i) => [i.name, i.code, stockLabel[i.status]].join(" ")}
            cells={(i) => [
              i.row === null ? "ERP" : "Tồn Kho!G" + i.row,
              i.status === "matched" ? (
                stockLabel[i.status]
              ) : (
                <strong>{stockLabel[i.status]}</strong>
              ),
              i.name,
              i.code ?? "—",
              value(i.ending),
              value(i.erp),
              value(i.difference),
            ]}
          />
        </>
      )}
    </>
  );
}
function History({ http }: { http: AdminHttpClient }) {
  const [page, set] = useState(1);
  const state = usePrivate<{ rows: Batch[]; more: boolean; revision: string }>(),
    detail = usePrivate<{ batch: Batch; receipt: Receipt }>();
  const { run } = state,
    { reset } = detail;
  useEffect(() => {
    reset();
    void run((signal) => http.request("/api/erp/reconciliation?page=" + page, { signal }));
    return state.reset;
  }, [http, page, run, reset, state.reset]);
  function verify(batch: Batch) {
    void detail.run(async (signal) => ({
      batch,
      receipt: await http.request<Receipt>("/api/erp/reconciliation/verify", {
        signal,
        method: "POST",
        body: { batchId: batch.batchId, hash: batch.hash },
      }),
    }));
  }
  return (
    <section className="rp-box">
      <div className="erp-tools">
        <h2>Lô của tôi</h2>
        <Button
          disabled={state.loading}
          onClick={() => {
            reset();
            void run((signal) => http.request("/api/erp/reconciliation?page=" + page, { signal }));
          }}
        >
          <RefreshCw size={16} aria-hidden /> Làm mới
        </Button>
      </div>
      <p>Chỉ xác minh biên nhận đã có, không tạo lần đối soát mới.</p>
      <Status state={state} />
      {state.data && (
        <>
          <Grid
            title={"Biên nhận · Phiên ERP " + state.data.revision}
            rows={state.data.rows}
            columns={[
              "Thời điểm (UTC)",
              "Nguồn / Ánh xạ",
              "Trạng thái lô",
              "Phiên đối soát",
              "Biên nhận",
            ]}
            cells={(b) => [
              b.date,
              <>
                {b.source} / {b.mapping}
                <small>{b.file.slice(0, 12)}…</small>
              </>,
              b.publication
                ? "Công bố · " + b.publication
                : b.state === 2
                  ? "Đã nhập · bản khác"
                  : b.state === 1
                    ? "Đã chuẩn bị"
                    : "Chưa hoàn tất",
              b.revision ?? "—",
              b.hash ? (
                <Button disabled={detail.loading} onClick={() => verify(b)}>
                  <BadgeCheck size={16} aria-hidden /> Xác minh
                </Button>
              ) : (
                "Chưa có"
              ),
            ]}
          />
          <div className="erp-tools">
            <Button disabled={page === 1} onClick={() => set(page - 1)}>
              <ChevronLeft size={16} aria-hidden /> Trước
            </Button>
            Trang {page}
            <Button disabled={!state.data.more} onClick={() => set(page + 1)}>
              <ChevronRight size={16} aria-hidden /> Tiếp
            </Button>
          </div>
        </>
      )}
      <Status state={detail} />
      {detail.data && (
        <Modal
          wide
          open
          title="Bằng chứng đối soát"
          description="Kết quả tại thời điểm lập biên nhận"
          onOpenChange={reset}
        >
          <Evidence {...detail.data} />
        </Modal>
      )}
    </section>
  );
}
const comparisonLabel = (key: string) =>
  key.replace(/:(received|sold|ending|qty|amount)$/, (_, field: string) => {
    const labels: Record<string, string> = {
      received: "Đã nhập",
      sold: "Đã bán",
      ending: "Tồn cuối",
      qty: "Số lượng",
      amount: "Thành tiền",
    };
    return " · " + labels[field];
  });
function Evidence({ batch, receipt: x }: { batch: Batch; receipt: Receipt }) {
  const r = x.result;
  const [different, filter] = useState(false);
  return (
    <div className="erp-panel rp">
      <p role="status">
        Đã xác minh{" "}
        {x.live ? "với phiên hiện tại" : "bằng chứng lưu trữ, không xác nhận số liệu hiện tại"}.{" "}
        {r.ok ? "Không còn mục chờ trong biên nhận." : "Còn mục cần xử lý."}
      </p>
      <p>
        Phiên đối soát {batch.revision} ·{" "}
        {x.published ? "Công bố ở phiên " + x.published : "Không có công bố theo biên nhận này"} ·
        ERP hiện tại {x.revision}
      </p>
      <details>
        <summary>Dấu vết nguồn</summary>
        <p>Tệp {batch.file}</p>
        <p>Biên nhận {batch.hash}</p>
        <p>
          {batch.source} / {batch.mapping} · {batch.date}
        </p>
      </details>
      <h3>Phiếu hiện · {x.year}</h3>
      <Totals
        data={{
          c: r.customerSubtotal,
          d: r.productSubtotal,
          difference: r.discrepancy,
          qty: r.revenueQty,
        }}
      />
      <p>
        Chỉ báo cáo: {value(r.reportOnlyQty)} đơn vị · {value(r.reportOnlyAmount)} ₫. Lượng bán tính
        kho: {value(r.stockSoldQty)}. Chỉ đối soát tồn cuối, không xác nhận lịch sử kho.
      </p>
      {!r.ok && (
        <p className="rp-alert">
          Kiểm tra lô nguồn: {[...new Set(r.pending), ...r.stockMismatches].join(", ")}
        </p>
      )}
      <Grid
        title="Ngoại lệ"
        rows={x.exceptions}
        columns={["Nguồn", "Loại", "Khóa", "Lượng", "Dự kiến", "Thực tế", "Tham chiếu"]}
        search={(i) => [i.sheet, i.row, i.key, i.reference].join(" ")}
        cells={(i) => [
          i.sheet + "!" + i.row + (i.tokenOrdinal ? " · mục " + i.tokenOrdinal : ""),
          ["Chênh C/D", "Chỉ báo cáo", "Không ghi kho"][i.kind],
          i.key ?? "—",
          value(i.qty),
          value(i.expected),
          value(i.actual),
          i.reference ?? "—",
        ]}
      />
      <label className="erp-tools">
        <input type="checkbox" checked={different} onChange={(e) => filter(e.target.checked)} />
        Chỉ xem dòng chưa khớp
      </label>
      {(["customerMonths", "products", "stock"] as const).map((k, j) => (
        <Grid
          key={k + String(different)}
          title={["Khách × tháng", "Khóa sản phẩm", "Kho · Kiểm tra cuối kỳ"][j]}
          rows={
            different
              ? r.comparisons[k].filter((i) => i.expected !== i.actual || i.source !== i.actual)
              : r.comparisons[k]
          }
          columns={["Khóa", "Dự kiến", "Nguồn", "Thực tế"]}
          search={(i) => comparisonLabel(i.key)}
          cells={(i) => [
            <Raw text={comparisonLabel(i.key)} />,
            value(i.expected),
            value(i.source),
            value(i.actual),
          ]}
        />
      ))}
    </div>
  );
}
