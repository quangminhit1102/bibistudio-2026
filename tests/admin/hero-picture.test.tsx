import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { HeroPicture } from "../../src/components/hero/hero-picture";
import { useHeroSlider } from "../../src/components/hero/use-hero-slider";
import type { HeroSlideView } from "../../src/components/hero/types";
const image = (url: string, width = 1920, height = 900) => ({
  url,
  width,
  height,
  mime: "image/webp",
});
const slide = (id = "a"): HeroSlideView => ({
  id,
  title: "Title",
  subtitle: "",
  description: "",
  primaryText: "",
  primaryUrl: "",
  secondaryText: "",
  secondaryUrl: "",
  alt: "Cover " + id,
  imageTitle: "Image title",
  trackingKey: null,
  desktop: image("/" + id + "-desktop.webp"),
  tablet: image("/" + id + "-tablet.webp", 1024, 768),
  mobile: image("/" + id + "-mobile.webp", 640, 900),
  focalX: 0,
  focalY: 100,
});
it("fills overlay layouts, puts fallback language on the image, and never labels decorative errors with the heading", () => {
  const { container } = render(
      <HeroPicture slide={{ ...slide(), alt: "" }} first fill altLang="vi" />,
    ),
    img = container.querySelector("img")!;
  expect(container.querySelector("picture")).toHaveStyle({ height: "100%" });
  expect(img).toHaveAttribute("lang", "vi");
  fireEvent.error(img);
  fireEvent.error(container.querySelector("img")!);
  const placeholder = container.querySelector("[data-hero-image-unavailable]")!;
  expect(placeholder).toHaveAttribute("aria-hidden", "true");
  expect(placeholder).not.toHaveAttribute("role");
  expect(placeholder).not.toHaveAttribute("aria-label");
});
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it("art-directs at 1024/640 with explicit dimensions, cover/focal position and first-image priority", () => {
  const { container } = render(<HeroPicture slide={slide()} first />),
    sources = container.querySelectorAll("source"),
    img = container.querySelector("img")!;
  expect(
    [...sources].map((s) => [s.media, s.srcset, s.getAttribute("width"), s.getAttribute("height")]),
  ).toEqual([
    ["(min-width: 1024px)", "/a-desktop.webp", "1920", "900"],
    ["(min-width: 640px)", "/a-tablet.webp", "1024", "768"],
  ]);
  expect(img).toHaveAttribute("src", "/a-mobile.webp");
  expect(img).toHaveAttribute("width", "640");
  expect(img).toHaveAttribute("height", "900");
  expect(img).toHaveAttribute("loading", "eager");
  expect(img).toHaveAttribute("fetchpriority", "high");
  expect(img).toHaveAttribute("alt", "Cover a");
  expect(img).toHaveAttribute("title", "Image title");
  expect(img).toHaveStyle({ objectFit: "cover", objectPosition: "0% 100%" });
  expect(container.querySelector("picture")).toHaveStyle({ aspectRatio: "32 / 15" });
});
it("falls back to desktop for each absent smaller image, remains lazy and reserves the same frame across image ratios", () => {
  const a = slide(),
    { container, rerender } = render(
      <HeroPicture slide={{ ...a, tablet: null, mobile: null }} first={false} />,
    );
  expect(container.querySelectorAll("source")[1]).toHaveAttribute("srcset", "/a-desktop.webp");
  expect(container.querySelector("img")).toHaveAttribute("src", "/a-desktop.webp");
  expect(container.querySelector("img")).toHaveAttribute("loading", "lazy");
  expect(container.querySelector("img")).toHaveAttribute("fetchpriority", "auto");
  const frame = container.querySelector("picture")!.getAttribute("style");
  rerender(
    <HeroPicture
      slide={{ ...slide("b"), desktop: image("/other.webp", 100, 200) }}
      first={false}
    />,
  );
  expect(container.querySelector("picture")!.getAttribute("style")).toBe(frame);
});
it("clamps focal coordinates and safely falls back on failed art direction before a non-crashing placeholder", () => {
  const { container, rerender } = render(
    <HeroPicture slide={{ ...slide(), focalX: -4, focalY: 180 }} first />,
  );
  expect(container.querySelector("img")).toHaveStyle({ objectPosition: "0% 100%" });
  const frame = container.firstElementChild!.getAttribute("style");
  fireEvent.error(container.querySelector("img")!);
  expect(container.querySelectorAll("source")).toHaveLength(0);
  expect(container.querySelector("img")).toHaveAttribute("src", "/a-desktop.webp");
  fireEvent.error(container.querySelector("img")!);
  expect(container.querySelector("img")).toBeNull();
  expect(container.querySelector("picture")).toBeNull();
  expect(container.firstElementChild!.getAttribute("style")).toBe(frame);
  expect(screen.getByRole("img", { name: "Cover a" })).toHaveAttribute(
    "data-hero-image-unavailable",
    "true",
  );
  rerender(<HeroPicture slide={slide("b")} first={false} />);
  expect(container.querySelector("img")).toHaveAttribute("src", "/b-mobile.webp");
});
function Slider() {
  const slides = ["a", "b", "c", "d"].map(slide),
    engine = useHeroSlider({
      slideIds: slides.map((s) => s.id),
      settings: {
        layout: "split",
        arrows: true,
        dots: true,
        autoplay: false,
        delayMs: 5000,
        effect: "fade",
        alignH: "left",
        alignV: "center",
      },
    });
  return (
    <section {...engine.stageProps}>
      {[engine.outgoingId, slides[engine.index]?.id].filter(Boolean).map((id) => (
        <HeroPicture key={id} slide={slides.find((s) => s.id === id)!} first={id === "a"} />
      ))}
      <button onClick={engine.next}>next</button>
    </section>
  );
}
it("mounts only active and a previously visited outgoing picture, never an unvisited URL, and keeps controls after image failure", () => {
  const { container } = render(<Slider />);
  expect(container.querySelectorAll("img")).toHaveLength(1);
  expect(container.innerHTML).not.toContain("/b-");
  expect(container.innerHTML).not.toContain("/c-");
  fireEvent.click(screen.getByText("next"));
  expect(container.querySelectorAll("img")).toHaveLength(2);
  expect(container.innerHTML).not.toContain("/c-");
  expect(container.querySelector('img[alt="Cover b"]')).toHaveAttribute("loading", "lazy");
  fireEvent.click(screen.getByText("next"));
  expect(container.querySelectorAll("img")).toHaveLength(2);
  expect(container.innerHTML).not.toContain("/a-");
  expect(container.innerHTML).not.toContain("/d-");
  act(() => vi.advanceTimersByTime(350));
  expect(container.querySelectorAll("img")).toHaveLength(1);
  fireEvent.error(container.querySelector("img")!);
  fireEvent.error(container.querySelector("img")!);
  expect(screen.getByText("next")).toBeEnabled();
  fireEvent.click(screen.getByText("next"));
  expect(screen.getByAltText("Cover d")).toBeInTheDocument();
});
