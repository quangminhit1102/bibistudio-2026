import {
  heroDesignSchema,
  defaultHeroDesign,
  type HeroDesign,
  type DesignElement,
} from "../../../../backend/src/homepage/design";
export function resolvedDesign(value: unknown): HeroDesign {
  const parsed = heroDesignSchema.safeParse(value);
  return parsed.success ? parsed.data : defaultHeroDesign();
}
export function designCells(design: HeroDesign, mobile: boolean) {
  const cells = new Map<string, DesignElement[]>();
  for (const element of design.elements) {
    if (!(mobile ? (element.mobile?.visible ?? element.visible) : element.visible)) continue;
    const place = mobile ? `${(element.mobile?.place ?? element.place)[0]}c` : element.place;
    const placeAlign = element.mobile?.place
      ? ({ l: "left", c: "center", r: "right" } as const)[
          element.mobile.place[1] as "l" | "c" | "r"
        ]
      : element.style.align;
    const next = mobile
      ? {
          ...element,
          place,
          style: {
            ...element.style,
            size: element.mobile?.size ?? element.style.size,
            align: element.mobile?.align ?? placeAlign,
          },
        }
      : element;
    cells.set(place, [...(cells.get(place) ?? []), next as DesignElement]);
  }
  return cells;
}
