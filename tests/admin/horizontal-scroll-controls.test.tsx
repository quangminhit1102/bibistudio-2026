import { useRef } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HorizontalScrollControls } from "@/components/ui/horizontal-scroll-controls";

vi.mock("@/lib/use-site-translation", () => ({ useSiteTranslation: () => (key: string) => key }));

let width = 800;
let total = 2600;
let reduced = false;
let resize: () => void;
const scrollBy = vi.fn(function (this: HTMLElement, options: ScrollToOptions) {
  this.scrollLeft = Math.max(0, Math.min(total - width, this.scrollLeft + (options.left ?? 0)));
  this.dispatchEvent(new Event("scroll"));
});
const originalScrollBy = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollBy");

function Row({ empty = false }: { empty?: boolean }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  return (
    <>
      <HorizontalScrollControls scrollRef={scrollRef} scrollId="photos" />
      <div ref={scrollRef} id="photos" data-testid="track">
        {!empty && <a href="/products/sample">Sample photo</a>}
      </div>
    </>
  );
}

beforeEach(() => {
  width = 800;
  total = 2600;
  reduced = false;
  scrollBy.mockClear();
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => width);
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(() => total);
  Object.defineProperty(HTMLElement.prototype, "scrollBy", { configurable: true, value: scrollBy });
  vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (originalScrollBy) Object.defineProperty(HTMLElement.prototype, "scrollBy", originalScrollBy);
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollBy");
});

it("scrolls one view per click and updates both end controls after native scrolling", () => {
  render(<Row />);
  const previous = screen.getByRole("button", { name: "gallery.previousImage" });
  const next = screen.getByRole("button", { name: "gallery.nextImage" });
  const track = screen.getByTestId("track");
  expect(previous).toBeDisabled();
  expect(next).toBeEnabled();
  expect(next).toHaveAttribute("aria-controls", track.id);
  fireEvent.click(next);
  expect(track.scrollLeft).toBe(800);
  expect(previous).toBeEnabled();
  fireEvent.click(next);
  expect(track.scrollLeft).toBe(1600);
  fireEvent.click(next);
  expect(track.scrollLeft).toBe(1800);
  expect(next).toBeDisabled();
  fireEvent.click(previous);
  expect(track.scrollLeft).toBe(1000);
  act(() => {
    track.scrollLeft = 0;
    track.dispatchEvent(new Event("scroll"));
  });
  expect(previous).toBeDisabled();
  expect(next).toBeEnabled();
});

it("uses instant reduced-motion scrolling and reads preference changes at click time", () => {
  reduced = true;
  render(<Row />);
  fireEvent.click(screen.getByRole("button", { name: "gallery.nextImage" }));
  expect(scrollBy).toHaveBeenLastCalledWith({ left: 800, behavior: "instant" });
  reduced = false;
  fireEvent.click(screen.getByRole("button", { name: "gallery.previousImage" }));
  expect(scrollBy).toHaveBeenLastCalledWith({ left: -800, behavior: "smooth" });
});

it("rechecks the ends on resize and when cards are added or removed", async () => {
  const view = render(<Row />);
  const next = screen.getByRole("button", { name: "gallery.nextImage" });
  total = width;
  act(() => resize());
  expect(next).toBeDisabled();
  expect(screen.getByRole("button", { name: "gallery.previousImage" })).toBeDisabled();
  view.rerender(<Row empty />);
  await act(async () => {});
  expect(next).toBeDisabled();
  total = 3000;
  view.rerender(<Row />);
  await act(async () => {});
  expect(next).toBeEnabled();
});

it("handles an empty row and falls back to window resize without ResizeObserver", () => {
  vi.stubGlobal("ResizeObserver", undefined);
  total = width;
  render(<Row empty />);
  expect(screen.getByRole("button", { name: "gallery.previousImage" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "gallery.nextImage" })).toBeDisabled();
  total = 2000;
  fireEvent(window, new Event("resize"));
  expect(screen.getByRole("button", { name: "gallery.nextImage" })).toBeEnabled();
});
