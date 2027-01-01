import { InvoiceFields, blankInvoice, validEmails, type Invoice } from "../Invoice";
import { VndInput } from "@/features/admin/shared/forms/VndInput";
import { Plus } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "../../shared/ui/primitives";
import {
  cart,
  errorText,
  money,
  positive,
  source,
  useSales,
  type Page,
  type Line,
  type Form,
  type Slip,
  type Mode,
} from "./model";
import { Totals } from "./Paper";

type Option = Partial<Invoice> & {
  id: string;
  name: string;
  code?: string;
  barcode?: string;
  unit?: string;
  address?: string;
  vat?: number;
  vatRate?: number;
  revision?: number;
};
import { stockHints } from "./model";
type Quote = {
  onHand?: string;
  token?: string;
  itemId: string;
  price: string | null;
  source: "default" | "custom" | "manual";
  customerId: string;
};
export function Picker({
  selected = "",
  filter = false,
  customer = false,
  choose,
  input,
}: {
  selected?: string;
  customer?: boolean;
  filter?: boolean;
  choose: (v: Option, label: string) => void;
  input?: RefObject<HTMLInputElement | null>;
}) {
  const { api, key } = useSales();
  const [open, show] = useState(false),
    [q, search] = useState(""),
    [index, mark] = useState(0),
    [offset, page] = useState(0);
  const kind = filter ? "customer-options" : customer ? "customers" : "items";
  const label = filter ? "Khách hàng" : customer ? "Tìm khách hàng" : "Tìm sản phẩm";
  const results = useQuery({
    queryKey: [...key, kind, q, offset],
    queryFn: ({ signal }) =>
      api<Page<Option>>(
        "/" + kind + "?q=" + encodeURIComponent(q) + "&offset=" + offset,
        undefined,
        signal,
      ),
    enabled: open,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  });
  const rows = results.data?.rows ?? [];
  function optionLabel(row: Option) {
    const details = [row.code, row.barcode, row.unit].filter(Boolean);
    const duplicate = rows.some(
      (other) => other.id !== row.id && other.name === row.name && other.code === row.code,
    );
    if (filter && (!row.code || duplicate || offset > 0 || results.data?.more))
      details.push(row.id);
    return details.join(" · ");
  }
  function pick(v: Option) {
    choose(v, optionLabel(v));
    search("");
    page(0);
    mark(0);
    show(false);
  }
  return (
    <div
      className="sale-picker"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) show(false);
      }}
    >
      <label>
        {label}
        <input
          type="search"
          ref={input}
          aria-label={label}
          autoComplete="off"
          maxLength={100}
          placeholder={customer || filter ? "Mã hoặc tên khách" : "Quét mã, nhập tên hoặc mã hàng"}
          value={open ? q : selected || q}
          onClick={() => show(true)}
          onFocus={() => show(true)}
          onChange={(e) => {
            search(e.target.value);
            show(true);
            mark(0);
            page(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") show(false);
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              show(true);
              mark(
                Math.max(0, Math.min(rows.length - 1, index + (e.key === "ArrowDown" ? 1 : -1))),
              );
            }
            if (e.key === "Enter" && open && rows[index]) {
              e.preventDefault();
              pick(rows[index]);
            }
          }}
        />
      </label>
      {open && (
        <div className="sale-options" onPointerDown={(e) => e.preventDefault()}>
          {results.isPending ? (
            <p>Đang tìm…</p>
          ) : results.error ? (
            <p role="alert">
              {errorText(results.error)} <button onClick={() => results.refetch()}>Thử lại</button>
            </p>
          ) : !rows.length ? (
            <p>Không tìm thấy kết quả</p>
          ) : (
            rows.map((r, i) => (
              <button
                key={r.id}
                type="button"
                ref={(n) => {
                  if (i === index) n?.scrollIntoView?.({ block: "nearest" });
                }}
                aria-current={i === index}
                onClick={() => pick(r)}
              >
                {r.name} <small>{optionLabel(r)}</small>
              </button>
            ))
          )}
          <div className="erp-tools">
            {offset > 0 && (
              <button
                onClick={() => {
                  page(offset - 25);
                  mark(0);
                }}
              >
                Trước
              </button>
            )}
            {results.data?.more && (
              <button
                onClick={() => {
                  page(offset + 25);
                  mark(0);
                }}
              >
                Tiếp
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function initial(mode: Mode, canToggleVat: boolean, s?: Slip): Form {
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Ho_Chi_Minh" }).format(
    new Date(),
  );
  return {
    day: mode === "edit" ? s!.day : today,
    name: s?.name ?? "",
    invoice: s?.invoice,
    customerId: s?.customerId ?? null,
    customerRevision: s?.customerRevision ?? null,
    address: s?.address ?? "",
    vat: (mode === "clone" && !canToggleVat ? s?.customerVat : s?.vat) ?? false,
    vatRate:
      mode === "clone" && !canToggleVat ? (s?.customerVatRate ?? 10) : (s?.vatRate ?? (s ? 8 : 10)),
    notes: s?.notes ?? "",
    lines: s?.lines ?? [],
  };
}

export function Editor({
  mode,
  order,
  review,
  onChange,
  back,
}: {
  mode: Mode;
  order?: Slip;
  review: (form: Form, intent: "save" | "issue" | "review" | "print") => void;
  onChange: () => void;
  back: () => void;
}) {
  const { api, can } = useSales();
  const [form, set] = useState(() => initial(mode, can("vat_toggle"), order));
  const [selected, select] = useState<Option>(),
    [qty, count] = useState("1"),
    [busy, wait] = useState(false),
    [error, fail] = useState("");
  const focusAfterAdd = useRef(false);
  useLayoutEffect(() => {
    if (!busy && focusAfterAdd.current) {
      focusAfterAdd.current = false;
      itemInput.current?.focus();
    }
  }, [busy, selected]);
  const qtyInput = useRef<HTMLInputElement>(null),
    itemInput = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLFieldSetElement>(null);
  const { lines, customerId } = form;
  const totals = cart(form);
  const changed =
    lines.some((l) => l.priceCustomerId && l.priceCustomerId !== customerId) ||
    (!!lines.length && !!order && order.customerId !== customerId);
  useEffect(() => {
    if (selected) qtyInput.current?.select();
  }, [selected]);
  function update(fields: Partial<Form>) {
    onChange();
    set({ ...form, ...fields });
    fail("");
  }
  function edit(i: number, values: Partial<Line>) {
    update({ lines: lines.map((l, j) => (i === j ? { ...l, ...values } : l)) });
  }
  const hints = stockHints(lines);
  async function quote(index?: number | "all") {
    const add = index === undefined && selected;
    if (!customerId) return fail("Chọn khách hàng trước khi lấy giá.");
    if (add && !positive(qty)) {
      qtyInput.current?.select();
      return fail("Số lượng phải lớn hơn 0, tối đa 1 tỷ và không quá 4 chữ số lẻ.");
    }
    const targets = add
      ? [add.id]
      : index === undefined || index === "all"
        ? lines.map((l) => l.itemId)
        : [lines[index].itemId];
    if (targets.includes(null))
      return fail("Dòng chỉ dùng cho báo cáo cần được thay bằng sản phẩm đang bán.");
    wait(true);
    fail("");
    try {
      const data = await api<Page<Quote>>("/quotes", { customerId, itemIds: targets });
      if (data.rows.some((q) => q.source === "manual"))
        return fail("Sản phẩm được đánh dấu X · Không bán cho khách hàng này.");
      function from(q: Quote, previous?: Line) {
        return {
          id: undefined,
          copiedFrom: previous?.id ?? previous?.copiedFrom,
          price: q.price ?? "",
          quote: q.token,
          onHand: q.onHand,
          priceSource: q.source,
          priceCustomerId: q.customerId,
        };
      }
      if (add) {
        update({
          lines: [
            ...lines,
            {
              itemId: add.id,
              name: add.name,
              unit: add.unit ?? "",
              barcode: add.barcode ?? "",
              qty,
              ...from(data.rows[0]),
            },
          ],
        });
        select(undefined);
        count("1");
        focusAfterAdd.current = true;
      } else if (typeof index === "number") edit(index, from(data.rows[0], lines[index]));
      else update({ lines: lines.map((l, i) => ({ ...l, ...from(data.rows[i], l) })) });
    } catch (e) {
      fail(errorText(e));
    } finally {
      wait(false);
    }
  }
  function check(intent: "save" | "issue" | "review" | "print") {
    if (form.invoice && !validEmails(form.invoice.invoiceEmails)) {
      const el = root.current?.querySelector<HTMLInputElement>(".invoice-tags input");
      const panel = el?.closest("details");
      if (panel) panel.open = true;
      el?.focus();
      return;
    }
    if (!customerId && !(mode === "edit" && order?.legacy))
      return fail("Chọn khách hàng cho phiếu.");
    if (!lines.length) return fail("Thêm ít nhất một sản phẩm.");
    if (selected) return fail("Thêm hoặc bỏ sản phẩm đang chọn trước khi tiếp tục.");
    const invalid = root.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]');
    if (invalid) {
      const details = invalid.closest("details");
      if (details) details.open = true;
      invalid.focus();
      return fail("Kiểm tra các trường được đánh dấu.");
    }
    review(form, intent);
  }
  return (
    <fieldset ref={root} disabled={busy} className="sale-editor">
      <div className="sale-grid">
        <div className="sale-card">
          <h2>01 · Khách hàng</h2>
          <Picker
            customer
            selected={form.name}
            choose={(c) => {
              update({
                name: c.name,
                customerId: c.id,
                invoice:
                  c.id === form.customerId && form.invoice
                    ? form.invoice
                    : {
                        companyName: c.companyName ?? "",
                        billingAddress: c.billingAddress ?? "",
                        taxCode: c.taxCode ?? "",
                        invoiceEmails: c.invoiceEmails ?? "",
                      },
                customerRevision: Number(c.revision),
                vatRate:
                  c.id === form.customerId
                    ? form.vatRate
                    : mode === "edit" && c.id === order?.customerId
                      ? (order.vatRate ?? 8)
                      : Number(c.vatRate ?? 10),
                vat:
                  mode === "edit" && order?.customerId === c.id
                    ? form.customerId === c.id
                      ? form.vat
                      : order.vat
                    : Number(c.vat) === 1,
                address: c.address ?? "",
              });
              itemInput.current?.focus();
            }}
          />

          {customerId && (
            <details key={customerId} open>
              <summary>
                Thông tin xuất hóa đơn · {form.invoice?.companyName || "Chưa có tên công ty"}{" "}
                {form.invoice?.taxCode}
              </summary>
              <small>Chỉnh sửa chỉ áp dụng cho phiếu này.</small>
              <InvoiceFields
                value={form.invoice ?? blankInvoice}
                change={(invoice) => update({ invoice })}
              />
            </details>
          )}
          {order?.legacy && (
            <p className="sale-warning">
              Phiếu Excel tái dựng. Đổi khách, số lượng hoặc giá sẽ dùng tổng dòng cho cả hai báo
              cáo. Khi nhân bản, hãy chọn lại khách để kiểm tra thông tin.
            </p>
          )}
          {changed && (
            <p className="sale-warning">
              Đổi khách vẫn giữ giá các dòng đã thêm. Chọn áp lại giá nếu cần.
            </p>
          )}
          <label>
            Địa chỉ
            <textarea
              rows={2}
              value={form.address}
              maxLength={2000}
              onChange={(e) => update({ address: e.target.value })}
            />
          </label>
        </div>
        <div className="sale-card">
          <h2>02 · Thông tin phiếu</h2>
          <label>
            Ngày bán
            <input
              type="date"
              min="1000-01-02"
              max="9999-12-31"
              value={form.day}
              aria-invalid={!form.day || form.day < "1000-01-02" || form.day > "9999-12-31"}
              onChange={(e) => update({ day: e.target.value })}
            />
          </label>
          <div className="sale-tax">
            {" "}
            <label>
              <input
                type="checkbox"
                checked={form.vat}
                disabled={!can("vat_toggle")}
                onChange={(e) =>
                  update({
                    vat: e.target.checked,
                    vatRate:
                      Number.isInteger(form.vatRate) && form.vatRate! >= 0 && form.vatRate! <= 100
                        ? form.vatRate
                        : 10,
                  })
                }
              />{" "}
              Tính VAT {form.vatRate ?? 10}%
            </label>
          </div>
          <label>
            Ghi chú
            <textarea
              rows={2}
              value={form.notes}
              maxLength={4000}
              onChange={(e) => update({ notes: e.target.value })}
            />
          </label>
        </div>
      </div>
      <div className="sale-card">
        <div className="erp-tools">
          <h2>03 · Hàng bán ({lines.length})</h2>
          {lines.length > 0 && (
            <Button variant="outline" onClick={() => quote("all")}>
              Áp lại giá tất cả
            </Button>
          )}
        </div>
        <small>↑ ↓ chọn hàng · Enter chọn · Enter tại số lượng để thêm · Esc đóng danh sách</small>
        <div className="erp-tools">
          <Picker selected={selected?.name} input={itemInput} choose={select} />
          <label>
            Số lượng
            <input
              ref={qtyInput}
              inputMode="decimal"
              value={qty}
              aria-invalid={!positive(qty)}
              onChange={(e) => {
                count(e.target.value.replace(",", "."));
                fail("");
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && selected && lines.length < 1000) void quote();
              }}
            />
          </label>
          <Button
            variant="primary"
            onClick={() => quote()}
            disabled={!selected || lines.length >= 1000}
          >
            <Plus size={16} aria-hidden /> Thêm dòng
          </Button>
          {selected && (
            <Button
              variant="ghost"
              onClick={() => {
                select(undefined);
                count("1");
              }}
            >
              Bỏ chọn
            </Button>
          )}
        </div>
        {error && <p role="alert">{error}</p>}
        {!lines.length && <p>Chưa có hàng. Tìm sản phẩm để thêm dòng đầu tiên.</p>}
        {lines.map((l, i) => (
          <div className="sale-row" key={i}>
            <div>
              <b>
                {i + 1}. {l.name}
              </b>
              <small>
                {l.barcode} · {l.unit} · {source[l.priceSource]}{" "}
                {l.priceCustomerId && l.priceCustomerId !== customerId && " · Khách trước"}
              </small>
              {hints[i] && <small role="status">{hints[i]}</small>}
            </div>
            <label>
              SL dòng {i + 1}
              <input
                inputMode="decimal"
                value={l.qty}
                aria-invalid={!positive(l.qty)}
                onChange={(e) => edit(i, { qty: e.target.value.replace(",", ".") })}
              />
              {!positive(l.qty) && <small>Nhập số dương, tối đa 4 số lẻ.</small>}
            </label>
            {can("price_override") && l.itemId ? (
              <label>
                Đơn giá dòng {i + 1}
                <VndInput
                  value={l.price}
                  aria-invalid={!positive(l.price) && !(l.id && l.price === "0")}
                  onValue={(price) =>
                    edit(i, {
                      id: undefined,
                      copiedFrom: l.id ?? l.copiedFrom,
                      quote: undefined,
                      price,
                      priceSource: "manual",
                      priceCustomerId: undefined,
                    })
                  }
                />
                {!positive(l.price) && !(l.id && l.price === "0") && (
                  <small>Nhập giá tay dương đến 1 tỷ, tối đa 4 số lẻ.</small>
                )}
              </label>
            ) : (
              <span>{money(l.price)}</span>
            )}
            <div>
              {totals && <b>{money(totals.amounts[i])}</b>}
              {l.id && l.price === "0" && <small>Giá 0 lịch sử · Cần giá dương để tạo mới</small>}
              {l.reportOnly && <small>Chỉ báo cáo · Không trừ kho</small>}
            </div>
            <div className="erp-tools">
              {l.itemId && (
                <Button variant="outline" onClick={() => quote(i)}>
                  Áp lại giá
                </Button>
              )}
              <Button
                variant="ghost"
                aria-label={"Xóa dòng " + (i + 1)}
                onClick={() => {
                  update({ lines: lines.filter((_, j) => j !== i) });
                  itemInput.current?.focus();
                }}
              >
                Xóa
              </Button>
            </div>
          </div>
        ))}
      </div>
      <div className="sale-card">
        {totals && <Totals data={totals} vat={form.vat} />}
        <div className="sale-commands">
          <Button variant="outline" onClick={back}>
            Quay lại
          </Button>
          {mode === "create" && can("confirm") ? (
            <>
              {can("print") && (
                <Button variant="outline" onClick={() => check("print")}>
                  In nháp
                </Button>
              )}
              <Button variant="primary" onClick={() => check("issue")}>
                Tạo phiếu
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={() => check("review")}>
                Xem lại phiếu
              </Button>
              <Button variant="primary" onClick={() => check("save")}>
                {mode === "edit" ? "Lưu thay đổi" : mode === "clone" ? "Lưu bản sao" : "Lưu nháp"}
              </Button>
            </>
          )}
        </div>
      </div>
    </fieldset>
  );
}
