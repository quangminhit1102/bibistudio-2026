import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { HeroSliderBlock } from "../../src/components/hero/hero-slider-block";
import { heroDefaults, localizeHeroSlide } from "../../src/components/hero/hero-content";
import { heroHref } from "../../src/components/hero/hero-links";
import type { PublicHeroBlock, PublicHeroSlide } from "../../backend/src/homepage/contracts";

export const slide = (id = "a"): PublicHeroSlide => ({
  id,
  blockId: "home",
  title: "Tiêu đề",
  titleEn: " English title ",
  subtitle: "Phụ đề",
  subtitleEn: " ",
  description: "Mô tả",
  descriptionEn: "English description",
  primaryText: "Xem",
  primaryTextEn: " ",
  primaryUrl: "https://example.org/products",
  secondaryText: "More",
  secondaryTextEn: "Read",
  secondaryUrl: "#more",
  imageDesktop: "/a.webp",
  imageTablet: null,
  imageMobile: null,
  desktop: { url: "/" + id + ".webp", width: 1920, height: 900, mime: "image/webp" },
  tablet: null,
  mobile: null,
  alt: "Ảnh",
  altEn: " ",
  imageTitle: "Tiêu đề ảnh",
  imageTitleEn: "Title",
  trackingKey: "test",
  focalX: 25,
  focalY: 75,
  position: 0,
  active: true,
  publishAt: null,
  expireAt: null,
  revision: 1,
  archivedAt: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
});
export const block = (settings: Partial<PublicHeroBlock["settings"]> = {}): PublicHeroBlock => ({
  id: "home",
  pageKey: "/",
  blockType: "hero_slider",
  position: 0,
  enabled: true,
  settings: { ...heroDefaults, autoplay: false, ...settings },
  revision: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  slides: [slide(), slide("b")],
});
it("custom layout renders the bound title without losing the image pipeline", () => {
  expect(() =>
    render(
      <I18nextProvider i18n={i18n}>
        <HeroSliderBlock block={block({ layout: "custom" })} locale="vi" />
      </I18nextProvider>,
    ),
  ).not.toThrow();
  expect(screen.getByRole("heading", { name: "Tiêu đề" })).toBeInTheDocument();
});
const i18n = createInstance();
await i18n.init({
  lng: "en",
  keySeparator: false,
  resources: {
    en: {
      translation: {
        "hero.previous": "Previous slide",
        "hero.next": "Next slide",
        "hero.chooseSlide": "Choose slide {number}",
        "hero.pause": "Pause",
        "hero.play": "Play",
        "hero.carousel": "Hero highlights",
        "hero.slideOf": "{number} / {total}",
      },
    },
  },
  interpolation: { prefix: "{", suffix: "}", escapeValue: false },
});
let reduced = false;
beforeEach(() => {
  reduced = false;
  vi.stubGlobal("fetch", vi.fn());
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: reduced, addEventListener: () => {}, removeEventListener: () => {} })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const view = (b = block(), event?: Parameters<typeof HeroSliderBlock>[0]["onHeroEvent"]) =>
  render(
    <I18nextProvider i18n={i18n}>
      <HeroSliderBlock block={b} locale="en" onHeroEvent={event} />
    </I18nextProvider>,
  );
