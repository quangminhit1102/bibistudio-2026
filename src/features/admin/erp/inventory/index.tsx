import { useContext, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AdminHttpError } from "@/lib/admin-http";
import { CustomerEditorPaused } from "../../shell/editor-gate";
import { useUnsavedChanges } from "../../shared/forms/unsaved-guard";
import { Button, Modal } from "../../shared/ui/primitives";
import { num } from "../sales/model";
import {
  actions,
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
  const [inventory, filterInventory] = useState<Filter>(empty),
    [docs, filterDocs] = useState<Filter>(empty);
  const [adjustments, showAdjustments] = useState(false),
    [ledger, showLedger] = useState<Sku>(),
    [pin, open] = useState<Pin>();
  const [draft, edit] = useState<Draft>(),
    [review, preview] = useState(false);
  const [failure, fail] = useState<Error>(),
    [notice, notify] = useState("");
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
    fail(undefined);
    notify("");
    edit(d);
    preview(false);
  }
  function go(p?: Pin) {
    change();
    open(p);
  }
  function leave() {
    ask(false);
    if (guard.status === "blocked") guard.proceed();
    else change();
  }
  async function submit(d: Draft, body: Command) {
    if (paused || recovery.current()?.busy) return;
    const retry = !!recovery.current();
    recovery.set({ draft: d, body, busy: true });
    fail(undefined);
    const kind = d.action === "adjust" || d.action === "reverse" ? "adjustment" : "receipt";
    try {
      const saved = await api<{ id: string; revision: number }>(endpoint(kind), body);
      if (!saved?.id || !saved.revision) throw new Error("Invalid response");
      recovery.set();
      void cache.invalidateQueries({ queryKey: ["bibi-admin", "erp"], refetchType: "none" });
      go({ id: saved.id, kind });
      notify("Đã lưu · " + actions[d.action] + " · Lần " + saved.revision);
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
        recovery.set({ body, draft: d, busy: false, error: e });
        return;
      }
      recovery.set();
      const details =
        e.code === "STOCK_CONFLICT" ? (e.details as { itemId: string; before: string }) : undefined;
      change(
        details
          ? {
              ...d,
              lines: d.lines.map((l) =>
                l.itemId === details.itemId ? { ...l, onHand: details.before } : l,
              ),
            }
          : d,
      );
      fail(e);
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
  const terminal =
    pending?.error instanceof AdminHttpError &&
    ["OPERATION_RESULT_EXPIRED", "IDEMPOTENCY_CONFLICT"].includes(pending.error.code);
  const stale = failure instanceof AdminHttpError && failure.code === "REVISION_CONFLICT";
  const modal = discard || guard.status === "blocked";
  function stay() {
    ask(false);
    if (guard.status === "blocked") guard.reset();
  }
  return (
    <section className="erp-panel stock-panel" aria-busy={pending?.busy}>
      <div className="erp-tools">
        <h1 tabIndex={-1} ref={heading}>
          {title}
        </h1>
        {!pending &&
          (draft ? (
            <Button onClick={() => ask(true)}>Đóng</Button>
          ) : pin ? (
            <Button onClick={() => go()}>{ledger ? "Về sổ kho" : "Về danh sách"}</Button>
          ) : ledger ? (
            <Button onClick={() => showLedger(undefined)}>Về tồn kho</Button>
          ) : receipts && can("receive") ? (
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
              Lập phiếu nhập
            </Button>
          ) : null)}
      </div>
      {notice && (
        <div role="status" className="stock-ok">
          {notice}
        </div>
      )}
      {pending ? (
        <div className="stock-card" role="alert" ref={alert} tabIndex={-1}>
          <h2>{pending.busy ? "Đang lưu…" : "Chưa rõ kết quả ghi kho"}</h2>
          <p>
            {actions[pending.draft.action]} · {pending.draft.doc?.code} · {pending.draft.reason}
          </p>
          {pending.error && <p>{errorText(pending.error)}</p>}
          {!pending.busy && (
            <>
              <p>
                Không lập lại phiếu. Đối soát trong thẻ khác hoặc liên hệ quản trị viên trước khi
                đóng.
              </p>
              <div className="erp-tools">
                <Button
                  variant="primary"
                  disabled={paused || terminal}
                  onClick={() => submit(pending.draft, pending.body)}
                >
                  Thử lại cùng yêu cầu
                </Button>
                <Button onClick={() => ask(true)}>Đã đối soát kết quả</Button>
              </div>
            </>
          )}
        </div>
      ) : (
        <>
          {failure && (
            <div role="alert" tabIndex={-1} ref={alert}>
              {errorText(failure)}
              {conflict && (
                <p>
                  {identity(conflict)} · Tồn {num(conflict.before)} → {num(conflict.after)}. Số dư
                  đã cập nhật.{" "}
                  {draft?.action === "adjust"
                    ? "Kiểm tra số lượng rồi xem lại."
                    : "Bổ sung tồn hoặc xem lại để xác nhận âm kho nếu được cấp quyền."}
                </p>
              )}
              {stale && (
                <p>
                  Đóng bản đang sửa để tải phiên bản hiện tại. Hãy sao chép thay đổi cần giữ trước
                  khi đóng.
                </p>
              )}
              {failure instanceof AdminHttpError &&
                Array.isArray(failure.details) &&
                failure.details.slice(0, 5).map(({ field, message }, i) => (
                  <p key={i}>
                    {String(field).replace(
                      /^lines\.(\d+)\..*/,
                      (_, n) => "Dòng " + (Number(n) + 1),
                    )}
                    : {message}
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
                  submit={(allow) => submit(draft, payload(draft, allow))}
                />
              ) : (
                <Editor
                  draft={draft}
                  change={change}
                  review={() => {
                    fail(undefined);
                    preview(true);
                  }}
                />
              )
            ) : pin ? (
              <Detail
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
                {!receipts && (
                  <div className="erp-tools">
                    <Button
                      aria-pressed={!adjustments}
                      variant={!adjustments ? "primary" : "outline"}
                      onClick={() => showAdjustments(false)}
                    >
                      Theo SKU
                    </Button>
                    <Button
                      aria-pressed={adjustments}
                      variant={adjustments ? "primary" : "outline"}
                      onClick={() => showAdjustments(true)}
                    >
                      Phiếu điều chỉnh
                    </Button>
                  </div>
                )}
                {receipts || adjustments ? (
                  <Documents
                    kind={receipts ? "receipt" : "adjustment"}
                    filter={docs}
                    set={filterDocs}
                    open={go}
                  />
                ) : (
                  <Inventory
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
      )}
      {modal && (
        <Modal
          open
          title={pending ? "Yêu cầu có thể đã được ghi" : "Bỏ thay đổi?"}
          description={
            pending
              ? discard
                ? "Chỉ đóng nếu đã kiểm tra kết quả. Lập phiếu khác có thể ghi trùng."
                : "Quay lại kho bằng cùng tài khoản trong thẻ này để thử lại. Không tải lại trang."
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
                if (discard && pending) recovery.set();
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
