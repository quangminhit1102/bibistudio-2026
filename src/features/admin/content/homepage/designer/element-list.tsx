import type { DesignElement } from "../../../../../../backend/src/homepage/design";
import { Button } from "../../../shared/ui/primitives";
export const elementLabels = {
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
        {elements.map((element, index) => (
          <li key={element.id}>
            <Button aria-pressed={selected === element.id} onClick={() => onSelect(element.id)}>
              {elementLabels[element.type]} {index + 1}
            </Button>
            <div className="a-actions">
              <Button
                aria-label={`Lên ${index + 1}`}
                disabled={!index}
                onClick={() => move(index, -1)}
              >
                ↑
              </Button>
              <Button
                aria-label={`Xuống ${index + 1}`}
                disabled={index === elements.length - 1}
                onClick={() => move(index, 1)}
              >
                ↓
              </Button>
              <Button
                aria-label={`Ẩn hiện ${index + 1}`}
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
                {(mobile ? (element.mobile?.visible ?? element.visible) : element.visible)
                  ? "Ẩn"
                  : "Hiện"}
              </Button>
              <Button
                aria-label={`Xóa phần tử ${index + 1}`}
                onClick={() => onChange(elements.filter((e) => e.id !== element.id))}
              >
                Xóa
              </Button>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
