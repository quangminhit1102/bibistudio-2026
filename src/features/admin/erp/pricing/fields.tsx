import { VndInput } from "@/features/admin/shared/forms/VndInput";
import { useState, useRef, useId } from "react";
import { Plus } from "lucide-react";
import { Modal, Button } from "../../shared/ui/primitives";
import { sku, customerLabel, normalize, type Edit, source, money } from "./model";
export function Reason({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const hint = useId();
  const invalid = value.length > 0 && !value.trim();
  return (
    <>
      <label>
        Lý do
        <input
          aria-describedby={hint}
          aria-invalid={invalid}
          maxLength={1000}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      </label>
      <small id={hint} role={invalid ? "alert" : undefined}>
        {invalid
          ? "Nhập lý do, không chỉ dùng khoảng trắng."
          : "Cần lý do chung cho tất cả các ô trước khi lưu."}
      </small>
    </>
  );
}

export function PriceInput({
  edit: { item, customer, cell },
  initial,
  reason: initialReason,
  fallback,
  apply,
  close,
}: {
  edit: Edit;
  initial?: string;
  reason: string;
  fallback: string;
  apply: (price: string, review: boolean, reason: string) => void;
  close: () => void;
}) {
  const [reason, explain] = useState(initialReason);
  const hint = useId();
  const focus = useRef<HTMLInputElement>(null);
  const [value, set] = useState(initial ?? (cell?.price ?? item.defaultPrice).replace(/\.0+$/, ""));
  const price = normalize(value, !!customer);
  const reset = price === "0";
  const allowed = !!price && (!reset || !!cell?.price || !!initial);
  return (
    <Modal
      open
      title={customer ? "Giá riêng" : "Giá mặc định"}
      initialFocus={focus}
      description={sku(item)}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <form
        className="erp-panel erp-prices"
        onSubmit={(event) => {
          event.preventDefault();
          if (allowed && reason.trim()) apply(price!, true, reason);
        }}
      >
        <strong>
          {customer ? customerLabel(customer) : "Áp dụng cho mọi khách không có giá riêng"}
        </strong>
        <p>
          Hiện tại: {source(cell?.price)} · {money(cell?.price ?? item.defaultPrice)}
        </p>
        <label>
          Giá (₫)
          <VndInput
            ref={focus}
            inputMode="decimal"
            value={value}
            aria-describedby={hint}
            aria-invalid={!allowed}
            onValue={set}
          />
        </label>
        <p id={hint} role={allowed ? undefined : "alert"}>
          {!value && !allowed
            ? "Nhập giá bán."
            : reset && !allowed
              ? customer
                ? "Ô này đã dùng giá mặc định. Nhập giá dương để đặt giá riêng."
                : "Giá mặc định phải lớn hơn 0."
              : "Nhập giá dương đến 1.000.000.000 ₫, tối đa 4 chữ số thập phân, dùng dấu phẩy cho phần lẻ."}
          {cell?.price ? " Nhập 0 để bỏ giá riêng." : ""}
        </p>
        <Reason value={reason} onChange={explain} />
        {customer && <Button onClick={() => set("X")}>X · Không bán</Button>}
        {(cell?.price || (customer && initial)) && (
          <Button onClick={() => set("0")}>Dùng mặc định · {money(fallback)}</Button>
        )}

        <div className="erp-tools">
          <Button onClick={close}>Hủy</Button>
          <Button disabled={!allowed} onClick={() => apply(price!, false, reason)}>
            <Plus size={16} aria-hidden />
            Thêm vào bản nháp
          </Button>
          <Button variant="primary" disabled={!allowed || !reason.trim()} type="submit">
            Xem và lưu
          </Button>
        </div>
      </form>
    </Modal>
  );
}
