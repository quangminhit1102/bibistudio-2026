import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useHeroSlider } from "../../src/components/hero/use-hero-slider";
import type { HeroSettings } from "../../src/components/hero/types";

const defaults: HeroSettings = {
  layout: "split",
  arrows: true,
  dots: true,
  autoplay: true,
  delayMs: 5000,
  effect: "fade",
  alignH: "left",
  alignV: "center",
};
let reduced = false;
const listeners = new Set<() => void>();
beforeEach(() => {
  vi.useFakeTimers();
  reduced = false;
  listeners.clear();
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: reduced,
      addEventListener: (_name: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_name: string, fn: () => void) => listeners.delete(fn),
    })),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const tick = (ms: number) => act(() => vi.advanceTimersByTime(ms));
function View({
  ids = ["a", "b", "c"],
  settings = {},
  onImpression,
}: {
  ids?: string[];
  settings?: Partial<HeroSettings>;
  onImpression?: (id: string) => void;
}) {
  const engine = useHeroSlider({
    slideIds: ids,
    settings: { ...defaults, ...settings },
    onImpression,
  });
  return (
    <section data-testid="stage" {...engine.stageProps}>
      <div data-testid="image" {...engine.imageProps} />
      <output data-testid="index">{engine.index}</output>
      <span data-testid="paused">{String(engine.paused)}</span>
      <span data-testid="motion">{String(engine.motion)}</span>
      <span data-testid="outgoing">{engine.outgoingId ?? ""}</span>
      <button onClick={engine.previous}>previous</button>
      <button onClick={engine.next}>next</button>
      {ids.map((id, i) => (
        <button key={id} onClick={() => engine.activate(i)}>
          dot {i}
        </button>
      ))}
      <input aria-label="edit" />
    </section>
  );
}
const index = () => screen.getByTestId("index");
it("emits once per activation under the application StrictMode wrapper", () => {
  const onImpression = vi.fn();
  render(
    <StrictMode>
      <View onImpression={onImpression} />
    </StrictMode>,
  );
  expect(onImpression.mock.calls.map(([id]) => id)).toEqual(["a"]);
  fireEvent.click(screen.getByText("next"));
  expect(onImpression.mock.calls.map(([id]) => id)).toEqual(["a", "b"]);
  fireEvent.click(screen.getByText("previous"));
  expect(onImpression.mock.calls.map(([id]) => id)).toEqual(["a", "b", "a"]);
});
it.each([2000, 5000, 15000])(
  "uses the configured %i ms interval and supports arrows and dots without stage-wide keys",
  (delayMs) => {
    render(<View settings={{ delayMs }} />);
    tick(delayMs - 1);
    expect(index()).toHaveTextContent("0");
    tick(1);
    expect(index()).toHaveTextContent("1");
    fireEvent.click(screen.getByText("dot 2"));
    expect(index()).toHaveTextContent("2");
    fireEvent.keyDown(screen.getByTestId("stage"), { key: "ArrowRight" });
    expect(index()).toHaveTextContent("2");
    fireEvent.keyDown(screen.getByTestId("stage"), { key: "ArrowLeft" });
    expect(index()).toHaveTextContent("2");
    fireEvent.click(screen.getByText("previous"));
    expect(index()).toHaveTextContent("1");
    fireEvent.click(screen.getByText("next"));
    expect(index()).toHaveTextContent("2");
    fireEvent.keyDown(screen.getByLabelText("edit"), { key: "ArrowRight" });
    expect(index()).toHaveTextContent("2");
  },
);
it("pauses while any hover/focus reason remains and restarts a full interval only after exit", () => {
  render(<View />);
  const stage = screen.getByTestId("stage"),
    next = screen.getByText("next"),
    previous = screen.getByText("previous");
  tick(2000);
  fireEvent.pointerEnter(screen.getByTestId("image"));
  tick(8000);
  expect(index()).toHaveTextContent("0");
  fireEvent.focus(next);
  fireEvent.pointerLeave(screen.getByTestId("image"));
  tick(8000);
  expect(index()).toHaveTextContent("0");
  fireEvent.blur(next, { relatedTarget: previous });
  fireEvent.focus(previous, { relatedTarget: next });
  tick(8000);
  expect(screen.getByTestId("paused")).toHaveTextContent("true");
  expect(index()).toHaveTextContent("0");
  fireEvent.blur(previous, { relatedTarget: null });
  tick(4999);
  expect(index()).toHaveTextContent("0");
  tick(1);
  expect(index()).toHaveTextContent("1");
});
it("does not pause over copy, pauses on touch hold, ignores short/vertical/control gestures and releases cancelled holds", () => {
  render(<View />);
  const image = screen.getByTestId("image");
  fireEvent.pointerEnter(screen.getByTestId("stage"));
  tick(5000);
  expect(index()).toHaveTextContent("1");
  fireEvent.touchStart(image, { touches: [{ clientX: 150, clientY: 80 }] });
  tick(10000);
  expect(index()).toHaveTextContent("1");
  expect(fireEvent.touchEnd(image, { changedTouches: [{ clientX: 100, clientY: 85 }] })).toBe(true);
  expect(index()).toHaveTextContent("2");
  fireEvent.touchStart(image, { touches: [{ clientX: 100, clientY: 80 }] });
  fireEvent.touchEnd(image, { changedTouches: [{ clientX: 150, clientY: 85 }] });
  expect(index()).toHaveTextContent("1");
  fireEvent.touchStart(image, { touches: [{ clientX: 100, clientY: 80 }] });
  fireEvent.touchEnd(image, { changedTouches: [{ clientX: 120, clientY: 180 }] });
  expect(index()).toHaveTextContent("1");
  fireEvent.touchStart(image, { touches: [{ clientX: 100, clientY: 80 }] });
  fireEvent.touchCancel(image);
  tick(5000);
  expect(index()).toHaveTextContent("2");
});
it.each([{ ids: [] }, { ids: ["a"] }])(
  "does not autoplay or invent an impression for scope %j",
  ({ ids }) => {
    const onImpression = vi.fn();
    render(<View ids={ids} onImpression={onImpression} />);
    expect(vi.getTimerCount()).toBe(0);
    tick(50000);
    fireEvent.click(screen.getByText("next"));
    fireEvent.click(screen.getByText("previous"));
    expect(index()).toHaveTextContent("0");
    expect(onImpression).toHaveBeenCalledTimes(ids.length);
  },
);
it("subscribes to the existing reduced-motion preference, disables motion/autoplay and cleans up", () => {
  reduced = true;
  const view = render(<View />);
  expect(screen.getByTestId("motion")).toHaveTextContent("false");
  expect(screen.getByTestId("stage")).toHaveAttribute("data-hero-motion", "none");
  expect(vi.getTimerCount()).toBe(0);
  act(() => {
    reduced = false;
    listeners.forEach((fn) => fn());
  });
  expect(screen.getByTestId("motion")).toHaveTextContent("true");
  tick(5000);
  expect(index()).toHaveTextContent("1");
  expect(screen.getByTestId("outgoing")).toHaveTextContent("a");
  act(() => {
    reduced = true;
    listeners.forEach((fn) => fn());
  });
  expect(screen.getByTestId("outgoing")).toBeEmptyDOMElement();
  expect(vi.getTimerCount()).toBe(0);
  view.unmount();
  expect(listeners.size).toBe(0);
});
it("preserves the active ID across reorders, selects a valid successor on removal and reports only activation impressions", () => {
  const onImpression = vi.fn(),
    view = render(<View onImpression={onImpression} />);
  fireEvent.click(screen.getByText("dot 1"));
  view.rerender(<View ids={["c", "b", "a"]} onImpression={onImpression} />);
  expect(index()).toHaveTextContent("1");
  expect(onImpression.mock.calls.map(([id]) => id)).toEqual(["a", "b"]);
  view.rerender(<View ids={["c", "a"]} onImpression={onImpression} />);
  expect(index()).toHaveTextContent("1");
  expect(onImpression).toHaveBeenLastCalledWith("a");
  view.rerender(<View ids={[]} onImpression={onImpression} />);
  expect(index()).toHaveTextContent("0");
  expect(vi.getTimerCount()).toBe(0);
  view.rerender(<View ids={["new"]} onImpression={onImpression} />);
  expect(onImpression).toHaveBeenLastCalledWith("new");
});
it("cleans up replaced intervals and retains only the latest visited outgoing ID for 350 ms", () => {
  const view = render(<View />);
  tick(1000);
  view.rerender(<View settings={{ delayMs: 2000 }} />);
  tick(1999);
  expect(index()).toHaveTextContent("0");
  tick(1);
  expect(index()).toHaveTextContent("1");
  fireEvent.click(screen.getByText("next"));
  expect(screen.getByTestId("outgoing")).toHaveTextContent("b");
  tick(349);
  expect(screen.getByTestId("outgoing")).toHaveTextContent("b");
  tick(1);
  expect(screen.getByTestId("outgoing")).toBeEmptyDOMElement();
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("retains focus on the stage without scrolling and remains paused when navigation removes the focused CTA", () => {
  function WithCta() {
    const engine = useHeroSlider({ slideIds: ["a", "b"], settings: defaults });
    return (
      <section {...engine.stageProps}>
        <output>{engine.index}</output>
        <span data-testid="paused">{String(engine.paused)}</span>
        {engine.index === 0 && <a href="#cta">CTA</a>}
        <button onClick={engine.next}>next</button>
      </section>
    );
  }
  render(<WithCta />);
  const cta = screen.getByRole("link");
  act(() => cta.focus());
  expect(document.activeElement).toBe(cta);
  expect(screen.getByTestId("paused")).toHaveTextContent("true");
  const stage = cta.closest("section")!,
    focus = vi.spyOn(stage, "focus");
  fireEvent.click(screen.getByRole("button", { name: "next" }));
  expect(screen.getByRole("status")).toHaveTextContent("1");
  expect(document.activeElement).toBe(stage);
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  expect(screen.getByTestId("paused")).toHaveTextContent("true");
  tick(5000);
  expect(screen.getByRole("status")).toHaveTextContent("1");
  act(() => stage.blur());
  tick(5000);
  expect(screen.getByRole("status")).toHaveTextContent("0");
  focus.mockRestore();
});
it("retains stage focus when refresh removes a CTA without changing the slide ID, but never steals outside focus", () => {
  function WithCta({ show = true }: { show?: boolean }) {
    const engine = useHeroSlider({ slideIds: ["a", "b"], settings: defaults });
    return (
      <>
        <section {...engine.stageProps}>
          <output>{engine.index}</output>
          <span data-testid="paused">{String(engine.paused)}</span>
          {show && <a href="#cta">CTA</a>}
        </section>
        <button>Outside</button>
      </>
    );
  }
  const view = render(<WithCta />),
    cta = screen.getByRole("link"),
    stage = cta.closest("section")!;
  act(() => cta.focus());
  view.rerender(<WithCta show={false} />);
  expect(document.activeElement).toBe(stage);
  expect(screen.getByTestId("paused")).toHaveTextContent("true");
  tick(5000);
  expect(screen.getByRole("status")).toHaveTextContent("0");
  const outside = screen.getByText("Outside");
  act(() => outside.focus());
  view.rerender(<WithCta show={false} />);
  expect(document.activeElement).toBe(outside);
  expect(screen.getByTestId("paused")).toHaveTextContent("false");
  tick(5000);
  expect(screen.getByRole("status")).toHaveTextContent("1");
});
