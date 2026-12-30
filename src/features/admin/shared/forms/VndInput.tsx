import { useState, useLayoutEffect, useRef, type ComponentProps } from "react";

// Keep decimal strings exact across the ERP boundary, including partially typed fractions.
function displayVnd(raw: string) {
  if (!/^\d+(?:\.\d*)?$/.test(raw)) return raw;
  const [whole, fraction] = raw.split(".");
  return (
    whole.replace(/\B(?=(\d{3})+(?!\d))/g, ".") + (fraction === undefined ? "" : "," + fraction)
  );
}

export function VndInput({
  value,
  defaultValue,
  name,
  onValue,
  ...props
}: Omit<ComponentProps<"input">, "onChange" | "value" | "defaultValue"> & {
  value?: string | number;
  defaultValue?: string;
  onValue?: (raw: string) => void;
}) {
  const [local, setLocal] = useState(defaultValue?.replace(/\.0+$/, "") ?? "");
  const raw = String(value ?? local);
  const formatted = displayVnd(raw);
  const caret = useRef<{ node: HTMLInputElement; right: number } | null>(null);
  useLayoutEffect(() => {
    if (!caret.current) return;
    const { node, right } = caret.current;
    caret.current = null;
    let pos = formatted.length;
    for (let n = right; n > 0 && pos > 0;) if (formatted[--pos] !== ".") n--;
    node.setSelectionRange(pos, pos);
  });
  return (
    <>
      <input
        inputMode="decimal"
        {...props}
        type="text"
        value={formatted}
        onChange={(e) => {
          const node = e.currentTarget;
          const typed = node.value.replace(/\s*(?:₫|đ|vnd)$/i, "").trim();
          const right = node.value
            .slice(node.selectionStart ?? node.value.length)
            .replaceAll(".", "").length;
          // Group separators belong to the display. A comma always starts the fraction.
          const next =
            typed.includes(",") || formatted.includes(".") || /^\d{1,3}(?:\.\d{3})+$/.test(typed)
              ? typed.replaceAll(".", "").replace(",", ".")
              : typed;
          caret.current = { node, right };
          if (value === undefined) setLocal(next);
          onValue?.(next);
        }}
      />
      {name && <input type="hidden" name={name} value={raw} />}
    </>
  );
}
