import { Review } from "./Review";
import { useEffect, useRef, useState, type RefObject } from "react";
import { FileSpreadsheet } from "lucide-react";
import { Button, Modal } from "../../shared/ui/primitives";
import type { AdminHttpClient } from "@/lib/admin-http";
import {
  api,
  download,
  receiptOf,
  sameForm,
  type Job,
  type Kind,
  type Config,
  type StockTarget,
} from "./client";
import { useExcelJob } from "./useExcelJob";
import "../sheet-import/sheet.css";
import "./dialog.css";

type Props = {
  kind: Kind;
  config: Config;
  http: AdminHttpClient;
  target?: StockTarget;
  help?: string;
  template: (signal: AbortSignal) => Promise<Blob>;
  onSuccess: (preserveForm: boolean) => void;
};
const titles = {
  sales: "phiếu nháp",
  stock: "dòng nhập kho",
  prices: "dòng giá",
  customers: "khách hàng",
  items: "sản phẩm",
};
export function ExcelDialog(props: Props) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, set] = useState(false);
  return (
    <>
      <Button ref={trigger} onClick={() => set(true)}>
        <FileSpreadsheet size={16} />
        {props.kind === "stock" ? "Nhập Excel" : "Import Excel"}
      </Button>
      {open && (
        <Session
          key={JSON.stringify(props.target)}
          {...props}
          trigger={trigger}
          close={() => set(false)}
        />
      )}
    </>
  );
}
function Session({
  http,
  config,
  kind,
  target: initialTarget,
  help,
  template,
  trigger,
  close,
  onSuccess,
}: Props & { trigger: RefObject<HTMLButtonElement | null>; close: () => void }) {
  const [target] = useState(initialTarget);
  const c = useExcelJob(http, kind, config, target);
  const { job, busy, uncertain } = c;
  const receipt = job && receiptOf(job);
  const saving =
    busy === "Đang lưu lựa chọn" ||
    busy === "Đang lưu toàn bộ" ||
    busy === "Đang kiểm tra kết quả" ||
    uncertain;
  const summary = job?.summary;
  const noop = kind === "prices" && job?.state === "ready" && summary?.changed === 0;
  const snapshot = job?.target;
  const separate = !!target && !sameForm(target, snapshot);
  function leave() {
    if (saving) return;
    close();
    if (c.saved) onSuccess(separate);
  }
  return (
    <Modal
      open
      wide
      onOpenChange={(v) => {
        if (!v) leave();
      }}
      returnFocus={trigger}
      title={"Import Excel · " + titles[kind]}
      description={
        config.rowSelection
          ? "Chỉ ghi các dòng đã chọn sau khi xác nhận. Ô trống ở trường tùy chọn giữ nguyên dữ liệu cũ."
          : "Chỉ ghi sau khi xác nhận. Một dòng lỗi sẽ chặn cả tệp."
      }
      className="erp-sheet-modal erp-price-sheet"
    >
      <div className="a-dialog-body erp-panel excel-job">
        {!job && (
          <>
            <p>{help}</p>
            <p>
              .xlsx · tối đa {config.maxBytes.toLocaleString("vi")} byte ·{" "}
              {config.limits[kind]?.toLocaleString("vi")} dòng. Dùng văn bản cho mã, không dùng công
              thức. Xóa dòng mẫu trước khi nhập.
            </p>
          </>
        )}
        {(!job || job.missingParts.length > 0) && !uncertain && (
          <p>{job ? "Chọn lại đúng tệp để tiếp tục" : "Chọn tệp để kiểm tra và xem trước"}</p>
        )}
        <div role="status" aria-live="polite">
          <strong>{busy}</strong>
          {job && !receipt && (
            <p>
              Đã nhận {job.bytes} / {job.size} byte
              {job.total > 0 &&
                (summary?.phase === "reading" ? " · Đã đọc " : " · Đã kiểm tra ") +
                  job.checked +
                  " / " +
                  job.total +
                  " dòng"}
            </p>
          )}
          {receipt && (
            <p>
              {c.saved ? "Đã nhập" : "Tệp đã nhập"} {receipt.count} {titles[kind]} · Biên nhận{" "}
              {receipt.operationId}
              {receipt.selected != null && (
                <>
                  <br />
                  Đã chọn {receipt.selected}/{receipt.total} dòng Excel · Cập nhật {receipt.updated}{" "}
                  · Bỏ qua {receipt.total - receipt.selected}
                </>
              )}
            </p>
          )}
        </div>
        {c.error && (
          <p className="a-error" role="alert">
            {c.error}
          </p>
        )}
        {snapshot && (
          <section>
            {separate && (
              <p>Bạn đang xem phiên khác. Khi lưu, hệ thống sẽ giữ nguyên biểu mẫu hiện tại.</p>
            )}
            <strong>
              {snapshot.action === "edit"
                ? "Sửa nháp " + snapshot.id + " · Lần " + snapshot.revision
                : "Lập phiếu nhập"}{" "}
              · {snapshot.day}
            </strong>
            <p>
              Biểu mẫu đã lưu của phiên · {snapshot.reason} · {snapshot.notes}
            </p>
            {!!snapshot.lines.length && (
              <details>
                <summary>{snapshot.lines.length} dòng nhập tay trước Excel</summary>
                {snapshot.lines.map((line, i) => (
                  <p key={i}>
                    {line.itemId} × {line.qty}
                  </p>
                ))}
              </details>
            )}
          </section>
        )}
        {receipt &&
          kind === "stock" &&
          receipt.ids?.map((id, i) => (
            <a
              key={id}
              href={"/admin/erp/receipts?record=" + encodeURIComponent(id)}
              target="_blank"
              rel="noopener noreferrer"
            >
              Xem phiếu nhập {i + 1}
            </a>
          ))}
        {c.repeat && (
          <Button disabled={!!busy} onClick={() => c.upload(c.repeat!, true)}>
            Tôi muốn nhập lại tệp này thành lần mới
          </Button>
        )}
        {uncertain && !busy && <Button onClick={c.lookup}>Tra cứu kết quả</Button>}
        {job && !receipt && !saving && (
          <>
            {summary && ["ready", "invalid"].includes(job.state) && (
              <>
                <div className="excel-summary">
                  <strong>
                    {job.total} dòng Excel{" "}
                    {!config.rowSelection && (
                      <>
                        · {job.errorRows} dòng lỗi · {job.errorCount} lỗi
                      </>
                    )}
                  </strong>
                  {job.errorCount > 0 &&
                    !(config.rowSelection && ["customers", "items"].includes(kind)) && (
                      <Button
                        disabled={!!busy}
                        onClick={() =>
                          c.run("Đang tải lỗi", async (signal) =>
                            download(await http.downloadExcelErrors(job.id, signal), "loi-" + kind),
                          )
                        }
                      >
                        Tải danh sách lỗi
                      </Button>
                    )}
                </div>
                {config.rowSelection ? (
                  <Review
                    key={job.id + job.previewVersion}
                    http={http}
                    job={job}
                    busy={!!busy}
                    commit={c.commit}
                    refresh={c.revalidate}
                  />
                ) : (
                  <Rows key={job.id + job.previewVersion} http={http} job={job} />
                )}
                {!config.rowSelection && job.state === "ready" && !job.errorCount && (
                  <>
                    {kind === "prices" ? (
                      <p>
                        {noop
                          ? "Không có thay đổi cần lưu."
                          : "Cập nhật " + summary.changed + " dòng giá."}{" "}
                        Giữ nguyên {summary.unchanged} dòng.
                      </p>
                    ) : kind === "stock" ? (
                      <p>
                        {summary.documents}{" "}
                        {snapshot?.action === "edit"
                          ? "phiếu nháp · chưa cộng tồn"
                          : "phiếu nhập · cộng tồn ngay khi lưu"}{" "}
                        · {summary.changed} dòng
                      </p>
                    ) : (
                      <p>
                        Tạo {summary.changed} {titles[kind]}
                        {kind === "sales" && " · chưa trừ kho"}
                      </p>
                    )}
                  </>
                )}
              </>
            )}
          </>
        )}
        {!job && !busy && c.jobs.length > 0 && (
          <>
            <strong>Phiên của bạn</strong>
            {c.jobs.map((j) => (
              <Button key={j.id} onClick={() => c.resume(j.id)}>
                {j.receipt
                  ? "Xem biên nhận"
                  : target && !sameForm(target, j.target)
                    ? "Mở riêng biểu mẫu đã lưu"
                    : "Tiếp tục"}{" "}
                · {j.target?.day} {j.bytes}/{j.size} byte · {j.id.slice(0, 8)}
              </Button>
            ))}
          </>
        )}
        <div className="excel-actions">
          {job && !receipt && !saving && !noop && (
            <Button className="excel-cancel" disabled={busy === "Đang hủy"} onClick={c.cancel}>
              Hủy phiên nhập
            </Button>
          )}
          {!busy && !uncertain && (
            <Button onClick={leave}>{receipt || noop ? "Hoàn tất" : "Đóng"}</Button>
          )}
          <div className="excel-pick">
            {!job && (
              <Button
                disabled={!!busy}
                onClick={() =>
                  c.run("Đang tải mẫu", async (signal) =>
                    download(await template(signal), "mau-" + kind),
                  )
                }
              >
                Tải mẫu Excel
              </Button>
            )}
            {(!job || job.missingParts.length > 0) && !uncertain && (
              <label className="a-btn a-btn-primary">
                {job ? "Chọn lại" : "Chọn tệp Excel"}
                <input
                  type="file"
                  accept=".xlsx"
                  aria-label="Tệp Excel"
                  disabled={!!busy}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (file) void c.upload(file);
                  }}
                />
              </label>
            )}
          </div>
          {job && !receipt && !saving && (
            <>
              {!busy && ["validating", "uploaded", "stale"].includes(job.state) && (
                <Button onClick={() => c.resume(job.id)}>Kiểm tra lại</Button>
              )}
              {!config.rowSelection &&
                summary &&
                job.state === "ready" &&
                !job.errorCount &&
                !!summary.changed &&
                job.previewVersion && (
                  <Button
                    variant="primary"
                    aria-label={`Xác nhận nhập ${summary.changed} ${titles[kind]}`}
                    disabled={!!busy}
                    onClick={() => c.commit()}
                  >
                    Xác nhận nhập
                    <span className="excel-detail">
                      {summary.changed} {titles[kind]}
                    </span>
                  </Button>
                )}
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
type Issue = {
  row: number;
  sheet: string;
  column: string;
  value: string;
  message: string;
  relatedRow?: number;
};
type Row = Issue | { row: number; values: string[] };
function Rows({ job, http }: { job: Job; http: AdminHttpClient }) {
  const [errors, filter] = useState(job.errorCount > 0);
  const [offset, page] = useState(0);
  const [rows, set] = useState<Row[]>();
  const [failed, fail] = useState(false);
  const [attempt, reload] = useState(0);
  const total = errors ? job.errorCount : job.total;
  useEffect(() => {
    const c = new AbortController();
    set(undefined);
    fail(false);
    http
      .request<{ rows: Row[] }>(
        api + "/" + job.id + (errors ? "/errors" : "/rows") + "?offset=" + offset,
        { signal: c.signal },
      )
      .then(
        (result) => {
          if (!c.signal.aborted) set(result.rows);
        },
        () => {
          if (!c.signal.aborted) fail(true);
        },
      );
    return () => c.abort();
  }, [job.id, errors, http, offset, attempt]);
  const titles = errors
    ? ["Dòng", "Trang tính", "Cột", "Giá trị", "Cách sửa", "Dòng liên quan"]
    : ["Dòng", ...job.summary!.headers];
  return (
    <>
      {!!job.errorCount && (
        <label>
          <input
            type="checkbox"
            checked={errors}
            onChange={(e) => {
              filter(e.target.checked);
              page(0);
            }}
          />{" "}
          Chỉ xem lỗi
        </label>
      )}
      {failed ? (
        <Button onClick={() => reload(attempt + 1)}>Tải lại trang dữ liệu</Button>
      ) : !rows ? (
        <p>Đang tải trang…</p>
      ) : (
        <div className="erp-scroll" tabIndex={0}>
          <table>
            <thead>
              <tr>
                {titles.map((h, i) => (
                  <th key={i} scope="col">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  <th scope="row" data-label="Dòng">
                    {r.row}
                  </th>
                  {("values" in r
                    ? r.values
                    : [r.sheet, r.column, r.value, r.message, r.relatedRow]
                  ).map((v, j) => (
                    <td key={j} data-label={titles[j + 1]}>
                      {v ?? "—"}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {total > 50 && (
        <div className="erp-tools">
          <Button disabled={!offset} onClick={() => page(offset - 50)}>
            Trước
          </Button>
          <span aria-live="polite">
            Trang {offset / 50 + 1} / {Math.ceil(total / 50)}
          </span>
          <Button disabled={offset + 50 >= total} onClick={() => page(offset + 50)}>
            Sau
          </Button>
        </div>
      )}
    </>
  );
}
