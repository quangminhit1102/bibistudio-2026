import { expect, it } from "vitest";
import { defaultHeroDesign, heroDesignSchema } from "../../backend/src/homepage/design";
import { designCells, resolvedDesign } from "../../src/components/hero/custom/design-tokens";
it("mobile fallback merges each vertical band in list order without overlapping desktop columns", () => {
  const design = defaultHeroDesign();
  design.elements[0].place = "ml";
  design.elements[1].place = "mr";
  const cells = designCells(design, true);
  expect([...cells.keys()]).toEqual(["mc"]);
  expect(cells.get("mc")?.map((e) => e.id)).toEqual(design.elements.map((e) => e.id));
});
it("mobile overrides place, visibility, size and alignment without mutating desktop", () => {
  const design = defaultHeroDesign();
  design.elements[0].mobile = { place: "br", size: "xs", align: "right" };
  design.elements[1].mobile = { visible: false };
  const cells = designCells(design, true);
  expect(cells.get("bc")?.[0]).toMatchObject({ style: { size: "xs", align: "right" } });
  expect([...cells.values()].flat().some((e) => e.id === design.elements[1].id)).toBe(false);
  expect(design.elements[0].style.size).not.toBe("xs");
});
it("defaults and malicious CSS input share the server's strict validator", () => {
  expect(heroDesignSchema.safeParse(defaultHeroDesign()).success).toBe(true);
  expect(resolvedDesign({ color: "url(evil)" })).toEqual(defaultHeroDesign());
  for (const value of ["red", "url(evil)", "#12345", "var(--x)"])
    expect(
      heroDesignSchema.safeParse({
        ...defaultHeroDesign(),
        overlay: { color: value, opacity: 0.5 },
      }).success,
    ).toBe(false);
});
