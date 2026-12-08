import { it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act, fireEvent, cleanup } from "@testing-library/react";
import { HeroSlides } from "../../src/components/brand/hero-slides";
import type { ReactNode } from "react";
import { I18nextProvider } from "react-i18next";
import { createLocaleCache } from "@/lib/i18n";
import { site } from "@/platform/site";
const instance = await createLocaleCache().get(site.defaultLocale);
const wrapper = ({ children }: { children: ReactNode }) => (
  <I18nextProvider i18n={instance}>{children}</I18nextProvider>
);
const reduced = vi.hoisted(() => ({ value: false }));
vi.mock("../../src/components/brand/motion", () => ({
  prefersReducedMotion: () => reduced.value,
  Parallax: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
const slides = [
  { src: "/a.webp", alt: "Ảnh một" },
  { src: "/b.webp", alt: "Ảnh hai" },
  { src: "/c.webp", alt: "Ảnh ba" },
];
beforeEach(() => {
  vi.useFakeTimers();
  reduced.value = false;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
it("advances at 5500ms, keeps image and selected dot synchronized, and cleans its timer", () => {
  const view = render(<HeroSlides slides={slides} />, { wrapper });
  expect(screen.getAllByRole("button")).toHaveLength(6);
  expect(screen.getByRole("img", { name: "Ảnh một" })).toBeInTheDocument();
  act(() => vi.advanceTimersByTime(5499));
  expect(screen.getByRole("button", { name: "Ảnh 1" })).toHaveAttribute("aria-current", "true");
  act(() => vi.advanceTimersByTime(1));
  expect(screen.getByRole("img", { name: "Ảnh hai" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Ảnh 2" })).toHaveAttribute("aria-current", "true");
  fireEvent.click(screen.getByRole("button", { name: "Ảnh 3" }));
  expect(screen.getByRole("img", { name: "Ảnh ba" })).toBeInTheDocument();
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});
it("respects reduced motion while retaining manual slide selection", () => {
  reduced.value = true;
  render(<HeroSlides slides={slides} />, { wrapper });
  act(() => vi.advanceTimersByTime(11000));
  expect(screen.getByRole("img", { name: "Ảnh một" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Ảnh 3" }));
  expect(screen.getByRole("img", { name: "Ảnh ba" })).toBeInTheDocument();
  expect(vi.getTimerCount()).toBe(0);
});
it("handles arrow keys only in the dot group and wraps using the existing slide state", () => {
  const { container } = render(<HeroSlides slides={slides} arrows />, { wrapper });
  const first = screen.getByRole("button", { name: "Ảnh 1" });
  const last = screen.getByRole("button", { name: "Ảnh 3" });
  fireEvent.keyDown(container.firstChild!, { key: "ArrowLeft" });
  expect(first).toHaveAttribute("aria-current", "true");
  fireEvent.keyDown(first, { key: "ArrowLeft" });
  expect(last).toHaveAttribute("aria-current", "true");
  expect(document.activeElement).toBe(last);
  fireEvent.keyDown(first, { key: "ArrowRight" });
  expect(first).toHaveAttribute("aria-current", "true");
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: "Home" });
  expect(first).toHaveAttribute("aria-current", "true");
  fireEvent.click(screen.getByRole("button", { name: instance.t("hero.previous") }));
  expect(last).toHaveAttribute("aria-current", "true");
  fireEvent.click(screen.getByRole("button", { name: instance.t("hero.next") }));
  expect(first).toHaveAttribute("aria-current", "true");
});
it("keeps shared controls inside the image with a focus-revealed persistent pause", () => {
  const { container } = render(<HeroSlides slides={slides} arrows />, { wrapper });
  const controls = container.querySelector("[data-hero-controls]");
  expect(controls).toBeTruthy();
  const pause = screen.getByRole("button", { name: instance.t("hero.pause") });
  expect(pause).toHaveClass("hero-pause");
  fireEvent.click(pause);
  act(() => vi.advanceTimersByTime(11000));
  expect(screen.getByRole("img", { name: "Ảnh một" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: instance.t("hero.play") }));
  act(() => vi.advanceTimersByTime(5500));
  expect(screen.getByRole("img", { name: "Ảnh hai" })).toBeInTheDocument();
});
it("pauses on image hover and touch hold, then supports horizontal swipes without cancelling scroll", () => {
  const { container } = render(<HeroSlides slides={slides} />, { wrapper });
  const image = container.querySelector("[data-hero-image]")!;
  expect(image).toBeTruthy();
  fireEvent.pointerEnter(image, { pointerType: "mouse" });
  act(() => vi.advanceTimersByTime(11000));
  expect(screen.getByRole("img", { name: "Ảnh một" })).toBeInTheDocument();
  fireEvent.pointerLeave(image, { pointerType: "mouse" });
  act(() => vi.advanceTimersByTime(5500));
  expect(screen.getByRole("img", { name: "Ảnh hai" })).toBeInTheDocument();
  fireEvent.touchStart(image, { touches: [{ clientX: 180, clientY: 100 }] });
  act(() => vi.advanceTimersByTime(11000));
  expect(screen.getByRole("img", { name: "Ảnh hai" })).toBeInTheDocument();
  expect(fireEvent.touchEnd(image, { changedTouches: [{ clientX: 100, clientY: 105 }] })).toBe(
    true,
  );
  expect(screen.getByRole("img", { name: "Ảnh ba" })).toBeInTheDocument();
  fireEvent.touchStart(image, { touches: [{ clientX: 100, clientY: 100 }] });
  fireEvent.touchEnd(image, { changedTouches: [{ clientX: 180, clientY: 105 }] });
  expect(screen.getByRole("img", { name: "Ảnh hai" })).toBeInTheDocument();
  fireEvent.touchStart(image, { touches: [{ clientX: 100, clientY: 100 }] });
  expect(fireEvent.touchEnd(image, { changedTouches: [{ clientX: 110, clientY: 200 }] })).toBe(
    true,
  );
  expect(screen.getByRole("img", { name: "Ảnh hai" })).toBeInTheDocument();
  act(() => vi.advanceTimersByTime(5500));
  expect(screen.getByRole("img", { name: "Ảnh ba" })).toBeInTheDocument();
});
it("never renders controls for a single slide", () => {
  render(<HeroSlides slides={slides.slice(0, 1)} arrows dots autoplay />, { wrapper });
  expect(screen.queryByRole("button")).toBeNull();
});
it("honors arrows and dots independently and cancels holds without selecting on a tap or vertical scroll", () => {
  const view = render(<HeroSlides slides={slides} arrows={false} dots={false} />, { wrapper });
  expect(screen.getAllByRole("button")).toHaveLength(1);
  const image = view.container.querySelector("[data-hero-image]")!;
  fireEvent.touchStart(image, { touches: [{ clientX: 120, clientY: 50 }] });
  fireEvent.touchCancel(image);
  act(() => vi.advanceTimersByTime(5500));
  expect(screen.getByRole("img", { name: "Ảnh hai" })).toBeInTheDocument();
  fireEvent.touchStart(image, { touches: [{ clientX: 120, clientY: 50 }] });
  fireEvent.touchEnd(image, { changedTouches: [{ clientX: 100, clientY: 50 }] });
  expect(screen.getByRole("img", { name: "Ảnh hai" })).toBeInTheDocument();
  view.rerender(<HeroSlides slides={slides} arrows dots={false} autoplay={false} />);
  expect(screen.getAllByRole("button")).toHaveLength(2);
  view.rerender(<HeroSlides slides={slides} arrows={false} dots autoplay={false} />);
  expect(screen.getAllByRole("button")).toHaveLength(3);
});
