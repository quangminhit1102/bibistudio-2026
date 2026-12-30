import { useState } from "react";
import { FilterX } from "lucide-react";
import { Button } from "../../shared/ui/primitives";
import { Picker } from "./Editor";

export function CustomerFilter({ onChange }: { onChange: (id: string) => void }) {
  const [label, setLabel] = useState("");
  return (
    <>
      <Picker
        selected={label}
        filter
        choose={({ id, name }, label) => {
          setLabel(name + " · " + label);
          onChange(id);
        }}
      />
      {label && (
        <Button
          variant="outline"
          onClick={() => {
            setLabel("");
            onChange("");
          }}
        >
          <FilterX size={16} /> Bỏ lọc khách hàng
        </Button>
      )}
    </>
  );
}
