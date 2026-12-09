import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { createLocaleCache } from "@/lib/i18n";
import { site } from "@/platform/site";
import { ClassicHeroContent, type ClassicHeroProps } from "@/components/hero/classic-hero";
import { heroSettingsSchema } from "@/components/hero/hero-content";
import { plainHeroTitle } from "@/components/hero/hero-title";
import {
  ResponsiveImage,
  ResponsiveImages,
  ResponsiveImageViewportHeight,
} from "@/components/ui/responsive-image";
import { decodeResponsiveImages } from "@/lib/responsive-image-data";

const i18n = await createLocaleCache().get(site.defaultLocale);
const props: ClassicHeroProps = {
  locale: site.defaultLocale,
  title: "Little things,\n*made to touch*\nyour heart.",
  subtitle: "Eyebrow",
  description: "Fixed lead",
  primaryText: "Primary",
  primaryUrl: "/collections",
  secondaryText: "Secondary",
  secondaryUrl: "/products",
  slides: [
    { src: "/one.jpg", alt: "One" },
    { src: "/two.jpg", alt: "Two" },
  ],
};
const view = (value = props) =>
  render(
    <I18nextProvider i18n={i18n}>
      <ClassicHeroContent {...value} />
    </I18nextProvider>,
  );
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it("keeps first-slide copy fixed through legacy 5500ms rotation and formats only marked lines", () => {
  const { container } = view();
  expect(container.querySelectorAll("h1 br")).toHaveLength(2);
  expect(container.querySelector("h1 em")).toHaveTextContent("made to touch");
  expect(screen.getByRole("img", { name: "One" })).toBeInTheDocument();
  act(() => vi.advanceTimersByTime(5500));
  expect(screen.getByRole("img", { name: "Two" })).toBeInTheDocument();
  expect(screen.getByText("Fixed lead")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Primary" })).toHaveAttribute("href", "/collections");
  expect(plainHeroTitle(props.title)).toBe("Little things,\nmade to touch\nyour heart.");
});
it("reacts to reduced-motion changes without changing the legacy delay", () => {
  let notify = () => {};
  const query = {
    matches: false,
    addEventListener(_event: string, listener: () => void) {
      notify = listener;
    },
    removeEventListener() {},
  };
  vi.stubGlobal("matchMedia", () => query);
  view();
  act(() => {
    query.matches = true;
    notify();
  });
  act(() => vi.advanceTimersByTime(11000));
  expect(screen.getByRole("img", { name: "One" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: i18n.t("hero.pause") })).not.toBeInTheDocument();
  act(() => {
    query.matches = false;
    notify();
  });
  act(() => vi.advanceTimersByTime(5500));
  expect(screen.getByRole("img", { name: "Two" })).toBeInTheDocument();
});
it("obeys settings delay/autoplay/dots/arrows, handles empty input and treats copy as text", () => {
  const { unmount } = view({
    ...props,
    title: "<img onerror=alert(1)>",
    settings: heroSettingsSchema.parse({
      layout: "classic",
      delayMs: 2000,
      dots: false,
      arrows: true,
    }),
  });
  expect(screen.getByRole("heading")).toHaveTextContent("<img onerror=alert(1)>");
  expect(screen.getAllByRole("button")).toHaveLength(3);
  expect(screen.getAllByRole("button")[0].parentElement).toHaveClass("hero-controls");
  expect(screen.getAllByRole("button")[0].closest("[data-hero-image]")).toBeTruthy();
  act(() => vi.advanceTimersByTime(2000));
  expect(screen.getByRole("img", { name: "Two" })).toBeInTheDocument();
  fireEvent.click(screen.getAllByRole("button")[0]);
  expect(screen.getByRole("img", { name: "One" })).toBeInTheDocument();
  unmount();
  const stopped = view({
    ...props,
    settings: heroSettingsSchema.parse({
      layout: "classic",
      autoplay: false,
      dots: false,
      arrows: false,
    }),
  });
  act(() => vi.advanceTimersByTime(20000));
  expect(screen.getByRole("img", { name: "One" })).toBeInTheDocument();
  stopped.unmount();
  expect(view({ ...props, slides: [] }).container).toBeEmptyDOMElement();
  expect(heroSettingsSchema.parse({ layout: "classic" }).delayMs).toBe(5500);
  expect(heroSettingsSchema.parse({ layout: "split" }).delayMs).toBe(5000);
});
it("keeps the default Classic markup, 1800ms crossfade and legacy parallax", () => {
  const { container } = view();
  expect(screen.getByRole("heading").parentElement).toHaveAttribute(
    "class",
    "flex flex-col justify-center px-5 py-14 sm:px-6 sm:py-16 lg:px-12",
  );
  expect(container.querySelectorAll("[data-hero-image] img")).toHaveLength(2);
  expect(screen.getByRole("img", { name: "One" })).toHaveClass("duration-[1800ms]");
  expect(container.querySelector(".animate-unveil")).toBeInTheDocument();
  expect(container.querySelector("[data-hero-effect]")).toBeNull();
});
it.each(["left", "center", "right"] as const)("aligns Classic copy horizontally: %s", (alignH) => {
  view({ ...props, settings: heroSettingsSchema.parse({ layout: "classic", alignH }) });
  const copy = screen.getByRole("heading").parentElement;
  if (alignH === "left") expect(copy).toHaveClass("justify-center");
  else
    expect(copy).toHaveClass(`text-${alignH}`, alignH === "center" ? "items-center" : "items-end");
});
it("bounds nondefault Classic copy independently of an auto-sized preview viewport", () => {
  view({
    ...props,
    settings: heroSettingsSchema.parse({ layout: "classic", alignH: "right", alignV: "bottom" }),
  });
  const copy = screen.getByRole("heading").parentElement;
  expect(copy).toHaveClass("min-h-[48rem]", "lg:min-h-0");
  expect(copy?.className).not.toMatch(/(?:svh|dvh|vh)/);
});
it.each(["top", "center", "bottom"] as const)("aligns Classic copy vertically: %s", (alignV) => {
  view({ ...props, settings: heroSettingsSchema.parse({ layout: "classic", alignV }) });
  expect(screen.getByRole("heading").parentElement).toHaveClass(
    { top: "justify-start", center: "justify-center", bottom: "justify-end" }[alignV],
  );
});
it.each(["slide", "zoom", "parallax"] as const)(
  "uses shared readiness and 350ms %s transitions",
  (effect) => {
    const { container } = view({
      ...props,
      settings: heroSettingsSchema.parse({ layout: "classic", effect, autoplay: false }),
    });
    const before = container.querySelector("[data-hero-effect] img");
    expect(container.querySelector("[data-hero-effect]")).toHaveAttribute(
      "data-hero-effect",
      effect,
    );
    expect(container.querySelector("[data-hero-effect]")).toHaveClass("duration-[350ms]");
    fireEvent.click(container.querySelector(".hero-next")!);
    expect(container.querySelectorAll(".hero-dot")[1]).toHaveAttribute("aria-current", "true");
    expect(container.querySelector("[data-hero-effect] img")).toBe(before);
    const pending = container.querySelector(".opacity-0 img")!;
    expect(pending).toHaveAttribute("loading", "eager");
    fireEvent.load(pending);
    expect(container.querySelector("[data-hero-effect] img")).toBe(pending);
    expect(screen.getByText("Fixed lead")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(350));
    expect(container.querySelectorAll("[data-hero-image] img")).toHaveLength(1);
  },
);
it("keeps the last Classic selection and falls back after a failed image", () => {
  const { container } = view({
    ...props,
    settings: heroSettingsSchema.parse({ layout: "classic", effect: "slide", autoplay: false }),
  });
  const first = container.querySelector("[data-hero-effect] img");
  fireEvent.click(container.querySelector(".hero-next")!);
  const cancelled = container.querySelector(".opacity-0 img")!;
  fireEvent.click(container.querySelector(".hero-previous")!);
  fireEvent.load(cancelled);
  expect(container.querySelector("[data-hero-effect] img")).toBe(first);
  fireEvent.click(container.querySelector(".hero-next")!);
  fireEvent.error(container.querySelector(".opacity-0 img")!);
  act(() => vi.advanceTimersByTime(1499));
  expect(container.querySelector("[data-hero-effect] img")).toBe(first);
  act(() => vi.advanceTimersByTime(1));
  expect(container.querySelector("[data-hero-effect] img")).toHaveAttribute("alt", "Two");
});
it("handles an empty Classic effect slider and reduced motion", () => {
  const settings = heroSettingsSchema.parse({ layout: "classic", effect: "zoom" });
  const empty = view({ ...props, settings, slides: [] });
  expect(empty.container).toBeEmptyDOMElement();
  empty.unmount();
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  const { container } = view({ ...props, settings });
  expect(container.querySelector("[data-hero-effect]")).toHaveAttribute("data-hero-effect", "none");
  act(() => vi.advanceTimersByTime(20000));
  expect(screen.getByRole("img", { name: "One" })).toBeInTheDocument();
  expect(container.querySelector(".hero-pause")).toBeNull();
});
it("maps public aliases to the original image and emits AVIF/WebP art-direction variants", () => {
  const manifest = decodeResponsiveImages(
    {
      "site/desk.jpg": { w: 1920, h: 1152, a: ["avif"], v: ["webp"] },
      "public/mobile.jpg": { w: 480, h: 600, a: ["mobile-a"], v: ["mobile-w"] },
    },
    [480],
    "/",
    { "site/desk.jpg": "/assets/desk-hash.jpg" },
    { "/share-home.jpg": "site/desk.jpg" },
  );
  const { container } = render(
    <ResponsiveImages.Provider value={manifest}>
      <ResponsiveImage
        src="/share-home.jpg"
        alt="Desk"
        sizes="100vw"
        artDirection={{
          mobile: { url: "/mobile.jpg", width: 480, height: 600, mime: "image/jpeg" },
        }}
      />
    </ResponsiveImages.Provider>,
  );
  expect(screen.getByRole("img")).toHaveAttribute("src", "/assets/desk-hash.jpg");
  expect(container.querySelector('source[type="image/avif"][media]')).toHaveAttribute(
    "srcset",
    "/assets/responsive/mobile-a.avif 480w",
  );
  expect(container.querySelector('source[type="image/webp"]:not([media])')).toHaveAttribute(
    "srcset",
    "/assets/responsive/webp.webp 480w",
  );
});
it("unmapped public references safely retain the original source", () => {
  render(<ResponsiveImage src="/unknown.jpg" alt="Unknown" sizes="100vw" />);
  expect(screen.getByRole("img")).toHaveAttribute("src", "/unknown.jpg");
});
it("keeps preview image candidates independent of the auto-height iframe viewport", () => {
  const manifest = decodeResponsiveImages(
    {
      "public/desktop.jpg": { w: 1920, h: 1152, a: ["desktop"], v: ["desktop"] },
      "public/mobile.jpg": { w: 480, h: 600, a: ["mobile"], v: ["mobile"] },
    },
    [480],
    "/",
  );
  const view = (height?: number) => (
    <ResponsiveImageViewportHeight.Provider value={height}>
      <ResponsiveImages.Provider value={manifest}>
        <ResponsiveImage
          src="/desktop.jpg"
          alt="Preview"
          sizes="max(112vw, 100svh)"
          artDirection={{
            mobile: { url: "/mobile.jpg", width: 480, height: 600, mime: "image/jpeg" },
          }}
        />
      </ResponsiveImages.Provider>
    </ResponsiveImageViewportHeight.Provider>
  );
  const { container, rerender } = render(view(480));
  const sources = () =>
    [...container.querySelectorAll("source[sizes]")].map((s) => s.getAttribute("sizes"));
  expect(sources()).toEqual(Array(4).fill("max(112vw, 480px)"));
  vi.stubGlobal("innerHeight", 1404);
  rerender(view(480));
  expect(sources()).toEqual(Array(4).fill("max(112vw, 480px)"));
  rerender(view());
  expect(sources()).toEqual(Array(4).fill("max(112vw, 100svh)"));
});
it("uses desktop rather than tablet on phones when no mobile image is supplied", () => {
  const { container } = render(
    <ResponsiveImage
      src="/desktop.jpg"
      alt="Desktop"
      sizes="100vw"
      artDirection={{
        tablet: { url: "/tablet.jpg", width: 768, height: 900, mime: "image/jpeg" },
      }}
    />,
  );
  expect(container.querySelector('source[media="(max-width: 639px)"]')).toBeNull();
  expect(container.querySelector("source")).toHaveAttribute(
    "media",
    "(min-width: 640px) and (max-width: 1023px)",
  );
  expect(screen.getByRole("img")).toHaveAttribute("src", "/desktop.jpg");
});
it("pauses independently for hover and focus-within, resuming only when both clear", () => {
  const { container } = view();
  const carousel = container.querySelector(".min-h-\\[50vh\\]")!;
  const dot = screen.getAllByRole("button")[0];
  fireEvent.pointerEnter(carousel);
  act(() => vi.advanceTimersByTime(11000));
  expect(screen.getByRole("img", { name: "One" })).toBeInTheDocument();
  fireEvent.focus(dot);
  fireEvent.pointerLeave(carousel);
  act(() => vi.advanceTimersByTime(5500));
  expect(screen.getByRole("img", { name: "One" })).toBeInTheDocument();
  fireEvent.blur(dot, { relatedTarget: screen.getByRole("link", { name: "Primary" }) });
  fireEvent.focus(screen.getByRole("link", { name: "Primary" }));
  act(() => vi.advanceTimersByTime(5500));
  expect(screen.getByRole("img", { name: "One" })).toBeInTheDocument();
  fireEvent.blur(screen.getByRole("link", { name: "Primary" }), { relatedTarget: document.body });
  act(() => vi.advanceTimersByTime(5500));
  expect(screen.getByRole("img", { name: "Two" })).toBeInTheDocument();
});
it("offers a keyboard-revealed pause/play control even without dots or arrows", () => {
  view({
    ...props,
    settings: heroSettingsSchema.parse({ layout: "classic", dots: false, arrows: false }),
  });
  const pause = screen.getByRole("button", { name: i18n.t("hero.pause") });
  expect(pause).toHaveClass("sr-only", "focus:not-sr-only");
  fireEvent.click(pause);
  act(() => vi.advanceTimersByTime(5500));
  expect(screen.getByRole("img", { name: "One" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: i18n.t("hero.play") }));
  act(() => vi.advanceTimersByTime(5500));
  expect(screen.getByRole("img", { name: "Two" })).toBeInTheDocument();
});
