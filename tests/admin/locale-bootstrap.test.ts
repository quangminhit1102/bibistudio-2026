import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  finish: (_value: boolean) => {},
  called: vi.fn(),
  mount: vi.fn(() => ({ render: vi.fn() })),
}));
vi.mock("react-dom/client", () => ({ default: { createRoot: state.mount } }));
vi.mock("@/lib/first-visit-locale", () => ({
  prepareLocaleVisit: () => {
    state.called();
    return new Promise<boolean>((resolve) => {
      state.finish = resolve;
    });
  },
}));

beforeEach(() => {
  vi.resetModules();
  state.mount.mockClear();
  state.called.mockClear();
  document.body.innerHTML = '<div id="root"></div>';
});
it.each([true, false])(
  "waits for the decision before any React mount; redirected=%s",
  async (redirected) => {
    await import("@/main");
    await vi.waitFor(() => expect(state.called).toHaveBeenCalledOnce());
    expect(state.mount).not.toHaveBeenCalled();
    state.finish(redirected);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(state.mount).toHaveBeenCalledTimes(redirected ? 0 : 1);
  },
);