it("contains one shared overlay control set inside every layout's image, with no separate strip", () => {
  for (const layout of ["split", "fullwidth", "center", "showcase", "editorial"] as const) {
    const rendered = view(block({ layout }));
    const arrow = screen.getByRole("button", { name: "Previous slide" });
    expect(arrow).toHaveClass("hero-arrow");
    expect(arrow.closest("[data-hero-image]")).toContainElement(
      rendered.container.querySelector("[data-hero-controls]"),
    );
    expect(rendered.container.querySelectorAll("[data-hero-controls]")).toHaveLength(1);
    expect(rendered.container.querySelector(".flex-wrap[data-hero-controls]")).toBeNull();
    expect(screen.getByRole("button", { name: "Choose slide 1" })).toHaveClass("hero-dot");
    rendered.unmount();
  }
});
it("reserves center media and mobile copy space before web fonts load", () => {
  const rendered = view(block({ layout: "center" }));
  expect(rendered.container.querySelector('[data-hero-slot="copy"]')).toHaveClass(
    "min-h-96",
    "sm:min-h-0",
  );
  expect(rendered.container.querySelector('[data-hero-slot="media"]')).toHaveClass(
    "aspect-[32/15]",
    "min-h-72",
    "h-[clamp(18rem,45vw,42rem)]",
  );
  expect(screen.getByRole("heading", { level: 1 })).toHaveClass("min-h-[2.5em]", "sm:min-h-0");
});
it("fills the fullwidth media chain and contains responsive editorial headings", () => {
  const full = view(block({ layout: "fullwidth", effect: "parallax" }));
  expect(full.container.querySelector("picture")).toHaveStyle({ height: "100%" });
  expect(full.container.querySelector("[data-hero-effect]")).toHaveClass("h-full");
  expect(full.container.querySelector('[data-hero-slot="media"] > div')).toHaveClass("h-full");
  full.unmount();
  const editorial = view(block({ layout: "editorial" }));
  expect(screen.getByRole("heading", { level: 1 })).toHaveClass(
    "text-4xl",
    "sm:text-6xl",
    "md:text-8xl",
    "break-words",
  );
  expect(editorial.container.querySelector('[data-hero-slot="copy"]')).toHaveClass("min-w-0");
});
it("has a stable carousel name and localized live slide-group announcements without autoplay", () => {
  view(block());
  const region = screen.getByRole("region");
  expect(region).toHaveAccessibleName("Hero highlights");
  const group = screen.getByRole("group", { name: "1 / 2" });
  expect(group).toHaveAttribute("aria-roledescription", "slide");
  expect(group).toHaveAccessibleName("1 / 2");
  expect(group).toHaveAttribute("aria-live", "polite");
  fireEvent.click(screen.getByRole("button", { name: "Next slide" }));
  expect(region).toHaveAccessibleName("Hero highlights");
  expect(screen.getByRole("group", { name: "2 / 2" })).toHaveAttribute(
    "aria-roledescription",
    "slide",
  );
});
it("provides a localized explicit pause/play toggle only for multi-slide autoplay and keeps controls after copy", () => {
  vi.useFakeTimers();
  try {
    const active = view(block({ autoplay: true, delayMs: 2000 }));
    expect(screen.getByRole("region")).toHaveAttribute("aria-roledescription", "carousel");
    const pause = screen.getByRole("button", { name: "Pause" });
    expect(pause).toHaveClass("sr-only", "focus:not-sr-only", "hero-pause");
    expect(screen.getByRole("group", { name: "1 / 2" })).toHaveAttribute("aria-live", "off");
    expect(
      active.container.querySelector('[data-hero-slot="copy"]')!.compareDocumentPosition(pause) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    fireEvent.click(pause);
    expect(screen.getByRole("group", { name: "1 / 2" })).toHaveAttribute("aria-live", "polite");
    act(() => vi.advanceTimersByTime(8000));
    expect(active.container.querySelector("[data-hero-slide-id]")).toHaveAttribute(
      "data-hero-slide-id",
      "a",
    );
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    act(() => vi.advanceTimersByTime(2000));
    expect(active.container.querySelector("[data-hero-slide-id]")).toHaveAttribute(
      "data-hero-slide-id",
      "b",
    );
    active.unmount();
    const off = view(block());
    expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
    off.unmount();
    const single = block({ autoplay: true });
    single.slides = [slide()];
    view(single);
    expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});
it("does not offer pause when reduced motion prevents rotation", () => {
  reduced = true;
  view(block({ autoplay: true }));
  expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
  expect(screen.getByRole("group", { name: "1 / 2" })).toHaveAttribute("aria-live", "polite");
});
it("keeps the displayed image until the latest selection has decoded", async () => {
  const value = block();
  value.slides.push(slide("c"));
  const { container } = view(value);
  fireEvent.click(screen.getByRole("button", { name: "Next slide" }));
  expect(screen.getByRole("button", { name: "Choose slide 2" })).toHaveAttribute(
    "aria-current",
    "true",
  );
  expect(container.querySelector(".animate-out")).toBeNull();
  const pendingB = container.querySelector<HTMLImageElement>('img[src="/b.webp"]')!;
  let decoded!: () => void;
  pendingB.decode = () =>
    new Promise<void>((resolve) => {
      decoded = resolve;
    });
  fireEvent.load(pendingB);
  fireEvent.click(screen.getByRole("button", { name: "Next slide" }));
  await act(async () => decoded());
  expect(container.querySelector(".animate-out")).toBeNull();
  const pendingC = container.querySelector<HTMLImageElement>('img[src="/c.webp"]')!;
  pendingC.decode = () => Promise.resolve();
  await act(async () => fireEvent.load(pendingC));
  expect(container.querySelector(".animate-out img")).toHaveAttribute("src", "/a.webp");
  expect(container.querySelector("[data-hero-effect] img")).toBe(pendingC);
});
it("falls back after 1500ms if the incoming image never finishes", () => {
  vi.useFakeTimers();
  try {
    const { container } = view();
    fireEvent.click(screen.getByRole("button", { name: "Next slide" }));
    act(() => vi.advanceTimersByTime(1499));
    expect(container.querySelector(".animate-out")).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(container.querySelector(".animate-out img")).toHaveAttribute("src", "/a.webp");
    act(() => vi.advanceTimersByTime(350));
    expect(container.querySelector(".animate-out")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});
it("keeps the current image when a pending selection is cancelled", async () => {
  const { container } = view();
  fireEvent.click(screen.getByRole("button", { name: "Next slide" }));
  const pending = container.querySelector<HTMLImageElement>('img[src="/b.webp"]')!;
  let decoded!: () => void;
  pending.decode = () =>
    new Promise<void>((resolve) => {
      decoded = resolve;
    });
  fireEvent.load(pending);
  fireEvent.click(screen.getByRole("button", { name: "Previous slide" }));
  await act(async () => decoded());
  expect(container.querySelectorAll("img")).toHaveLength(1);
  expect(container.querySelector("img")).toHaveAttribute("src", "/a.webp");
  expect(container.querySelector(".animate-out")).toBeNull();
});
it("waits for the timeout when decoding rejects", async () => {
  vi.useFakeTimers();
  try {
    const { container } = view();
    fireEvent.click(screen.getByRole("button", { name: "Next slide" }));
    const pending = container.querySelector<HTMLImageElement>('img[src="/b.webp"]')!;
    pending.decode = () => Promise.reject(new Error("decode failed"));
    await act(async () => fireEvent.load(pending));
    expect(container.querySelector(".animate-out")).toBeNull();
    act(() => vi.advanceTimersByTime(1500));
    expect(container.querySelector(".animate-out img")).toHaveAttribute("src", "/a.webp");
  } finally {
    vi.useRealTimers();
  }
});
it.each(["desktop", "tablet", "mobile"] as const)(
  "warms only the %s candidate after load and idle, without changing LCP priority",
  (candidate) => {
    const warmed: string[] = [];
    vi.spyOn(document, "readyState", "get").mockReturnValue("loading");
    vi.stubGlobal(
      "Image",
      class {
        set src(value: string) {
          warmed.push(value);
        }
      },
    );
    const idle = vi.fn();
    vi.stubGlobal("requestIdleCallback", idle);
    vi.stubGlobal("cancelIdleCallback", vi.fn());
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches:
        query ===
        (candidate === "desktop"
          ? "(min-width: 1024px)"
          : candidate === "tablet"
            ? "(min-width: 640px)"
            : ""),
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const value = block();
    value.slides[1].tablet = { ...value.slides[1].desktop!, url: "/tablet.webp" };
    value.slides[1].mobile = { ...value.slides[1].desktop!, url: "/mobile.webp" };
    const { container } = view(value);
    expect(idle).not.toHaveBeenCalled();
    fireEvent.load(window);
    expect(warmed).toEqual([]);
    idle.mock.calls[0][0]();
    expect(warmed).toEqual([candidate === "desktop" ? "/b.webp" : `/${candidate}.webp`]);
    expect(container.querySelector("img")).toHaveAttribute("loading", "eager");
    expect(container.querySelector("img")).toHaveAttribute("fetchpriority", "high");
  },
);
it("starts a fresh outgoing animation for each ready rapid slide selection", async () => {
  const value = block();
  value.slides.push(slide("c"));
  const { container } = view(value);
  fireEvent.click(screen.getByRole("button", { name: "Next slide" }));
  await act(async () => fireEvent.load(container.querySelector('img[src="/b.webp"]')!));
  const firstOutgoing = container.querySelector(".animate-out");
  expect(firstOutgoing?.querySelector("img")).toHaveAttribute("src", "/a.webp");
  fireEvent.click(screen.getByRole("button", { name: "Next slide" }));
  await act(async () => fireEvent.load(container.querySelector('img[src="/c.webp"]')!));
  const secondOutgoing = container.querySelector(".animate-out");
  expect(secondOutgoing?.querySelector("img")).toHaveAttribute("src", "/b.webp");
  expect(secondOutgoing).not.toBe(firstOutgoing);
  expect(container.querySelector("[data-hero-effect]")).toHaveClass("duration-[350ms]");
});
it.each(["split", "fullwidth", "center", "showcase", "editorial"] as const)(
  "renders the distinct %s structure, one safe heading and only active text",
  (layout) => {
    const { container } = view(block({ layout }));
    expect(container.querySelector("[data-hero-layout]")).toHaveAttribute(
      "data-hero-layout",
      layout,
    );
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("English title");
    expect(container.querySelector('[data-hero-slot="copy"]')).toBeTruthy();
    expect(container.querySelector('[data-hero-slot="media"]')).toBeTruthy();
    expect(container.querySelector("[data-hero-layout]")).toHaveClass(
      layout === "split"
        ? "lg:grid-cols-2"
        : layout === "fullwidth"
          ? "isolate"
          : layout === "center"
            ? "flex-col"
            : layout === "showcase"
              ? "bg-muted"
              : "lg:grid-cols-12",
    );
    expect(container.querySelectorAll("img")).toHaveLength(1);
  },
);
it("localizes fields independently without mutating raw translations; VI fallback does not cover English controls", () => {
  const raw = slide(),
    localized = localizeHeroSlide(raw, "en");
  expect(localized.title).toBe("English title");
  expect(localized.subtitle).toBe("Phụ đề");
  expect(localized.languages.subtitle).toBe("vi");
  expect(raw.subtitleEn).toBe(" ");
  view();
  expect(screen.getByText("Phụ đề")).toHaveAttribute("lang", "vi");
  expect(screen.getByRole("img", { name: "Ảnh" })).toHaveAttribute("lang", "vi");
  expect(screen.getByRole("link", { name: "Xem" })).toHaveAttribute(
    "href",
    "https://example.org/products",
  );
  expect(screen.getByRole("button", { name: "Next slide" }).closest('[lang="vi"]')).toBeNull();
  expect(screen.getByText("English description").closest('[lang="vi"]')).toBeNull();
});
it("controls respect visibility and emit one impression/click hook without network side effects", () => {
  const event = vi.fn(),
    { container, rerender } = view(block(), event);
  expect(event).toHaveBeenCalledWith({
    type: "impression",
    blockId: "home",
    slideId: "a",
    trackingKey: "test",
  });
  const link = screen.getByRole("link", { name: "Xem" });
  link.addEventListener("click", (event) => event.preventDefault());
  fireEvent.click(link);
  expect(event.mock.calls.filter(([e]) => e.type === "click")).toEqual([
    [{ type: "click", blockId: "home", slideId: "a", trackingKey: "test", cta: "primary" }],
  ]);
  expect(container.querySelector('[data-hero-slide-id="a"]')).toHaveAttribute(
    "data-tracking-key",
    "test",
  );
  expect(globalThis.fetch).not.toHaveBeenCalled();
  rerender(
    <I18nextProvider i18n={i18n}>
      <HeroSliderBlock block={block({ arrows: false, dots: false })} locale="en" />
    </I18nextProvider>,
  );
  expect(screen.queryByRole("button")).toBeNull();
});
it.each(["fade", "slide", "zoom", "parallax"] as const)(
  "wires %s to bounded effect classes, with reduced-motion override",
  (effect) => {
    const { container, unmount } = view(block({ effect }));
    expect(container.querySelector("[data-hero-effect]")).toHaveAttribute(
      "data-hero-effect",
      effect,
    );
    expect(container.querySelector("[data-hero-effect]")).toHaveClass("animate-in");
    unmount();
    reduced = true;
    const next = view(block({ effect }));
    expect(next.container.querySelector("[data-hero-effect]")).toHaveAttribute(
      "data-hero-effect",
      "none",
    );
    expect(next.container.querySelector("[data-hero-effect]")).not.toHaveClass("animate-in");
  },
);
it.each(["left", "center", "right"] as const)(
  "supports horizontal %s and all vertical alignments",
  (alignH) => {
    for (const alignV of ["top", "center", "bottom"] as const) {
      const v = view(block({ alignH, alignV }));
      expect(v.container.querySelector('[data-hero-slot="copy"]')).toHaveClass(
        { left: "text-left", center: "text-center", right: "text-right" }[alignH],
        { top: "justify-start", center: "justify-center", bottom: "justify-end" }[alignV],
      );
      v.unmount();
    }
  },
);
it("ignores disabled/empty blocks and renders text as text, not HTML", () => {
  const b = block();
  b.slides[0].titleEn = "<img src=x onerror=alert(1)>";
  const v = view(b);
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
    "<img src=x onerror=alert(1)>",
  );
  expect(v.container.querySelectorAll("img")).toHaveLength(1);
  v.unmount();
  expect(view({ ...block(), slides: [] }).container).toBeEmptyDOMElement();
  expect(view({ ...block(), enabled: false }).container).toBeEmptyDOMElement();
});
it("maps internal locale URLs once, retaining query/hash and external/fragment destinations", () => {
  const config = { defaultLocale: "vi", locales: ["vi", "en"] };
  expect(heroHref("/products?q=x#y", "en", config)).toBe("/en/products?q=x#y");
  expect(heroHref("/en/products", "en", config)).toBe("/en/products");
  expect(heroHref("/en/products", "vi", config)).toBe("/products");
  expect(heroHref("#more", "en", config)).toBe("#more");
  expect(heroHref("https://example.com/a?q=x", "en", config)).toBe("https://example.com/a?q=x");
  expect(heroHref("javascript:alert(1)", "en", config)).toBe("");
  expect(heroHref("/en", "vi", config)).toBe("/");
  for (const unsafe of [
    "//evil.com",
    "https://u@h",
    "https://@h",
    "/a\\b",
    "/two words",
    "/x\u00a0y",
    "/x\u2028y",
    "/x\u200by",
  ])
    expect(heroHref(unsafe, "en", config)).toBe("");
});
