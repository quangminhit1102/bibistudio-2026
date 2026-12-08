import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { createLocaleCache } from "@/lib/i18n";
import { site } from "@/platform/site";
import { ClassicHeroContent, type ClassicHeroProps } from "@/components/hero/classic-hero";
import { heroSettingsSchema } from "@/components/hero/hero-content";
import { plainHeroTitle } from "@/components/hero/hero-title";
import { ResponsiveImage, ResponsiveImages } from "@/components/ui/responsive-image";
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
