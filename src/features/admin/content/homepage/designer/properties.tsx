import { useEffect, useId, useState, type ReactNode } from "react";
import { designSizes, type DesignElement } from "../../../../../../backend/src/homepage/design";
import { heroFonts } from "@/platform/site";
import { GridPicker } from "./grid-picker";
import { Button } from "../../../shared/ui/primitives";
export function HexColor({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (color: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const id = useId();
  useEffect(() => setDraft(value), [value]);
  const valid = /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(draft);
  return (
    <div className="a-field">
      <label htmlFor={id}>{label}</label>
      <div className="a-design-color">
        <input
          type="color"
          aria-label={`${label} — chọn màu`}
          value={value.replace(/^#(.)(.)(.)$/, "#$1$1$2$2$3$3")}
          onChange={(e) => {
            setDraft(e.target.value);
            onChange(e.target.value);
          }}
        />
        <input
          id={id}
          type="text"
          value={draft}
          maxLength={7}
          spellCheck={false}
          aria-invalid={!valid}
          aria-describedby={!valid ? `${id}-error` : undefined}
          onBlur={() => {
            if (!valid) setDraft(value);
          }}
          onChange={(e) => {
            const next = e.target.value;
            setDraft(next);
            if (/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(next)) onChange(next);
          }}
        />
      </div>
      {!valid && (
        <small id={`${id}-error`} role="alert" className="a-error">
          Mã màu gồm # và 3 hoặc 6 ký tự thập lục phân.
        </small>
      )}
    </div>
  );
}
const sizeLabels = {
  xs: "Rất nhỏ",
  sm: "Nhỏ",
  base: "Tiêu chuẩn",
  lg: "Lớn",
  xl: "Rất lớn",
  "2xl": "Tiêu đề nhỏ",
  "3xl": "Tiêu đề vừa",
  "4xl": "Tiêu đề lớn",
};
function PropertySection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="a-design-section">
      <legend>{title}</legend>
      <div className="a-design-fields">{children}</div>
    </fieldset>
  );
}
export function TokenSelect<T extends string>({
  label,
  value,
  options,
  onChange,
  labels,
}: {
  label: string;
  value: T;
  options: readonly T[];
  onChange: (value: T) => void;
  labels?: Partial<Record<T, string>>;
}) {
  return (
    <label className="a-field">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((option) => (
          <option key={option} value={option}>
            {labels?.[option] ??
              (
                {
                  sans: "Không chân",
                  display: "Tiêu đề",
                  left: "Trái",
                  center: "Giữa",
                  right: "Phải",
                  solid: "Nền đặc",
                  outline: "Viền",
                  ghost: "Trong suốt",
                  link: "Liên kết",
                  tight: "Hẹp",
                  normal: "Bình thường",
                  wide: "Rộng",
                  none: "Không",
                  full: "Tròn",
                  ...sizeLabels,
                } as Record<string, string>
              )[option] ??
              option}
          </option>
        ))}
      </select>
    </label>
  );
}
export function DesignProperties({
  element,
  mobile,
  onChange,
}: {
  element: DesignElement;
  mobile: boolean;
  onChange: (element: DesignElement) => void;
}) {
  const id = useId();
  const style = (patch: Partial<DesignElement["style"]>) =>
    onChange({ ...element, style: { ...element.style, ...patch } });
  const override = (patch: NonNullable<DesignElement["mobile"]>) =>
    onChange({ ...element, mobile: { ...element.mobile, ...patch } });
  return (
    <div className="a-compose-stack">
      <h3>Thuộc tính phần tử</h3>
      <PropertySection title="Vị trí">
        <GridPicker
          value={mobile ? (element.mobile?.place ?? element.place) : element.place}
          onChange={(place) => (mobile ? override({ place }) : onChange({ ...element, place }))}
        />
        <label className="a-design-checkbox">
          <input
            type="checkbox"
            checked={mobile ? (element.mobile?.visible ?? element.visible) : element.visible}
            onChange={(e) =>
              mobile
                ? override({ visible: e.target.checked })
                : onChange({ ...element, visible: e.target.checked })
            }
          />
          {mobile ? "Hiện trên Mobile" : "Hiển thị phần tử"}
        </label>
      </PropertySection>
      <PropertySection title="Chữ">
        <TokenSelect
          label="Cỡ chữ"
          value={mobile ? (element.mobile?.size ?? element.style.size) : element.style.size}
          options={designSizes}
          onChange={(size) => (mobile ? override({ size }) : style({ size }))}
        />
        <TokenSelect
          label="Căn chữ"
          value={
            mobile
              ? (element.mobile?.align ??
                (element.mobile?.place
                  ? ({ l: "left", c: "center", r: "right" } as const)[
                      element.mobile.place[1] as "l" | "c" | "r"
                    ]
                  : element.style.align))
              : element.style.align
          }
          options={["left", "center", "right"]}
          onChange={(align) => (mobile ? override({ align }) : style({ align }))}
        />
        {mobile ? (
          <Button
            onClick={() => {
              const { mobile: _mobile, ...desktop } = element;
              onChange(desktop);
            }}
          >
            Dùng thiết lập Desktop
          </Button>
        ) : (
          <>
            <TokenSelect
              label="Phông chữ"
              value={element.style.font}
              options={Object.keys(heroFonts) as (keyof typeof heroFonts)[]}
              onChange={(font) => style({ font })}
            />
            <label className="a-field" htmlFor={`${id}-weight`}>
              <span>
                Độ đậm{" "}
                <span className="a-design-value" aria-hidden="true">
                  {element.style.weight}
                </span>
              </span>
              <input
                id={`${id}-weight`}
                type="range"
                min={400}
                max={800}
                step={1}
                value={element.style.weight}
                onChange={(e) =>
                  style({ weight: Number(e.target.value) as DesignElement["style"]["weight"] })
                }
              />
            </label>
            <HexColor
              label="Màu chữ"
              value={element.style.color}
              onChange={(color) => style({ color })}
            />
            <label className="a-design-checkbox">
              <input
                type="checkbox"
                checked={element.style.uppercase}
                onChange={(e) => style({ uppercase: e.target.checked })}
              />
              Viết hoa
            </label>
            <TokenSelect
              label="Giãn chữ"
              value={element.style.tracking}
              options={["tight", "normal", "wide"]}
              onChange={(tracking) => style({ tracking })}
            />
          </>
        )}
      </PropertySection>
      {!mobile && (
        <>
          {(element.type === "primary" ||
            element.type === "secondary" ||
            element.type === "badge") && (
            <PropertySection title="Nút">
              <TokenSelect
                label="Kiểu nút"
                value={element.style.variant ?? "solid"}
                options={["solid", "outline", "ghost", "link"]}
                onChange={(variant) => style({ variant })}
              />
              <HexColor
                label="Màu nền"
                value={element.style.bg ?? "#ffffff"}
                onChange={(bg) => style({ bg })}
              />
              <HexColor
                label="Màu nhãn nút"
                value={element.style.fg ?? "#111111"}
                onChange={(fg) => style({ fg })}
              />
              <TokenSelect
                label="Bo góc"
                value={element.style.radius ?? "sm"}
                options={["none", "sm", "full"]}
                labels={{ none: "Vuông", sm: "Bo nhẹ", full: "Bo tròn" }}
                onChange={(radius) => style({ radius })}
              />
            </PropertySection>
          )}
        </>
      )}
      <PropertySection title="Nội dung">
        {element.type === "text" || element.type === "badge" ? (
          <>
            <label className="a-field">
              Văn bản VI
              <textarea
                maxLength={300}
                value={element.text}
                onChange={(e) => onChange({ ...element, text: e.target.value })}
              />
            </label>
            <label className="a-field">
              Văn bản EN
              <textarea
                maxLength={300}
                value={element.textEn}
                onChange={(e) => onChange({ ...element, textEn: e.target.value })}
              />
            </label>
          </>
        ) : (
          <p className="a-compose-hint">
            Nội dung liên kết từ tab Nội dung; không tạo bản sao VI/EN.
          </p>
        )}
      </PropertySection>
    </div>
  );
}
