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
  return (
    <label className="a-field">
      {label}
      <input
        type="color"
        value={value.replace(/^#(.)(.)(.)$/, "#$1$1$2$2$3$3")}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}
export function TokenSelect<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly T[];
  onChange: (value: T) => void;
}) {
  return (
    <label className="a-field">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((option) => (
          <option key={option} value={option}>
            {(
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
              } as Record<string, string>
            )[option] ?? option}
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
  const style = (patch: Partial<DesignElement["style"]>) =>
    onChange({ ...element, style: { ...element.style, ...patch } });
  const override = (patch: NonNullable<DesignElement["mobile"]>) =>
    onChange({ ...element, mobile: { ...element.mobile, ...patch } });
  return (
    <div className="a-compose-stack">
      <h3>Thuộc tính phần tử</h3>
      <GridPicker
        value={mobile ? (element.mobile?.place ?? element.place) : element.place}
        onChange={(place) => (mobile ? override({ place }) : onChange({ ...element, place }))}
      />
      <label>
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
          <label className="a-field">
            Độ đậm
            <input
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
          <label>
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
          {(element.type === "primary" ||
            element.type === "secondary" ||
            element.type === "badge") && (
            <>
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
                onChange={(radius) => style({ radius })}
              />
            </>
          )}
        </>
      )}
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
    </div>
  );
}
