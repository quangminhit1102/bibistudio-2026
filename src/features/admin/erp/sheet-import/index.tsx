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
type Props = { kind: Kind; onSuccess: () => void };
type Preview = {
  cleanup?: Target[];
  headers: string[];
  rows: { row: number; values: string[] }[];
  count: number;
  hash: string;
  token: string | null;
  errors: { sheet: string; row: number; column: string; value: string; message: string }[];
};
const titles = { customers: "khách hàng", items: "sản phẩm", sales: "phiếu nháp" };
const help = {
  customers:
    "ERP cấp mã KH tự động. Mã Excel vẫn dùng để nhập phiếu. Nhập mã, tên, loại (Cá nhân, Công ty hoặc Nhà sách) và VAT (Có hoặc Không). Khác mã sẽ tạo khách riêng, kể cả khi trùng tên.",
  items:
    "ERP cấp mã SP tự động. SKU từ Excel vẫn dùng để nhập phiếu. Định dạng cột mã là văn bản. Nhập mã SKU, tên, đơn vị và giá mặc định dương. Định dạng mã vạch là văn bản để giữ số 0 đầu.",
  sales:
    "ERP cấp mã PMH tự động. Các dòng cùng mã nhóm phải cùng ngày (năm-tháng-ngày), mã khách, VAT (Có hoặc Không) và ghi chú. Nhập SKU, số lượng và đơn giá dương. Phiếu nháp chưa trừ kho. Không nhập lại giao dịch từ sổ Excel gốc.",
};
const errorHeaders = ["Trang tính", "Dòng", "Cột", "Giá trị", "Cách sửa"];
function download(file: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = name + ".xlsx";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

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
              <th scope="row">{first}</th>
              {values.map((v, j) => (
                <td key={j}>{v || "-"}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function SheetImport({ kind, onSuccess }: Props) {
  const { session, http } = useAdmin();
  const resource = kind === "items" ? "sales_items" : kind;
  if (
    !http ||
    session?.kind !== "http" ||
    !["view", "create", "import"].every((p) => canCode(session, resource + "." + p))
  )
    return null;
  const storageKey = "erp-sheet:" + session.userId + ":" + kind;
  return <Importer key={storageKey} {...{ storageKey, http, kind, onSuccess }} />;
}

function Importer({
  storageKey,
  http,
  kind,
  onSuccess,
}: Props & { storageKey: string; http: AdminHttpClient }) {
  const path = "/api/erp/sheet-import/" + kind + "/";
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<Preview>();
  const [pending, setPending] = useState(() => sessionStorage.getItem(storageKey));
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);
  const errors =
    preview?.errors.map((e) => [e.sheet, String(e.row), e.column, e.value, e.message]) ?? [];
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
    onSuccess();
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
        className="erp-sheet-modal"
        title={"Import Excel · " + titles[kind]}
        description="Chỉ tạo mới, không ghi đè. Nếu có lỗi, toàn bộ tệp sẽ không được nhập."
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
                Mẫu .xlsx tối đa 1 MiB, {kind === "sales" ? 2000 : 500} dòng. Dùng văn bản cho mã và
                điện thoại. Không dùng công thức.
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
                  kiểm thử, nhập khách hàng và sản phẩm trước phiếu.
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
                    <div className="erp-tools">
                      <Button
                        variant="primary"
                        disabled={!!busy || !preview.token}
                        loading={busy === "commit"}
                        onClick={() => run("commit")}
                      >
                        Xác nhận nhập {preview.count} {titles[kind]}
                      </Button>
                    </div>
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
