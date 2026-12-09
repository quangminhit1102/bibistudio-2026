import type { DesignElement } from "../../../../../../backend/src/homepage/design";
import { Button } from "../../../shared/ui/primitives";
import { ArrowUp, ArrowDown, Eye, EyeOff, Trash2, Type, Tag, MousePointer2 } from "lucide-react";
const elementLabels = {
  title: "Tiêu đề",
  subtitle: "Phụ đề",
  description: "Mô tả",
  primary: "Nút chính",
  secondary: "Nút phụ",
  text: "Văn bản",
  badge: "Nhãn",
};
export function ElementList({
  elements,
  selected,
  onSelect,
  onChange,
  mobile,
}: {
  elements: DesignElement[];
  selected: string;
  onSelect: (id: string) => void;
  onChange: (elements: DesignElement[]) => void;
  mobile: boolean;
}) {
  const move = (index: number, direction: number) => {
    const next = [...elements];
    [next[index], next[index + direction]] = [next[index + direction], next[index]];
    onChange(next);
  };
  return (
    <div>
      <h3>Danh sách phần tử</h3>
      {!elements.length && <p>Chưa có phần tử. Thêm văn bản hoặc khôi phục mặc định.</p>}
      <ol className="a-design-elements">
        {elements.map((element, index) => {
          const visible = mobile ? (element.mobile?.visible ?? element.visible) : element.visible;
          const Icon =
            element.type === "badge"
              ? Tag
              : element.type === "primary" || element.type === "secondary"
                ? MousePointer2
                : Type;
          const visibilityLabel = `${visible ? "Ẩn" : "Hiện"} phần tử ${index + 1}`;
          return (
            <li key={element.id} data-selected={selected === element.id} data-visible={visible}>
              <Button
                variant="ghost"
                className="a-design-element-select"
                aria-label={`${elementLabels[element.type]} ${index + 1}`}
                aria-pressed={selected === element.id}
                onClick={() => onSelect(element.id)}
              >
                <Icon size={16} aria-hidden="true" />
                <span>
                  <strong>{elementLabels[element.type]}</strong>
                  <small>
                    {element.type === "text" || element.type === "badge"
                      ? element.text || "Chưa có nội dung"
                      : "Liên kết nội dung"}
                  </small>
                </span>
              </Button>
              <div className="a-actions">
                <small className="a-design-visibility">{visible ? "Đang hiện" : "Đã ẩn"}</small>
                <Button
                  variant="ghost"
                  size="icon"
                  title={`Lên ${index + 1}`}
                  aria-label={`Lên ${index + 1}`}
                  disabled={!index}
                  onClick={() => move(index, -1)}
                >
                  <ArrowUp size={15} aria-hidden="true" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  title={`Xuống ${index + 1}`}
                  aria-label={`Xuống ${index + 1}`}
                  disabled={index === elements.length - 1}
                  onClick={() => move(index, 1)}
                >
                  <ArrowDown size={15} aria-hidden="true" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  title={visibilityLabel}
                  aria-label={visibilityLabel}
                  aria-pressed={
                    mobile ? (element.mobile?.visible ?? element.visible) : element.visible
                  }
                  onClick={() =>
                    onChange(
                      elements.map((e) =>
                        e.id !== element.id
                          ? e
                          : mobile
                            ? {
                                ...e,
                                mobile: { ...e.mobile, visible: !(e.mobile?.visible ?? e.visible) },
                              }
                            : { ...e, visible: !e.visible },
                      ),
                    )
                  }
                >
                  {visible ? (
                    <Eye size={15} aria-hidden="true" />
                  ) : (
                    <EyeOff size={15} aria-hidden="true" />
                  )}
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  title={`Xóa phần tử ${index + 1}`}
                  aria-label={`Xóa phần tử ${index + 1}`}
                  onClick={() => onChange(elements.filter((e) => e.id !== element.id))}
                >
                  <Trash2 size={15} aria-hidden="true" />
                </Button>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
