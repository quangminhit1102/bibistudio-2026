import { ExcelDialog } from "../excel-jobs/Dialog";
import { useLimits } from "../excel-jobs/useExcelJob";
import { download } from "../excel-jobs/client";
import { priceChanged, type Draft } from "../pricing/model";
import { DeletionProvider } from "../Deletion";
import { deletionContext, type Target } from "../useDeletion";
import { useContext, useEffect, useRef, useState } from "react";
import { Download, FileSpreadsheet } from "lucide-react";
import { AdminHttpError, encodeBase64, type AdminHttpClient } from "@/lib/admin-http";
import { canCode } from "../../accounts/permissions";
import { useAdmin } from "../../services/context";
import { Button, Modal } from "../../shared/ui/primitives";
import "../workspace.css";
import "./sheet.css";

type Kind = "customers" | "items" | "sales";
type Props =
  | { kind: Kind; onSuccess: () => void; onPrices?: never }
  | { kind: "prices"; onPrices: (rows: Draft[]) => boolean; onSuccess?: () => void };
type Preview = {
  drafts?: Draft[];
  cleanup?: Target[];
  headers: string[];
  rows: { row: number; values: string[] }[];
  count: number;
  hash: string;
  token: string | null;
  errors: { sheet: string; row: number; column: string; value: string; message: string }[];
};
const titles = {
  prices: "dòng giá",
  customers: "khách hàng",
  items: "sản phẩm",
  sales: "phiếu nháp",
};
const help = {
  prices:
    "Nhập mã ERP hoặc mã trong tệp Excel gốc. Để trống mã khách để sửa giá mặc định. Với khách cụ thể, nhập X để ngừng bán hoặc 0 để dùng lại giá mặc định.",
  customers:
    "ERP cấp mã KH tự động. Mã Excel vẫn dùng để nhập phiếu. Nhập mã, tên, loại (Cá nhân, Công ty hoặc Nhà sách) và VAT (Có hoặc Không). Khác mã sẽ tạo khách riêng, kể cả khi trùng tên. Mẫu 9 cột cũ vẫn dùng được. Mẫu mới có 4 cột tùy chọn (J–M) cho tên công ty, địa chỉ công ty, mã số thuế dạng văn bản và email nhận hóa đơn. Ngăn cách nhiều email bằng dấu phẩy hoặc chấm phẩy.",
  items:
    "ERP tự cấp mã sản phẩm. Giữ mã nguồn và mã vạch ở dạng văn bản để không mất số 0 đầu. Cột F bắt buộc nhập Loại sản phẩm. Dùng mã nguồn để nhập phiếu.",
  sales:
    "ERP cấp mã PMH tự động. Các dòng cùng mã nhóm phải cùng ngày (năm-tháng-ngày), mã khách, VAT (Có hoặc Không) và ghi chú. Nhập SKU, số lượng và đơn giá dương. Phiếu nháp chưa trừ kho. Không nhập lại giao dịch từ sổ Excel gốc.",
};
const errorHeaders = ["Trang tính", "Dòng", "Cột", "Giá trị", "Cách sửa"];
function Cleanup({ rows }: { rows: Target[] }) {
  const start = useContext(deletionContext);
  return start && rows.length ? (
    <Button onClick={() => start(rows)}>
      Xem và xóa vĩnh viễn {rows.length} bản ghi cũ đang giữ mã
    </Button>
  ) : null;
}
function Grid({ headers, rows }: { headers: string[]; rows: string[][] }) {
  return (
    <div className="erp-scroll" tabIndex={0}>
      <table>
        <thead>
          <tr>
            {headers.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([first, ...values], i) => (
            <tr key={i}>
              <th scope="row" data-label={headers[0]}>
                {first}
              </th>
              {values.map((v, j) => (
                <td key={j} data-label={headers[j + 1]}>
                  {v || "-"}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function SheetImport(props: Props) {
  const { kind } = props;
  const { session, http } = useAdmin();
  const resource = kind === "items" ? "sales_items" : kind;
  if (
    !http ||
    session?.kind !== "http" ||
    !(
      kind === "prices"
        ? ["pricing.update", "pricing.view", "customers.view", "sales_items.view"]
        : ["view", "create", "import"].map((p) => resource + "." + p)
    ).every((p) => canCode(session, p))
  )
    return null;
  const storageKey = "erp-sheet:" + session.userId + ":" + kind;
  return <Importer key={storageKey} {...props} storageKey={storageKey} http={http} />;
}

function Importer({
  storageKey,
  http,
  kind,
  onSuccess,
  onPrices,
}: Props & { storageKey: string; http: AdminHttpClient }) {
  const { config, failed, reload } = useLimits(http);
  const pricing = kind === "prices";
  const path = "/api/erp/sheet-import/" + kind + "/";
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<Preview>();
  const [pending, setPending] = useState(() =>
    pricing ? null : sessionStorage.getItem(storageKey),
  );
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);
  if (!pending && !open) {
    if (failed) return <Button onClick={reload}>Thử tải lại giới hạn Excel</Button>;
    if (config === undefined) return <Button disabled>Import Excel</Button>;
    if (config?.limits[kind])
      return (
        <ExcelDialog
          kind={kind}
          help={help[kind]}
          config={config}
          http={http}
          onSuccess={() => onSuccess?.()}
          template={(signal) => http.downloadSheetTemplate(kind, signal)}
        />
      );
  }
  const errors =
    preview?.errors.map((e) => [e.sheet, String(e.row), e.column, e.value, e.message]) ?? [];
  const invalidRows = new Set(preview?.errors.map((e) => e.row)).size;
  const changes = preview?.drafts?.filter(priceChanged) ?? [];
  function confirm() {
    if (!pricing) {
      void run("commit");
      return;
    }
    if (!changes.length || errors.length) return;
    if (!onPrices(changes)) {
      setError("Chưa thể lưu. Hãy kiểm tra yêu cầu đang xử lý.");
      return;
    }
    setFile(undefined);
    setPreview(undefined);
    setOpen(false);
  }
  function clearPending() {
    sessionStorage.removeItem(storageKey);
    setPending(null);
  }
  function finish(count: number) {
    const expected = sessionStorage.getItem(storageKey)?.split(":")[1];
    if (!Number.isSafeInteger(count) || count < 1 || (expected && Number(expected) !== count))
      throw new Error("INVALID_IMPORT_RESULT");
    clearPending();
    setFile(undefined);
    setPreview(undefined);
    setDone("Đã nhập " + count + " " + titles[kind] + ".");
    onSuccess?.();
  }
  async function run(action: "preview" | "commit" | "template" | "errors" | "reconcile") {
    if (running.current) return;
    const controller = new AbortController();
    running.current = controller;
    const { signal } = controller;
    setBusy(action);
    setError("");
    const post = <T,>(body: unknown) =>
      http.request<T>(path + action, { method: "POST", body, signal, retryOnUnauthorized: false });
    try {
      if (action === "template") {
        const blob = await http.downloadSheetTemplate(kind, signal);
        if (!signal.aborted) download(blob, "mau-" + kind);
      } else if (action === "errors") {
        const { default: write } = await import("write-excel-file/browser");
        const blob = await write(
          [errorHeaders, ...errors].map((row) => row.map((value) => ({ type: String, value }))),
          { sheet: "Lỗi", columns: errorHeaders.map(() => ({ width: 28 })) },
        ).toBlob();
        if (!signal.aborted) download(blob, "loi-" + kind);
      } else if (action === "reconcile") {
        const { saved } = await post<{ saved: { count: number } | null }>({
          hash: pending?.split(":")[0],
        });
        if (signal.aborted) return;
        if (saved !== null) finish(saved.count);
        else {
          clearPending();
          setError("Chưa thấy kết quả. Chỉ thử lại đúng tệp đã kiểm tra để tránh nhập trùng.");
        }
      } else if (file) {
        const data = await encodeBase64(file);
        if (signal.aborted) return;
        if (action === "preview") {
          setPreview(undefined);
          const result = await post<Preview>({ file: data });
          if (!signal.aborted) setPreview(result);
        } else if (preview?.token && !preview.errors.length) {
          sessionStorage.setItem(storageKey, preview.hash + ":" + preview.count);
          const result = await post<{ count: number }>({ file: data, token: preview.token });
          if (!signal.aborted) finish(result.count);
        }
      }
    } catch (e) {
      if (signal.aborted) return;
      const known = e instanceof AdminHttpError && e.status < 500 && ![408, 429].includes(e.status);
      if (action === "commit" && preview) {
        if (!known) {
          setPending(preview.hash);
          return;
        }
        clearPending();
        setPreview(undefined);
      }
      setError(known ? e.message : "Không thể hoàn tất. Vui lòng thử lại.");
    } finally {
      running.current = null;
      if (!signal.aborted) setBusy("");
    }
  }
  return (
    <>
      <Button ref={trigger} onClick={() => setOpen(true)}>
        <FileSpreadsheet size={16} />
        Import Excel
      </Button>
      <Modal
        open={open}
        onOpenChange={(v) => {
          if (!busy) {
            setOpen(v);
            if (!v) {
              setDone("");
              setError("");
            }
          }
        }}
        returnFocus={trigger}
        wide
        className={pricing ? "erp-sheet-modal erp-price-sheet" : "erp-sheet-modal"}
        title={"Import Excel · " + (pricing ? "Bảng giá theo khách hàng" : titles[kind])}
        description={
          (pricing ? "Chỉ cập nhật các giá thay đổi." : "Chỉ tạo mới, không ghi đè.") +
          " Nếu có lỗi, toàn bộ tệp sẽ không được nhập."
        }
      >
        <div className="a-dialog-body erp-panel">
          {done ? (
            <p role="status">{done}</p>
          ) : pending ? (
            <>
              <div role="alert" className="a-error">
                Chưa rõ kết quả. Tra cứu trước khi nhập tiếp.
              </div>
              <Button loading={!!busy} onClick={() => run("reconcile")}>
                Tra cứu kết quả
              </Button>
            </>
          ) : (
            <>
              <p>{help[kind]}</p>
              <p>
                Mẫu .xlsx tối đa 1 MiB, {pricing ? 1000 : kind === "sales" ? 2000 : 500} dòng. Dùng
                văn bản cho mã
                {pricing ? "" : " và điện thoại"}. Không dùng công thức.
              </p>
              <div className="erp-tools">
                <Button
                  disabled={!!busy}
                  loading={busy === "template"}
                  onClick={() => run("template")}
                >
                  <Download size={16} />
                  Tải mẫu Excel
                </Button>
                <small>
                  Mẫu có dữ liệu DEMO. Xóa các dòng mẫu trước khi nhập thật. Khi thử trên môi trường
                  kiểm thử, nhập khách hàng và sản phẩm trước{pricing ? " bảng giá" : " phiếu"}.
                </small>
                <input
                  type="file"
                  accept=".xlsx"
                  aria-label="Tệp Excel"
                  disabled={!!busy}
                  onChange={(e) => {
                    const selected = e.target.files?.[0];
                    setError("");
                    setPreview(undefined);
                    if (selected && (!/\.xlsx$/i.test(selected.name) || selected.size > 1048576)) {
                      setFile(undefined);
                      setError("Chọn tệp .xlsx tối đa 1 MiB.");
                    } else setFile(selected);
                  }}
                />
                <Button
                  disabled={!file || !!busy}
                  loading={busy === "preview"}
                  onClick={() => run("preview")}
                >
                  Kiểm tra và xem trước
                </Button>
              </div>
              {file && <p>{file.name}</p>}
              {preview && (
                <strong role="status">
                  {preview.rows.length} dòng dữ liệu · {preview.rows.length - invalidRows} hợp lệ ·{" "}
                  {invalidRows} dòng lỗi
                </strong>
              )}
              {preview &&
                (errors.length ? (
                  <>
                    {preview.cleanup?.length ? (
                      <DeletionProvider onRemoved={() => void run("preview")}>
                        <Cleanup rows={preview.cleanup} />
                      </DeletionProvider>
                    ) : null}
                    <div className="erp-tools">
                      <span role="alert" className="a-error">
                        {errors.length} lỗi cần sửa
                      </span>
                      <Button
                        disabled={!!busy}
                        loading={busy === "errors"}
                        onClick={() => run("errors")}
                      >
                        <Download size={16} />
                        Tải danh sách lỗi
                      </Button>
                    </div>
                    <Grid headers={errorHeaders} rows={errors} />
                  </>
                ) : (
                  <>
                    <Grid
                      headers={["Dòng", ...preview.headers]}
                      rows={preview.rows.map((r) => [String(r.row), ...r.values])}
                    />
                    {pricing && !changes.length ? (
                      <p>Giá trong tệp trùng với bảng giá hiện tại. Không có thay đổi cần lưu.</p>
                    ) : (
                      <div className="erp-tools">
                        <Button
                          variant="primary"
                          disabled={!!busy || (!pricing && !preview.token)}
                          loading={busy === "commit"}
                          onClick={confirm}
                        >
                          Xác nhận nhập {pricing ? changes.length : preview.count} {titles[kind]}
                        </Button>
                      </div>
                    )}
                  </>
                ))}
            </>
          )}
          {error && (
            <div role="alert" className="a-error">
              {error}
            </div>
          )}
        </div>
      </Modal>
    </>
  );
}
