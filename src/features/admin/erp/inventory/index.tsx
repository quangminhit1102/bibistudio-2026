import { Link } from "@tanstack/react-router";
import { Plus, Package, History, SlidersHorizontal } from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AdminHttpError } from "@/lib/admin-http";
import { CustomerEditorPaused } from "../../shell/editor-gate";
import { useUnsavedChanges } from "../../shared/forms/unsaved-guard";
import { Button, Modal } from "../../shared/ui/primitives";
import { num } from "../sales/model";
import {
  useDraft,
  mayWrite,
  actions,
  effects,
  endpoint,
  errorText,
  identity,
  payload,
  today,
  useInventory,
  useRecovery,
  type Command,
  type Draft,
  type Filter,
  type Pin,
  type Sku,
} from "./model";
import { Detail, Documents, Inventory, Ledger } from "./Lists";
import { Editor, Review } from "./Editor";
import "../workspace.css";
import "./inventory.css";

export function Stock() {
  return <Gate receipts={false} />;
}
export function Receipts() {
  return <Gate receipts />;
}
function Gate({ receipts }: { receipts: boolean }) {
  const { actor, scope, can } = useInventory();
  return actor && can("view") ? (
    <Workspace key={JSON.stringify(scope)} actor={actor} receipts={receipts} />
  ) : (
    <p role="alert">Bạn không có quyền xem kho.</p>
  );
}
const empty = { q: "", offset: 0 };
function Workspace({ actor, receipts }: { actor: string; receipts: boolean }) {
  const { can, api } = useInventory();
  const cache = useQueryClient();
  const paused = useContext(CustomerEditorPaused);
  const recovery = useRecovery(actor),
    pending = recovery.value;
  const [inventory, filterInventory] = useState<Filter>({
      ...empty,
      columns: { received: false, sold: false, adjusted: false },
    }),
    [docs, filterDocs] = useState<Filter>(empty);
  const [adjustments, showAdjustments] = useState(false),
    [ledger, showLedger] = useState<Sku>(),
    [pin, open] = useState<Pin | undefined>(() => {
      const id =
        typeof window === "undefined"
          ? null
          : new URLSearchParams(window.location.search).get("record");
      return receipts && id && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)
        ? { id, kind: "receipt" as const }
        : undefined;
    });
  const memory = useDraft(actor, receipts);
  const savedDraft = memory.value?.draft;
  const draft = !pending && savedDraft && mayWrite(can, savedDraft) ? savedDraft : undefined;
  const [lookup, setLookup] = useState<"checking" | "missing" | "matched" | Error>();
  const [review, preview] = useState(false);
  const failure = draft ? memory.value?.error : undefined;
  const [notice, notify] = useState("");
  const [discard, ask] = useState(false);
  const guard = useUnsavedChanges(!!draft || !!pending);
  const heading = useRef<HTMLHeadingElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const title = pending
    ? "Yêu cầu đang xử lý"
    : review
      ? "Xem lại trước khi lưu"
      : draft
        ? draft.action === "create"
          ? "Lập phiếu nhập"
          : actions[draft.action]
        : pin
          ? pin.kind === "receipt"
            ? "Phiếu nhập"
            : "Phiếu điều chỉnh"
          : ledger
            ? "Sổ biến động"
            : receipts
              ? "Nhập kho"
              : "Tồn kho";
  useEffect(() => {
    heading.current?.focus();
  }, [title, pin, adjustments]);
  useEffect(() => {
    if (failure || pending?.error) alert.current?.focus();
  }, [failure, pending]);
  function change(d?: Draft) {
    notify("");
    memory.set(d);
    preview(false);
  }
  function go(p?: Pin) {
    if (!pending) change();
    open(p);
  }
  function leave() {
    ask(false);
    if (guard.status === "blocked") {
      if (!pending) memory.set();
      guard.proceed();
    } else if (!pending) change();
  }
  async function checkResult() {
    if (!pending || pending.busy || paused || lookup === "checking") return;
    setLookup("checking");
    try {
      const found = await api<Pin>("/stock/operations/" + encodeURIComponent(pending.key));
      if (recovery.current() !== pending) return;
      if (!found?.id || !found.revision || !["receipt", "adjustment"].includes(found.kind))
        throw new Error();
      setLookup("matched");
      void cache.invalidateQueries({ queryKey: ["bibi-admin", "erp"], refetchType: "none" });
      go(can("history") ? found : { id: found.id, kind: found.kind });
    } catch (e) {
      setLookup(
        e instanceof AdminHttpError && e.status === 404 && e.code === "STOCK_OPERATION_NOT_FOUND"
          ? "missing"
          : e instanceof Error
            ? e
            : new Error(),
      );
    }
  }
  async function submit(d: Draft, body: Command) {
    if (paused || recovery.current()?.busy || !mayWrite(can, d)) return;
    if ("allowNegative" in body && body.allowNegative) return;
    if (recovery.current() && (lookup !== "missing" || recovery.current()?.body !== body)) return;
    setLookup(undefined);
    const retry = !!recovery.current();
    if (!recovery.set({ key: body.key, draft: d, body, busy: true })) {
      memory.set(
        d,
        new AdminHttpError(
          400,
          "STORAGE_UNAVAILABLE",
          "Không thể giữ mã đối soát. Bật bộ nhớ phiên trước khi lưu.",
        ),
      );
      return;
    }
    memory.set();
    preview(false);
    const kind = d.action === "adjust" || d.action === "reverse" ? "adjustment" : "receipt";
    try {
      const saved = await api<{ id: string; revision: number }>(endpoint(kind), body);
      if (!saved?.id || !saved.revision) throw new Error("Invalid response");
      recovery.set();
      void cache.invalidateQueries({ queryKey: ["bibi-admin", "erp"], refetchType: "none" });
      const direct = !receipts && (d.action === "adjust" || d.action === "create");
      go(direct ? undefined : { id: saved.id, kind });
      if (direct) showAdjustments(false);
      notify("Đã lưu · " + (direct ? d.reason : actions[d.action] + " · Lần " + saved.revision));
    } catch (error) {
      const e = error instanceof Error ? error : new Error();
      if (
        !(e instanceof AdminHttpError) ||
        e.status >= 500 ||
        [401, 408, 429].includes(e.status) ||
        ["OPERATION_RESULT_EXPIRED", "OPERATION_INCOMPLETE", "IDEMPOTENCY_CONFLICT"].includes(
          e.code,
        ) ||
        (retry && e.status === 403)
      ) {
        recovery.set({ key: body.key, body, draft: d, receipts, busy: false, error: e });
        return;
      }
      const details =
        e.code === "STOCK_CONFLICT" ? (e.details as { itemId: string; before: string }) : undefined;
      memory.set(
        details
          ? {
              ...d,
              lines: d.lines.map((l) =>
                l.itemId === details.itemId ? { ...l, onHand: details.before } : l,
              ),
            }
          : d,
        e,
      );
      recovery.set();
    }
  }
  const conflict =
    failure instanceof AdminHttpError && failure.code === "STOCK_CONFLICT"
      ? (failure.details as {
          itemId: string;
          before: string;
          after: string;
          name: string;
          barcode: string;
        })
      : undefined;
  const mismatch =
    pending?.error instanceof AdminHttpError && pending.error.code === "IDEMPOTENCY_CONFLICT";
  const terminal =
    pending?.error instanceof AdminHttpError &&
    ["OPERATION_RESULT_EXPIRED", "IDEMPOTENCY_CONFLICT"].includes(pending.error.code);
  const stale = failure instanceof AdminHttpError && failure.code === "REVISION_CONFLICT";
  const modal = discard || guard.status === "blocked";
  function stay() {
    ask(false);
    if (guard.status === "blocked") guard.reset();
  }
  const adjusting = draft?.action === "adjust" && !pending;
  const content = !pending?.busy && (
    <>
      {failure && (
        <div role="alert" tabIndex={-1} ref={alert}>
          {errorText(failure)}
          {conflict && (
            <p>
              {identity(conflict)} · Tồn hiện có {num(conflict.before)}. Số dư đã cập nhật.{" "}
              {draft?.action === "adjust"
                ? "Kiểm tra số lượng rồi xem lại."
                : "Nhập thêm hàng trước khi ghi sổ."}
            </p>
          )}
          {stale && (
            <p>
              Đóng bản đang sửa để tải phiên bản hiện tại. Hãy sao chép thay đổi cần giữ trước khi
              đóng.
            </p>
          )}
          {failure instanceof AdminHttpError &&
            Array.isArray(failure.details) &&
            failure.details.slice(0, 5).map(({ field, message }, i) => (
              <p key={i}>
                {String(field).replace(/^lines\.(\d+)\..*/, (_, n) => "Dòng " + (Number(n) + 1))}:{" "}
                {message}
              </p>
            ))}
        </div>
      )}
      <fieldset disabled={paused}>
        {draft ? (
          review ? (
            <Review
              draft={draft}
              back={() => preview(false)}
              submit={() => submit(draft, payload(draft))}
            />
          ) : (
            <Editor
              imported={(preserveForm) => {
                void cache.invalidateQueries({ queryKey: ["bibi-admin", "erp"] });
                if (!preserveForm) change();
                notify("Đã lưu phiếu nhập từ Excel.");
              }}
              draft={draft}
              change={change}
              review={(ready) => {
                const direct = ready.action === "create" || ready.action === "adjust";
                if (
                  direct &&
                  !effects(ready).some((row) => row.after < 0n && row.after !== row.before)
                ) {
                  void submit(ready, payload(ready));
                } else {
                  memory.set(ready);
                  preview(true);
                }
              }}
            />
          )
        ) : pin ? (
          <Detail
            readOnly={!!pending}
            pin={pin}
            open={go}
            start={(doc, action) =>
              change({
                action,
                doc,
                day: doc.day,
                lines: doc.lines,
                notes: doc.notes,
                direction: doc.direction,
                reason: "",
              })
            }
          />
        ) : ledger ? (
          <Ledger sku={ledger} open={go} />
        ) : (
          <>
            <nav className="erp-tools" aria-label="Quản lý kho">
              {receipts ? (
                <Link className="a-btn a-btn-outline a-btn-md" to="/admin/erp/stock">
                  <Package size={16} /> Tồn hiện tại
                </Link>
              ) : (
                <Button
                  aria-pressed={!adjustments}
                  variant={!adjustments ? "primary" : "outline"}
                  onClick={() => showAdjustments(false)}
                >
                  <Package size={16} /> Tồn hiện tại
                </Button>
              )}
              <Link
                className={"a-btn a-btn-md " + (receipts ? "a-btn-primary" : "a-btn-outline")}
                to="/admin/erp/receipts"
                aria-current={receipts ? "page" : undefined}
              >
                <History size={16} /> Lịch sử nhập
              </Link>
              {!receipts && (
                <Button
                  aria-pressed={adjustments}
                  variant={adjustments ? "primary" : "outline"}
                  onClick={() => showAdjustments(true)}
                >
                  <SlidersHorizontal size={16} /> Lịch sử điều chỉnh
                </Button>
              )}
            </nav>
            {receipts || adjustments ? (
              <Documents
                kind={receipts ? "receipt" : "adjustment"}
                filter={docs}
                set={filterDocs}
                open={go}
              />
            ) : (
              <Inventory
                readOnly={!!pending}
                filter={inventory}
                set={filterInventory}
                ledger={showLedger}
                adjust={(s) =>
                  change({
                    action: "adjust",
                    lines: [{ ...s, itemId: s.id, qty: "" }],
                    direction: 1,
                    day: today(),
                    notes: "",
                    reason: "",
                  })
                }
              />
            )}
          </>
        )}
      </fieldset>
    </>
  );
  return (
    <section className="erp-panel stock-panel" aria-busy={pending?.busy}>
      <div className="erp-tools">
        <h1 tabIndex={-1} ref={heading}>
          {title}
        </h1>
        {draft ? (
          adjusting ? null : (
            <Button onClick={() => ask(true)}>Đóng</Button>
          )
        ) : pin ? (
          <Button onClick={() => go()}>{ledger ? "Về sổ kho" : "Về danh sách"}</Button>
        ) : ledger ? (
          <Button onClick={() => showLedger(undefined)}>Về tồn kho</Button>
        ) : !pending && can("receive") && can("confirm") ? (
          <Button
            variant="primary"
            onClick={() =>
              change({
                action: "create",
                lines: [],
                day: today(),
                reason: "",
                notes: "",
                direction: 1,
              })
            }
          >
            <Plus size={16} aria-hidden /> {receipts ? "Lập phiếu nhập" : "Nhập kho"}
          </Button>
        ) : null}
      </div>
      {notice && (
        <div role="status" className="stock-ok">
          {notice}
        </div>
      )}
      {pending && (
        <div className="stock-card" role="alert" ref={alert} tabIndex={-1}>
          <h2>{pending.busy ? "Đang lưu…" : "Chưa rõ kết quả ghi kho"}</h2>
          <p>Mã đối soát: {pending.key}</p>
          {pending.draft && mayWrite(can, pending.draft) && (
            <p>
              {actions[pending.draft.action]} · {pending.draft.doc?.code} · {pending.draft.reason}
            </p>
          )}
          {pending.error && <p>{errorText(pending.error)}</p>}
          {!pending.busy && (
            <>
              <p>
                Chỉ xem để đối soát. Không lập lại phiếu. Sau khi tải lại trang chỉ còn mã tra cứu.
              </p>
              {lookup instanceof Error && (
                <p>
                  {lookup instanceof AdminHttpError && lookup.code === "OPERATION_RESULT_EXPIRED"
                    ? "Kết quả đã hết hạn. Vui lòng đối soát thủ công."
                    : lookup instanceof AdminHttpError && lookup.status === 403
                      ? "Không còn đủ quyền tra cứu. Liên hệ quản trị viên để đối soát."
                      : errorText(lookup)}
                </p>
              )}
              {lookup === "matched" && (
                <p>
                  Tìm thấy giao dịch cùng mã. Chưa xác minh nội dung yêu cầu. Hãy đối chiếu phiếu
                  trước khi đóng.
                </p>
              )}
              {mismatch && (
                <p>Mã này đã dùng cho yêu cầu khác. Không thể xác nhận phiếu đang gửi.</p>
              )}
              {pending.body && pending.receipts !== receipts && (
                <p>Trở lại {pending.receipts ? "Nhập kho" : "Tồn kho"} để xử lý yêu cầu ban đầu.</p>
              )}
              {lookup === "missing" && <p>Chưa tìm thấy kết quả. Giao dịch có thể đang xử lý.</p>}
              <div className="erp-tools">
                <Button
                  variant="primary"
                  disabled={paused || lookup === "checking"}
                  onClick={checkResult}
                >
                  Tra cứu kết quả
                </Button>
                {lookup === "missing" &&
                  !terminal &&
                  pending.receipts === receipts &&
                  pending.body &&
                  pending.draft &&
                  mayWrite(can, pending.draft) &&
                  !("allowNegative" in pending.body && pending.body.allowNegative) && (
                    <Button disabled={paused} onClick={() => submit(pending.draft!, pending.body!)}>
                      Thử lại cùng yêu cầu
                    </Button>
                  )}
                <Button
                  disabled={lookup === "checking" || (mismatch && pending.receipts !== receipts)}
                  onClick={() => ask(true)}
                >
                  Đã đối soát kết quả
                </Button>
              </div>
            </>
          )}
        </div>
      )}
      {adjusting ? (
        <Modal
          open
          title={title}
          onOpenChange={(open) => {
            if (!open) ask(true);
          }}
          className="stock-adjust-dialog"
        >
          <div className="a-dialog-body erp-panel stock-panel">{content}</div>
        </Modal>
      ) : (
        content
      )}
      {modal && (
        <Modal
          open
          title={pending ? "Yêu cầu có thể đã được ghi" : "Bỏ thay đổi?"}
          description={
            pending
              ? discard
                ? mismatch
                  ? "Sau khi đối soát, quay lại bản đang sửa. Không tự gửi lại."
                  : "Chỉ đóng nếu đã kiểm tra kết quả. Lập phiếu khác có thể ghi trùng."
                : "Quay lại kho bằng cùng tài khoản trong thẻ này để tra cứu kết quả."
              : "Thay đổi chưa lưu sẽ bị mất."
          }
          onOpenChange={(open) => {
            if (!open) stay();
          }}
        >
          <div className="a-dialog-body erp-tools">
            <Button onClick={stay}>Ở lại</Button>
            <Button
              variant="destructive"
              disabled={pending?.busy}
              onClick={() => {
                if (discard && pending) {
                  if (mismatch && pending.draft) {
                    memory.set(pending.draft, pending.error);
                    open(pending.draft.doc);
                  }
                  recovery.set();
                  setLookup(undefined);
                }
                leave();
              }}
            >
              {pending ? (discard ? "Đóng yêu cầu" : "Vẫn rời trang") : "Bỏ thay đổi"}
            </Button>
          </div>
        </Modal>
      )}
    </section>
  );
}
