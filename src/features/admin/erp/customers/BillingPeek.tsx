import { useState, useEffect, useRef, useId } from "react";
import { createPortal } from "react-dom";
import { Badge } from "../../shared/ui/primitives";
import { useCustomerApi, type Summary, type Detail } from "./api";
export function BillingPeek({ customer: c }: { customer: Summary }) {
  const api = useCustomerApi(),
    btn = useRef<HTMLButtonElement>(null),
    panel = useRef<HTMLDivElement>(null),
    id = useId();
  const [open, set] = useState<false | "peek" | "pin">(false),
    [info, show] = useState<Detail | null>(),
    timer = useRef<number>(0);
  const active = !!open;
  function stop() {
    window.clearTimeout(timer.current);
  }
  function close() {
    stop();
    set(false);
    show(undefined);
  }
  function peek() {
    stop();
    set((old) => old || "peek");
  }
  function leave() {
    stop();
    timer.current = window.setTimeout(() => {
      if (!panel.current?.matches(":hover")) set((old) => (old === "peek" ? false : old));
    }, 220);
  }
  useEffect(() => {
    if (!active) return;
    const abort = new AbortController();
    show(undefined);
    api.detail(c.id, abort.signal).then(
      (d) => {
        if (!abort.signal.aborted) show(d.id === c.id ? d : null);
      },
      () => {
        if (!abort.signal.aborted) show(null);
      },
    );
    function outside(e: Event) {
      if (![btn, panel].some((ref) => ref.current?.contains(e.target as Node))) close();
    }
    function key(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        btn.current?.focus();
        close();
      }
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("keydown", key, true);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", outside, true);
    return () => {
      stop();
      abort.abort();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", outside, true);
    };
  }, [active, c.id, c.revision]);
  const r = active ? btn.current?.getBoundingClientRect() : null;
  return (
    <>
      <button
        type="button"
        ref={btn}
        aria-expanded={active}
        aria-controls={active ? id : undefined}
        aria-label={"Hóa đơn " + c.name}
        style={{ cursor: "pointer", border: 0, padding: 0, background: "transparent" }}
        onMouseEnter={peek}
        onFocus={peek}
        onMouseLeave={leave}
        onClick={(e) => {
          e.stopPropagation();
          stop();
          if (open === "pin") close();
          else set("pin");
        }}
      >
        <Badge tone={c.invoiceComplete ? "success" : "warning"}>
          {c.invoiceComplete ? "Đủ 4 mục" : "Thiếu thông tin"}
        </Badge>
      </button>
      {r &&
        createPortal(
          <div
            id={id}
            role="region"
            aria-label="Chi tiết hóa đơn"
            ref={panel}
            onMouseEnter={stop}
            onMouseLeave={leave}
            onClick={(e) => e.stopPropagation()}
            style={{
              position: "fixed",
              zIndex: 1000,
              left: Math.max(8, Math.min(r.left, window.innerWidth - 364)),
              ...(r.bottom + 310 < window.innerHeight
                ? { top: r.bottom + 5 }
                : { bottom: window.innerHeight - r.top + 5 }),
              background: "white",
              color: "#203532",
              boxShadow: "0 8px 30px #112e3026",
              border: "1px solid #d6e2dd",
              borderRadius: 12,
              width: "min(350px,94vw)",
              padding: 16,
              font: "14px/1.4 system-ui",
              maxHeight: "min(300px,46vh)",
              overflow: "auto",
              overflowWrap: "anywhere",
              userSelect: "text",
            }}
          >
            <strong>{c.name}</strong> · {open === "pin" ? "Đã ghim" : "Bấm để ghim"}
            {info === undefined ? (
              <p>Đang tải…</p>
            ) : !info ? (
              <p>Không tải được thông tin.</p>
            ) : (
              [
                ["Tên công ty", info.companyName],
                ["Địa chỉ công ty", info.billingAddress],
                ["Mã số thuế", info.taxCode],
                ["Email nhận hóa đơn", info.invoiceEmails],
              ].map(([label, v]) => (
                <div key={label}>
                  <small style={{ display: "block", marginTop: 8, color: "#586765" }}>
                    {label}
                  </small>
                  {v || "Chưa nhập"}
                </div>
              ))
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
