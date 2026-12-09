import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CustomHero } from "@/components/hero/custom/custom-hero";
import { localizeHeroSlide } from "@/components/hero/hero-content";
import { defaultHeroDesign } from "../../backend/src/homepage/design";
import { heroSlide } from "./helpers/hero-fixtures";
beforeEach(() =>
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  ),
);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function slide() {
  return localizeHeroSlide(heroSlide(), "en");
}
it("maps validated tokens only into classes and CSS custom properties and tracks existing CTA copy", () => {
  const model = slide(),
    design = defaultHeroDesign(),
    click = vi.fn();
  design.elements[1].style.uppercase = true;
  model.design = design;
  render(
    <CustomHero slide={model} media={<span data-testid="picture" />} locale="en" onClick={click} />,
  );
  const heading = screen.getByRole("heading");
  expect(heading).toHaveClass("hd-size-4xl", "hd-uppercase");
  expect(heading.style.getPropertyValue("--hd-color")).toBe("#ffffff");
  expect(heading.style.getPropertyValue("--hd-self")).toBe("flex-start");
  expect(heading.style.color).toBe("");
  expect(screen.getByTestId("picture")).toBeInTheDocument();
  screen.getAllByRole("link")[0].addEventListener("click", (event) => event.preventDefault());
  fireEvent.click(screen.getAllByRole("link")[0]);
  expect(click).toHaveBeenCalledWith("primary");
});
it("empty designs retain the picture without manufacturing text or links", () => {
  const model = slide();
  model.design = { ...defaultHeroDesign(), elements: [] };
  render(
    <CustomHero
      slide={model}
      media={<span data-testid="picture" />}
      locale="en"
      onClick={() => {}}
    />,
  );
  expect(screen.getByTestId("picture")).toBeInTheDocument();
  expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
});
it("applies the selected variant to badges as well as buttons", () => {
  const model = slide(),
    design = defaultHeroDesign();
  model.design = {
    ...design,
    elements: [
      {
        ...design.elements[0],
        id: "badge",
        type: "badge",
        text: "Nhãn",
        textEn: "Badge",
        style: { ...design.elements[0].style, variant: "outline" },
      },
    ],
  };
  render(<CustomHero slide={model} media={null} locale="en" onClick={() => {}} />);
  expect(screen.getByText("Badge")).toHaveClass("hd-badge", "hd-outline");
  expect(getComputedStyle(screen.getByText("Badge")).backgroundColor).toBe("rgba(0, 0, 0, 0)");
});
