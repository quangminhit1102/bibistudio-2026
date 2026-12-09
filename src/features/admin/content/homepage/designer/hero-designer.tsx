import { useId, useState } from "react";
import {
  defaultHeroDesign,
  type HeroDesign,
  type DesignElement,
} from "../../../../../../backend/src/homepage/design";
import { Button, Card } from "../../../shared/ui/primitives";
import { ElementList } from "./element-list";
import { DesignProperties, TokenSelect, HexColor } from "./properties";
import "./hero-designer.css";
export function HeroDesigner({
  value,
  onChange,
  disabled,
}: {
  value: HeroDesign | null | undefined;
  onChange: (value: HeroDesign | null) => void;
  disabled: boolean;
}) {
  const design = value ?? defaultHeroDesign();
  const id = useId();
  const [selected, select] = useState(design.elements[0]?.id ?? ""),
    [mobile, setMobile] = useState(false);
  const element = design.elements.find((e) => e.id === selected) ?? design.elements[0];
  const update = (patch: Partial<HeroDesign>) => onChange({ ...design, ...patch });
  const add = (type: "text" | "badge") => {
    const base = defaultHeroDesign().elements[2];
    const next: DesignElement = {
      ...base,
      style: {
        ...base.style,
        ...(type === "badge"
          ? { bg: "#ffffff", fg: "#111111", radius: "full" as const, size: "sm" as const }
          : {}),
      },
      id: crypto.randomUUID(),
      type,
      text: type === "badge" ? "Nhãn mới" : "Văn bản mới",
      textEn: "",
    };
    update({ elements: [...design.elements, next] });
    select(next.id);
  };
  return (
    <Card>
      <fieldset
        className="a-compose-stack"
        disabled={disabled}
        style={{ border: 0, padding: 0, minWidth: 0 }}
      >
        <h2>Thiết kế trang chiếu</h2>
        <p>Tự thiết kế theo lưới; nội dung có sẵn luôn dùng chung VI/EN. Tối đa 12 phần tử.</p>
        <div className="a-actions">
          <Button aria-pressed={!mobile} onClick={() => setMobile(false)}>
            Desktop
          </Button>
          <Button aria-pressed={mobile} onClick={() => setMobile(true)}>
            Mobile
          </Button>
          <Button
            onClick={() => {
              onChange(null);
              select("title");
            }}
          >
            Khôi phục mặc định
          </Button>
        </div>
        <div className="a-hero-grid">
          <HexColor
            label="Màu lớp phủ"
            value={design.overlay.color}
            onChange={(color) => update({ overlay: { ...design.overlay, color } })}
          />
          <label className="a-field" htmlFor={`${id}-overlay`}>
            <span>
              Độ đậm lớp phủ{" "}
              <span className="a-design-value" aria-hidden="true">
                {Math.round(design.overlay.opacity * 100)}%
              </span>
            </span>
            <input
              id={`${id}-overlay`}
              type="range"
              aria-valuetext={`${Math.round(design.overlay.opacity * 100)}%`}
              min={0}
              max={0.8}
              step={0.05}
              value={design.overlay.opacity}
              onChange={(e) =>
                update({ overlay: { ...design.overlay, opacity: Number(e.target.value) } })
              }
            />
          </label>
          <TokenSelect
            label="Chiều rộng nội dung"
            value={design.contentWidth}
            options={["sm", "md", "lg", "full"]}
            labels={{ sm: "Hẹp", md: "Vừa", lg: "Rộng", full: "Toàn màn hình" }}
            onChange={(contentWidth) => update({ contentWidth })}
          />
          <TokenSelect
            label="Khoảng đệm"
            value={design.padding}
            options={["sm", "md", "lg"]}
            labels={{ sm: "Nhỏ", md: "Vừa", lg: "Lớn" }}
            onChange={(padding) => update({ padding })}
          />
        </div>
        <div className="a-actions">
          <Button disabled={design.elements.length >= 12} onClick={() => add("text")}>
            Thêm văn bản
          </Button>
          <Button disabled={design.elements.length >= 12} onClick={() => add("badge")}>
            Thêm nhãn
          </Button>
        </div>
        <div className="a-design-columns">
          <ElementList
            mobile={mobile}
            elements={design.elements}
            selected={element?.id ?? ""}
            onSelect={select}
            onChange={(elements) => update({ elements })}
          />
          {element && (
            <DesignProperties
              key={element.id}
              element={element}
              mobile={mobile}
              onChange={(next) =>
                update({ elements: design.elements.map((e) => (e.id === next.id ? next : e)) })
              }
            />
          )}
        </div>
      </fieldset>
    </Card>
  );
}
