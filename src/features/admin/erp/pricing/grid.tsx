import { VndInput } from "@/features/admin/shared/forms/VndInput";
import { useId, useRef, useState, type KeyboardEvent } from "react";
import { type usePriceDraft } from "./draft";
import {
  type Customer,
  type Item,
  type Cell,
  type Edit,
  type Draft,
  customerLabel,
  sku,
  money,
  normalize,
  source,
} from "./model";

type Props = {
  draft: ReturnType<typeof usePriceDraft>;
  items: Item[];
  customers: Customer[];
  cells: Cell[];
  view: number;
  only: boolean;

  kinds: Record<Customer["kind"], string>;
  sort: (key: string) => void;
  order: string;
  desc: boolean;
};
function CustomerHeader({ c, kind }: { c: Customer; kind: string }) {
  const [show, set] = useState(false);
  const id = useId();
  const code = c.code?.replace(
    /^ERP-([a-f0-9]{8})-[a-f0-9-]{27}$/i,
    (_, s) => "KH-" + s.toUpperCase(),
  );
  return (
    <div
      className="erp-price-client"
      onMouseEnter={() => set(true)}
      onMouseLeave={() => set(false)}
    >
      <button
        type="button"
        aria-describedby={show ? id : undefined}
        onFocus={() => set(true)}
        onClick={() => set(true)}
        onBlur={() => set(false)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            set(false);
          }
        }}
      >
        {c.name}
      </button>
      {show && (
        <span role="tooltip" id={id}>
          {c.name} · {code} · {kind} · {c.vat ? "VAT " + c.vat + "%" : "Không VAT"}
        </span>
      )}
    </div>
  );
}
export function Grid({
  draft,
  items,
  customers,
  cells,
  view,
  only,

  kinds,
  sort,
  order,
  desc,
}: Props) {
  const [error, fail] = useState("");
  const [typing, type] = useState<{ id: string; value: string }>();
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const product = view === 2;
  const prices = new Map(cells.map((c) => [c.itemId + ":" + c.customerId, c]));
  const edit = (item: Item, customer?: Customer): Edit => ({
    item,
    customer,
    cell: customer ? prices.get(item.id + ":" + customer.id) : undefined,
  });
  const value = (cell: Edit) => cell.cell?.price;
  const rows = product
    ? items.length
      ? [[edit(items[0])], ...customers.map((c) => [edit(items[0], c)])]
      : []
    : items
        .map((i) => [edit(i), ...customers.map((c) => edit(i, c))])
        .filter((row) => !only || (row[1] && value(row[1]) && value(row[1]) !== "0"));
  const id = (cell: Edit) => cell.item.id + ":" + (cell.customer?.id ?? "");
  function focus(r: number, c: number) {
    const target = rows[r]?.[c];
    if (!target) return false;
    const button = buttons.current.get(id(target));
    if (!button || button.disabled) return false;
    button.focus();
    return true;
  }
  function paste(r: number, c: number, text: string) {
    const changes: Draft[] = [];
    for (const [y, line] of text.replaceAll("\r", "").replace(/\n$/, "").split("\n").entries()) {
      for (const [x, raw] of line.split("\t").entries()) {
        const cell = rows[r + y]?.[c + x];
        if (!cell) {
          fail("Vùng dán vượt quá bảng đang hiển thị.");
          return false;
        }
        const price = normalize(raw, !!cell.customer);
        if (!price) {
          fail(
            sku(cell.item) +
              " · " +
              customerLabel(cell.customer) +
              ": giá không hợp lệ. Nhập giá dương, tối đa 4 số lẻ; chỉ giá riêng cho phép X hoặc xóa.",
          );
          return false;
        }
        changes.push({ ...cell, price });
      }
    }
    if (changes.length > 50 || !draft.batch(changes)) {
      fail("Không thể thêm cả khối. Tối đa 50 ô thay đổi.");
      return false;
    }
    fail("");
    return true;
  }
  function move(e: KeyboardEvent, r: number, c: number) {
    const offset = e.shiftKey ? -1 : 1;
    const target = rows[r].length;
    const next = c + offset;
    const tab = () =>
      next < 0 ? focus(r - 1, target - 1) : next === target ? focus(r + 1, 0) : focus(r, next);
    const moved =
      e.key === "ArrowRight"
        ? focus(r, c + 1)
        : e.key === "ArrowLeft"
          ? focus(r, c - 1)
          : e.key === "ArrowUp"
            ? focus(r - 1, c)
            : e.key === "ArrowDown"
              ? focus(r + 1, c)
              : e.key === "Tab" && tab();
    if (moved) e.preventDefault();
  }
  function price(cell: Edit, r: number, c: number) {
    const key = id(cell);
    const { item, customer } = cell;

    const raw = value(cell);
    const custom = customer && raw && raw !== "0";
    const label = money(custom ? raw : (value(edit(item)) ?? item.defaultPrice));
    const description = source(customer ? raw : null);
    const content = (
      <>
        {label}
        <small>{description}</small>
      </>
    );
    const name = [sku(item), customerLabel(customer), description, label].join(" · ");
    const disabled = draft.locked;
    const open = () => type({ id: key, value: customer ? (raw ?? "") : item.defaultPrice });
    return (
      <td
        key={key}
        className={
          (!customer ? "erp-base" : custom ? "erp-custom" : "erp-fallback") +
          (raw === "X" ? " price-manual" : "")
        }
      >
        {draft.enabled ? (
          typing?.id === key ? (
            <VndInput
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              onPaste={(e) => {
                const v = e.clipboardData.getData("text/plain");
                if (/[\t\n]/.test(v)) {
                  e.preventDefault();
                  if (paste(r, c, v)) type(undefined);
                }
              }}
              aria-label={"Sửa " + name}
              value={typing.value}
              onValue={(value) => type({ id: key, value })}
              onBlur={() => {
                paste(r, c, typing.value);
                type(undefined);
              }}
              onKeyDown={(e) => {
                if (["Enter", "Escape", "Tab", "ArrowUp", "ArrowDown"].includes(e.key)) {
                  if (e.key === "Escape") fail("");
                  if (e.key !== "Escape" && !paste(r, c, typing.value)) {
                    e.preventDefault();
                    return;
                  }
                  type(undefined);
                  if (e.key === "Tab" || e.key.startsWith("Arrow")) move(e, r, c);
                  else {
                    e.preventDefault();
                    requestAnimationFrame(() => focus(r, c));
                  }
                }
              }}
            />
          ) : (
            <button
              aria-label={name}
              ref={(el) => {
                if (el) buttons.current.set(key, el);
                else buttons.current.delete(key);
              }}
              disabled={disabled}
              onClick={open}
              onPaste={(e) => {
                e.preventDefault();
                paste(r, c, e.clipboardData.getData("text/plain"));
              }}
              onKeyDown={(e) => {
                move(e, r, c);
                if (e.metaKey || e.ctrlKey || e.altKey) return;
                if (e.key === "Delete" || e.key === "Backspace" || e.key.toLowerCase() === "x") {
                  e.preventDefault();
                  paste(r, c, e.key.toLowerCase() === "x" ? "X" : "");
                } else if (/^\d$/.test(e.key)) {
                  e.preventDefault();
                  type({ id: key, value: e.key });
                }
              }}
            >
              {content}
            </button>
          )
        ) : (
          content
        )}
      </td>
    );
  }
  function heading(key: string, label: string) {
    return (
      <th aria-sort={order === key ? (desc ? "descending" : "ascending") : "none"}>
        <button onClick={() => sort(key)}>
          {label}
          <span aria-hidden>{order === key ? (desc ? " ↓" : " ↑") : " ↕"}</span>
        </button>
      </th>
    );
  }
  return (
    <>
      {error && <p role="alert">{error}</p>}
      <div className="erp-scroll" role="region" tabIndex={0} aria-label="Bảng giá">
        <table className={product ? "price-list" : "price-grid"}>
          <thead>
            <tr>
              {product ? (
                <>
                  <th>Khách hàng</th>
                  <th>Giá bán</th>
                </>
              ) : (
                <>
                  {heading("name", "Sản phẩm")}
                  {heading("defaultPrice", "Mặc định")}
                  {customers.map((c) => (
                    <th key={c.id}>
                      <CustomerHeader c={c} kind={kinds[c.kind] ?? "—"} />
                    </th>
                  ))}
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => {
              const { item, customer } = row[0];
              return (
                <tr key={id(row[0])}>
                  <th scope="row">
                    {product ? (
                      customer ? (
                        <>
                          {customerLabel(customer)}
                          <small>{kinds[customer.kind]}</small>
                        </>
                      ) : (
                        "Giá mặc định"
                      )
                    ) : (
                      <>
                        {item.name}
                        <small>
                          {[item.code, item.barcode, item.unit].filter(Boolean).join(" · ") || "-"}
                        </small>
                      </>
                    )}
                  </th>
                  {row.map((v, c) => price(v, r, c))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!rows.length && <p>Không có dữ liệu phù hợp.</p>}
    </>
  );
}
