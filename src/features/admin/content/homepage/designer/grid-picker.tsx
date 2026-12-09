import { designPlaces, type DesignElement } from "../../../../../../backend/src/homepage/design";
import { Button } from "../../../shared/ui/primitives";
export function GridPicker({
  value,
  onChange,
}: {
  value: DesignElement["place"];
  onChange: (place: DesignElement["place"]) => void;
}) {
  return (
    <fieldset>
      <legend>Vị trí nội dung</legend>
      <div className="a-design-grid-picker">
        {designPlaces.map((place, index) => (
          <Button
            key={place}
            aria-label={`Vị trí ${place}`}
            aria-pressed={place === value}
            variant={place === value ? "primary" : "secondary"}
            onClick={() => onChange(place)}
          >
            {
              [
                "Trên trái",
                "Trên giữa",
                "Trên phải",
                "Giữa trái",
                "Chính giữa",
                "Giữa phải",
                "Dưới trái",
                "Dưới giữa",
                "Dưới phải",
              ][index]
            }
          </Button>
        ))}
      </div>
    </fieldset>
  );
}
