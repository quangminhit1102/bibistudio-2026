import { useState } from "react";
import { z } from "zod/v4";
export type Invoice = {
  companyName: string;
  billingAddress: string;
  taxCode: string;
  invoiceEmails: string;
};
export const blankInvoice: Invoice = {
  companyName: "",
  billingAddress: "",
  taxCode: "",
  invoiceEmails: "",
};
export const invoiceRows = (i: Invoice) => [
  ["Tên công ty", i.companyName],
  ["Địa chỉ xuất hóa đơn", i.billingAddress],
  ["Mã số thuế", i.taxCode],
  ["Email nhận hóa đơn", i.invoiceEmails],
];
export const validEmails = (s: string) =>
  !s || s.split(",").every((e) => z.email().safeParse(e.trim()).success);
export function EmailTags({
  value,
  change,
  disabled = false,
}: {
  value: string;
  change: (s: string) => void;
  disabled?: boolean;
}) {
  const [editing, set] = useState(false);
  const parts = value.split(",").map((x) => x.trim());
  const pending = editing ? (parts.pop() ?? "") : "";
  const tags = parts.filter(Boolean);
  function save(v: string) {
    const next = [...tags, ...v.split(/[,;\n]/)].map((s) => s.trim()).filter(Boolean);
    set(false);
    change([...new Set(next)].join(", "));
  }
  return (
    <div className="invoice-tags">
      {tags.map((v, i) => (
        <button
          key={i}
          type="button"
          disabled={disabled}
          aria-label={"Xóa " + v}
          className={validEmails(v) ? "" : "bad"}
          onClick={() =>
            change([...tags.filter((_, j) => j !== i), ...(editing ? [pending] : [])].join(", "))
          }
        >
          {v} ×
        </button>
      ))}
      <input
        aria-label="Email nhận hóa đơn"
        disabled={disabled}
        value={pending}
        placeholder="Nhập email rồi Enter"
        onChange={(e) => {
          const v = e.target.value;
          if (/[,;\n]/.test(v)) save(v);
          else {
            set(true);
            change([...tags, v].join(", "));
          }
        }}
        onBlur={() => {
          if (editing) save(pending);
        }}
        onKeyDown={(e) => {
          if (["Enter", ",", ";"].includes(e.key)) {
            e.preventDefault();
            save(pending);
          }
        }}
      />
      {!validEmails(value) && <small role="alert">Kiểm tra địa chỉ email.</small>}
    </div>
  );
}
export function InvoiceFields({ value, change }: { value: Invoice; change: (v: Invoice) => void }) {
  return (
    <div className="a-form-grid">
      {(["companyName", "billingAddress", "taxCode"] as const).map((k, i) => (
        <label key={k}>
          {invoiceRows(value)[i][0]}
          <input
            value={value[k]}
            maxLength={[255, 1000, 50][i]}
            onChange={(e) => change({ ...value, [k]: e.target.value })}
          />
        </label>
      ))}
      <div>
        Email nhận hóa đơn
        <EmailTags
          value={value.invoiceEmails}
          change={(invoiceEmails) => change({ ...value, invoiceEmails })}
        />
      </div>
    </div>
  );
}
