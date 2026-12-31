import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ListChecks } from "lucide-react";
import { Button, Modal } from "../../shared/ui/primitives";
import { AdminHttpError } from "@/lib/admin-http";
import { actions, errorText, num, state, useSales, type Order } from "./model";

type Action = "confirm" | "void" | "unhide" | "unvoid";
type Review = {
  status: Order["status"];
  visible: boolean;
  negativeReview?: string;
  stock: { name: string; shortage: string }[];
};
type Row = { id: string; revision: number; key: string; negativeReview?: string };
const labels = {
  unvoid: "Bỏ hủy",
  confirm: "Đã xác nhận",
  void: "Đã hủy",
  unhide: "Hiện lại phiếu đã ẩn",
};
const eligible = {
  unvoid: (s: Order) => s.status === "void",
  confirm: (s: Order) => s.status === "draft",
  void: (s: Order) => s.status !== "void",
  unhide: (s: Order) => s.status === "confirmed" && !s.visible,
};
export function BatchStatus({
  rows,
  clear,
  report,
}: {
  rows: Order[];
  clear: () => void;
  report: (s: string) => void;
}) {
  const { api, can } = useSales();
  const cache = useQueryClient();
  const choices = (["confirm", "unhide", "void", "unvoid"] as const).filter(
    (a) => can(a) && rows.every(eligible[a]),
  );
  const [open, setOpen] = useState(false),
    [reason, note] = useState(""),
    [ack, accept] = useState(false);
  const [review, setReview] = useState<{ action: Action; rows: Row[]; details: Review[] }>();
  const [error, fail] = useState(""),
    [busy, wait] = useState(false),
    [uncertain, lock] = useState(false);
  const running = useRef(false);
  const action = review?.action;
  const shortage = review?.details.some((d) => d.stock.length);
  function close() {
    if (running.current) return;
    setOpen(false);
    setReview(undefined);
    fail("");
    note("");
    accept(false);
    if (uncertain) {
      lock(false);
      clear();
      void cache.invalidateQueries({ queryKey: ["bibi-admin"] });
    }
  }
  async function preview(next: Action) {
    if (running.current || uncertain) return;
    running.current = true;
    wait(true);
    fail("");
    setReview(undefined);
    accept(false);
    report("");
    const selected = rows.map(({ id, revision }) => ({ id, revision, key: crypto.randomUUID() }));
    try {
      const result = await api<{ rows: Review[] }>("/batch/preview", {
        action: next,
        reason: actions[next],
        rows: selected,
      });
      if (result.rows.length !== rows.length) throw Error("Thiếu kết quả kiểm tra.");
      setReview({
        action: next,
        details: result.rows,
        rows: selected.map((r, i) => ({ ...r, negativeReview: result.rows[i].negativeReview })),
      });
    } catch (e) {
      fail(errorText(e));
    } finally {
      running.current = false;
      wait(false);
    }
  }
  async function save() {
    if (
      !review ||
      running.current ||
      (shortage && !ack) ||
      (review.action === "void" && !reason.trim())
    )
      return;
    running.current = true;
    wait(true);
    fail("");
    try {
      const result = await api<{ count: number }>("/batch", {
        action: review.action,
        reason: review.action === "void" ? reason.trim() : actions[review.action],
        rows: review.rows,
      });
      if (result.count !== rows.length) throw Error("Kết quả không đầy đủ.");
      setOpen(false);
      report("Đã cập nhật " + rows.length + " phiếu · " + labels[review.action]);
      clear();
      await cache.invalidateQueries({ queryKey: ["bibi-admin"] });
    } catch (e) {
      if (!uncertain && e instanceof AdminHttpError && e.status < 500 && e.status !== 408) {
        fail(errorText(e) + " Chưa cập nhật phiếu nào. Hãy tải lại danh sách.");
        setReview(undefined);
      } else {
        lock(true);
        fail("Chưa rõ kết quả. Thử lại cùng yêu cầu hoặc đóng để tải lại danh sách.");
      }
    } finally {
      running.current = false;
      wait(false);
    }
  }
  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          setOpen(true);
          if (choices.length) void preview(choices[0]);
        }}
      >
        <ListChecks size={16} />
        Đổi trạng thái ({rows.length})
      </Button>
      <Modal
        open={open}
        onOpenChange={(v) => {
          if (!v) close();
        }}
        title={"Đổi trạng thái " + rows.length + " phiếu"}
        description="Áp dụng cho toàn bộ phiếu đã chọn. Nếu một phiếu không hợp lệ, cả nhóm sẽ giữ nguyên."
      >
        <div className="a-dialog-body erp-panel">
          {choices.length ? (
            <label>
              Trạng thái mới
              <select
                disabled={busy || uncertain}
                value={action ?? ""}
                onChange={(e) => void preview(e.target.value as Action)}
              >
                {!action && (
                  <option value="" disabled>
                    {busy ? "Đang kiểm tra…" : "Chọn trạng thái"}
                  </option>
                )}
                {choices.map((a) => (
                  <option key={a} value={a}>
                    {labels[a]}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p role="alert">
              Không có trạng thái chung phù hợp. Hãy chọn các phiếu cùng trạng thái.
            </p>
          )}
          <div className="sale-batch-list">
            {rows.map((r, i) => (
              <div key={r.id}>
                <strong>{r.code}</strong> · {state(r)}
                {action === "unvoid" && review && <> → {state({ ...r, ...review.details[i] })}</>}
                <p>{r.name}</p>
                {review?.details[i].stock.map((s, j) => (
                  <div key={j} className="sale-warning">
                    {s.name} · Thiếu {num(s.shortage)}
                  </div>
                ))}
              </div>
            ))}
          </div>
          {action === "void" ? (
            <>
              <p className="sale-warning">
                Có thể bỏ hủy trên phiếu gốc. Phiếu đã bán sẽ được trừ khỏi doanh thu và hoàn số
                lượng thực xuất. Phiếu nháp không ảnh hưởng tồn kho.
              </p>
              <label>
                Lý do hủy chung
                <input
                  required
                  disabled={busy || uncertain}
                  value={reason}
                  maxLength={500}
                  onChange={(e) => note(e.target.value)}
                />
              </label>
            </>
          ) : action === "unvoid" ? (
            <p>
              Chỉ phiếu trở lại trạng thái đã xác nhận mới được tính lại vào báo cáo và trừ kho.
              Phiếu nháp vẫn là nháp.
            </p>
          ) : (
            action && <p>Ghi nhận doanh thu và trừ kho theo thứ tự trên.</p>
          )}
          {shortage && (
            <label>
              <input
                type="checkbox"
                disabled={busy || uncertain}
                checked={ack}
                onChange={(e) => accept(e.target.checked)}
              />{" "}
              Vẫn bán đủ số lượng, chỉ trừ tối đa tồn hiện có.
            </label>
          )}
          {error && (
            <p className="a-error" role="alert">
              {error}
            </p>
          )}
          <div className="erp-tools">
            <Button disabled={busy} onClick={close}>
              Quay lại
            </Button>
            {action && (
              <Button
                variant={action === "void" ? "destructive" : "primary"}
                disabled={busy || (action === "void" && !reason.trim()) || !!(shortage && !ack)}
                onClick={save}
              >
                {uncertain
                  ? "Thử lại cùng yêu cầu"
                  : (action === "unvoid"
                      ? "Bỏ hủy"
                      : action === "void"
                        ? "Hủy"
                        : action === "confirm"
                          ? "Xác nhận bán"
                          : "Hiện lại") +
                    " " +
                    rows.length +
                    " phiếu"}
              </Button>
            )}
          </div>
        </div>
      </Modal>
    </>
  );
}
