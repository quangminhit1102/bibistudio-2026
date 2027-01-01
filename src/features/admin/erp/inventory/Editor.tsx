import { Workbook } from "../Workbook";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../shared/ui/primitives";
import { num, day, positive } from "../sales/model";
import {
  identity,
  actions,
  effects,
  decimal,
  quantity,
  useRead,
  type Draft,
  type Sku,
  type Page,
} from "./model";
import { Balance, Failure } from "./Lists";

function Picker({ add, last }: { last?: string; add: (s: Sku) => void }) {
  const [q, search] = useState(""),
    [offset, page] = useState(0);
  const [index, select] = useState(0);
  const [focused, focus] = useState(false);
  const result = useRead<Page<Sku>>(
    "/stock?active=1&" + new URLSearchParams({ q, offset: String(offset) }),
  );
  function choose(s: Sku) {
    search("");
    page(0);
    select(0);
    add(s);
  }
  const rows = result.isSuccess ? result.data.rows : [];
  const selected = rows[index];
  return (
    <div className="stock-picker">
      <label>
        Tìm SKU
        <input
          id="stock-picker"
          autoComplete="off"
          value={focused ? q : q || last || ""}
          onFocus={() => focus(true)}
          onBlur={() => focus(false)}
          maxLength={191}
          placeholder="Quét mã vạch hoặc tìm theo tên"
          onChange={(e) => {
            search(e.target.value);
            page(0);
            select(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter" && selected) {
              e.preventDefault();
              choose(selected);
            }
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const next = Math.max(
                0,
                Math.min(rows.length - 1, index + (e.key === "ArrowDown" ? 1 : -1)),
              );
              select(next);
              document.getElementById("choice-" + next)?.scrollIntoView?.({ block: "nearest" });
            }
          }}
        />
      </label>
      <small>↑ ↓ chọn · Enter thêm dòng. Dòng trùng mã được cộng khi ghi kho.</small>
      {result.isPending ? (
        <p role="status">Đang tìm…</p>
      ) : result.isError ? (
        <Failure error={result.error} retry={() => result.refetch()} />
      ) : !rows.length ? (
        <p role="status">Không tìm thấy SKU đang dùng.</p>
      ) : null}
      <div className="stock-options">
        {rows.map((s, i) => (
          <button
            key={s.id}
            type="button"
            id={"choice-" + i}
            aria-label={"Thêm " + identity(s)}
            aria-current={selected === s}
            onClick={() => choose(s)}
          >
            <span>+ {identity(s)}</span>
            <small>
              Tồn {num(s.onHand)} {s.unit}
            </small>
          </button>
        ))}
      </div>
      {(offset > 0 || result.data?.more) && (
        <div className="erp-tools">
          <Button
            disabled={!offset}
            onClick={() => {
              page(offset - 25);
              select(0);
            }}
          >
            Trước
          </Button>
          <Button
            disabled={!result.data?.more}
            onClick={() => {
              page(offset + 25);
              select(0);
            }}
          >
            Sau
          </Button>
        </div>
      )}
    </div>
  );
}
export function Editor({
  draft: d,
  change,
  review,
  imported,
}: {
  imported: (preserveForm: boolean) => void;
  draft: Draft;
  change: (d: Draft) => void;
  review: (ready: Draft) => void;
}) {
  const editing = d.action === "create" || d.action === "edit",
    adjust = d.action === "adjust";
  const [checked, validate] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState<string>();
  useEffect(() => {
    if (!focus) return;
    const node = document.getElementById(focus);
    node?.focus();
    if (node instanceof HTMLInputElement) node.select();
    setFocus(undefined);
  }, [focus]);
  function update(patch: Partial<Draft>) {
    change({ ...d, ...patch });
  }
  const quick = adjust || d.action === "create";
  const valid = d.lines.length > 0 && d.lines.every((l) => positive(l.qty));
  const summary = quick && valid ? effects(d) : [];
  const suggestion = !summary.length
    ? ""
    : adjust
      ? (d.direction === 1 ? "Tăng" : "Giảm") +
        " số lượng sản phẩm " +
        quantity(summary[0].total) +
        " " +
        (summary[0].line.unit || "sản phẩm").toLocaleLowerCase("vi")
      : "Nhập kho " + summary.length + " mã sản phẩm";
  const reason = d.reason.trim() || suggestion || (quick ? "" : actions[d.action]);
  const missingReason = !quick && !reason;
  const invalidDate = !d.day || d.day < "1000-01-02" || d.day > "9999-12-31";
  function check() {
    validate(true);
    if (
      ((editing || adjust) &&
        (invalidDate || !d.lines.length || d.lines.some((l) => !positive(l.qty)))) ||
      missingReason
    ) {
      requestAnimationFrame(() =>
        (editing && !d.lines.length
          ? document.getElementById("stock-picker")
          : area.current?.querySelector<HTMLElement>('[aria-invalid="true"]')
        )?.focus(),
      );
      return;
    }
    review({ ...d, reason });
  }
  return (
    <div className="stock-card" ref={area}>
      {d.doc && (
        <h2>
          {d.doc.code} · Lần {d.doc.revision}
        </h2>
      )}
      {(editing || adjust) && (
        <div className="erp-tools">
          <label>
            Ngày nghiệp vụ
            <input
              type="date"
              min="1000-01-02"
              max="9999-12-31"
              aria-invalid={checked && invalidDate}
              value={d.day}
              onChange={(e) => update({ day: e.target.value })}
            />
          </label>
          {checked && invalidDate && <span role="alert">Chọn ngày hợp lệ.</span>}
          {adjust ? (
            <label>
              Loại điều chỉnh
              <select
                value={d.direction}
                onChange={(e) => update({ direction: Number(e.target.value), reason: "" })}
              >
                <option value={1}>Tăng (+)</option>
                <option value={-1}>Giảm (−)</option>
              </select>
            </label>
          ) : (
            <label>
              Ghi chú
              <input
                maxLength={2000}
                value={d.notes}
                onChange={(e) => update({ notes: e.target.value })}
              />
            </label>
          )}
        </div>
      )}
      {editing && (
        <Workbook
          draft={{
            ...d,
            reason: d.reason.trim() || (d.action === "create" ? "Nhập kho từ Excel" : reason),
          }}
          imported={imported}
          stock={(rows) => {
            if (
              rows.length + d.lines.length > 1000 ||
              rows.some((r) => d.lines.some((l) => l.itemId === r.itemId))
            )
              return false;
            update({ lines: [...d.lines, ...rows] });
            return true;
          }}
        />
      )}
      {editing && d.lines.length < 1000 && (
        <Picker
          last={d.lines.at(-1)?.name}
          add={(s) => {
            setFocus("qty-" + d.lines.length);
            update({ lines: [...d.lines, { ...s, itemId: s.id, qty: "1" }] });
          }}
        />
      )}
      {checked && !d.lines.length && <p role="alert">Chọn ít nhất một SKU.</p>}
      {!adjust && (
        <h2>
          {d.lines.length} dòng {editing && "· tối đa 1.000"}
        </h2>
      )}
      {d.lines.map((l, i) => (
        <div className="stock-row" key={i}>
          <div>
            <strong>
              {!adjust && i + 1 + ". "}
              {identity(l)}
            </strong>
            <small>
              Tồn hiện tại: {num(l.onHand)} {l.unit}
            </small>
          </div>
          {editing || adjust ? (
            <label>
              Số lượng dòng {i + 1}
              <input
                id={"qty-" + i}
                inputMode="decimal"
                value={l.qty}
                maxLength={15}
                aria-invalid={checked && !positive(l.qty)}
                aria-describedby={"qty-error-" + i}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && editing) {
                    e.preventDefault();
                    setFocus("stock-picker");
                  }
                }}
                onChange={(e) =>
                  update({
                    lines: d.lines.map((v, j) =>
                      j === i ? { ...v, qty: e.target.value.replace(",", ".") } : v,
                    ),
                  })
                }
              />
              {checked && !positive(l.qty) && (
                <span role="alert" id={"qty-error-" + i}>
                  Nhập số dương đến 1 tỷ, tối đa 4 số lẻ.
                </span>
              )}
            </label>
          ) : (
            <b>
              {num(l.qty)} {l.unit} {l.nonPosting ? "· Không ghi kho" : ""}
            </b>
          )}
          {editing && (
            <Button
              aria-label={"Xóa dòng " + (i + 1)}
              onClick={() => {
                update({ lines: d.lines.filter((_, j) => i !== j) });
                setFocus(
                  d.lines.length === 1 ? "stock-picker" : "qty-" + Math.min(i, d.lines.length - 2),
                );
              }}
            >
              Xóa
            </Button>
          )}
        </div>
      ))}
      {summary.length > 0 && (
        <div className="stock-impact">
          {summary.map(({ line, before, after }) => (
            <div key={line.itemId}>
              <span>{adjust ? "Tồn sau điều chỉnh" : line.name}</span>
              <strong>
                {after < 0n
                  ? "Thiếu " + quantity(-after)
                  : quantity(before) + " → " + quantity(after)}{" "}
                {line.unit}
              </strong>
            </div>
          ))}
        </div>
      )}
      <label>
        Lý do
        <textarea
          maxLength={500}
          rows={2}
          placeholder={quick ? "Tự điền theo loại và số lượng" : "Không bắt buộc"}
          value={d.reason || suggestion}
          aria-invalid={checked && missingReason}
          onChange={(e) => update({ reason: e.target.value })}
          onFocus={(e) => {
            if (quick && !d.reason) e.target.select();
          }}
        />
      </label>
      {checked && missingReason && <span role="alert">Nhập lý do trước khi tiếp tục.</span>}
      <div className="erp-tools">
        <Button variant="primary" onClick={check}>
          {quick
            ? summary.some((r) => r.after < 0n && r.after !== r.before)
              ? "Xem lại"
              : actions[d.action]
            : "Xem lại"}
        </Button>
      </div>
    </div>
  );
}
export function Review({
  draft: d,
  back,
  submit,
}: {
  draft: Draft;
  back: () => void;
  submit: () => void;
}) {
  const rows = effects(d);
  const negative = rows.some((r) => r.after < 0n && r.after !== r.before);
  const posts = d.action !== "edit" && !(d.action === "void" && d.doc?.status === "draft");
  return (
    <div className="stock-card">
      <h2>
        {actions[d.action]} · {d.doc?.code ?? day(d.day)}
      </h2>
      <p>
        {day(d.day)} · {d.lines.length} dòng · {rows.length} SKU
      </p>
      {d.notes && <p>{d.notes}</p>}
      <strong>Lý do: {d.reason.trim() || actions[d.action]}</strong>
      <p>
        {posts
          ? "Dự kiến theo số dư lúc mở. Máy chủ kiểm tra lại khi ghi sổ."
          : "Phiếu nháp không làm thay đổi tồn kho."}
      </p>
      {rows.map(({ line, total, before, after }) => (
        <div className="stock-row" key={line.itemId}>
          <strong>{identity(line)}</strong>
          <span>
            {posts && after < before ? "−" : posts && after > before ? "+" : ""}
            {quantity(total)} {line.unit} {total === 0n ? "· Không ghi kho" : ""}
          </span>
          <div>
            {after < 0n ? (
              "Thiếu " + quantity(-after)
            ) : (
              <>
                {quantity(before)} → <Balance value={decimal(after)} />
              </>
            )}
          </div>
        </div>
      ))}
      {negative && (
        <p role="alert">Không đủ tồn kho. Giảm số lượng hoặc nhập thêm hàng trước khi ghi sổ.</p>
      )}
      <div className="erp-tools">
        <Button onClick={back}>Quay lại sửa</Button>
        <Button
          variant={
            negative || d.action === "void" || d.action === "reverse" ? "destructive" : "primary"
          }
          disabled={negative}
          onClick={submit}
        >
          {actions[d.action]}
        </Button>
      </div>
    </div>
  );
}
