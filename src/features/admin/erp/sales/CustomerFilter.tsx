import { useState } from "react";
import { Button } from "../../shared/ui/primitives";
import { Picker } from "./Editor";

export function CustomerFilter({ onChange }: { onChange: (id: string) => void }) {
  const [label, setLabel] = useState("");
  if (!label)
    return (
      <Picker
        filter
        choose={({ id, name }, label) => {
          setLabel(name + " · " + label);
          onChange(id);
        }}
      />
    );

  return (
    <div className="sale-picker">
      <span>{label}</span>{" "}
      <Button
        variant="outline"
        onClick={() => {
          setLabel("");
          onChange("");
        }}
      >
        Bỏ lọc khách hàng
      </Button>
    </div>
  );
}
