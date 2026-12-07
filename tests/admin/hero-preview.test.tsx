import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { heroBlock } from "./helpers/hero-fixtures";
import {
  acceptPreview,
  acceptReady,
  previewMessage,
} from "@/features/admin/content/homepage/preview-protocol";
import { HeroPreviewFrame } from "@/features/admin/content/homepage/preview-frame";
import { HeroPreviewRoute } from "@/features/admin/content/homepage/preview-route";
import { readFileSync } from "node:fs";
const state = vi.hoisted(() => ({
  session: null as unknown,
  locales: ["vi", "en"],
  calls: [] as string[],
  fail: false,
}));
vi.mock("@/platform/site", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/platform/site")>();
  return {
    ...actual,
    site: {
      ...actual.site,
      get locales() {
        return state.locales;
      },
    },
    loadLocaleResources: async (locale: string) => {
      state.calls.push(locale);
      if (state.fail || !state.locales.includes(locale)) throw new Error("Dictionary unavailable");
      return actual.loadLocaleResources(actual.site.defaultLocale);
    },
  };
});
vi.mock("@/features/admin/services/context", () => ({
  useAdmin: () => ({ session: state.session, sessionLoading: false }),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  state.session = null;
  state.locales = ["vi", "en"];
  state.calls.length = 0;
  state.fail = false;
  window.location.hash = "";
});
const nonce = "20000000-0000-4000-8000-000000000001",
  origin = window.location.origin,
  draft = () => ({ block: heroBlock(), locale: "en" as const });
it("validates both directions, binding source/origin/nonce/version and strictly increasing sequence", () => {
  const source = {} as Window,
    message = previewMessage(draft(), nonce, 2),
    event = { origin, source, data: message };
  expect(acceptPreview(event, source, origin, nonce, 1)?.payload.locale).toBe("en");
  for (const bad of [
    { ...event, origin: "https://evil.com" },
    { ...event, source: {} },
    { ...event, data: { ...message, nonce: crypto.randomUUID() } },
    { ...event, data: { ...message, version: 2 } },
    {
      ...event,
      data: {
        ...message,
        payload: { ...draft(), block: { ...heroBlock(), settings: { layout: "evil" } } },
      },
    },
  ])
    expect(acceptPreview(bad as MessageEvent, source, origin, nonce, 1)).toBeNull();
  expect(acceptPreview(event, source, origin, nonce, 2)).toBeNull();
  expect(acceptPreview(event, source, origin, nonce, 3)).toBeNull();
  expect(
    acceptPreview(
      { ...event, data: { ...message, payload: "x".repeat(2097153) } },
      source,
      origin,
      nonce,
      0,
    ),
  ).toBeNull();
  const ready = { origin, source, data: { type: "HERO_PREVIEW_READY", version: 1, nonce } };
  expect(acceptReady(ready, source, origin, nonce)).toBe(true);
  expect(acceptReady({ ...ready, source: {} }, source, origin, nonce)).toBe(false);
});
it.each([1920, 768, 390] as const)(
  "keeps actual iframe width %s while scaling only its exterior and sends to exact origin after READY",
  async (viewport) => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const view = render(<HeroPreviewFrame draft={draft()} viewport={viewport} />),
      frame = screen.getByTitle("Xem trước Hero Slider") as HTMLIFrameElement;
    expect(frame).toHaveAttribute("width", String(viewport));
    expect(frame.style.width).toBe(viewport + "px");
    const id = new URL(frame.src).hash.slice(1),
      send = vi.spyOn(frame.contentWindow!, "postMessage");
    fireEvent(
      window,
      new MessageEvent("message", {
        origin,
        source: frame.contentWindow,
        data: { type: "HERO_PREVIEW_READY", version: 1, nonce: id },
      }),
    );
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(send.mock.calls[0][1]).toBe(origin);
    expect(send.mock.calls[0][0].payload.block.slides).toHaveLength(2);
    const drafts = () => send.mock.calls.filter(([message]) => message.type === "HERO_PREVIEW");
    const count = drafts().length;
    fireEvent(
      window,
      new MessageEvent("message", {
        origin,
        source: frame.contentWindow,
        data: { type: "HERO_PREVIEW_READY", version: 1, nonce: id },
      }),
    );
    await waitFor(() => expect(drafts()).toHaveLength(count + 1));
    fireEvent.load(frame);
    await waitFor(() => expect(drafts()).toHaveLength(count + 2));
    const sequence = drafts().at(-1)![0].sequence;
    const size = (height: number, nonce = id) =>
      new MessageEvent("message", {
        origin,
        source: frame.contentWindow,
        data: { type: "HERO_PREVIEW_SIZE", version: 1, nonce, sequence, height },
      });
    fireEvent(window, size(287));
    await waitFor(() => expect(frame).toHaveAttribute("height", "287"));
    fireEvent(window, size(0));
    fireEvent(window, size(90000));
    fireEvent(window, size(400, crypto.randomUUID()));
    expect(frame).toHaveAttribute("height", "287");
    view.unmount();
    send.mockClear();
    fireEvent(
      window,
      new MessageEvent("message", {
        origin,
        source: frame.contentWindow,
        data: { type: "HERO_PREVIEW_READY", version: 1, nonce: id },
      }),
    );
    expect(send).not.toHaveBeenCalled();
  },
);
it("denies unauthenticated preview and keeps public registry free of eager admin editor imports", () => {
  state.session = null;
  render(<HeroPreviewRoute />);
  expect(screen.getByRole("alert")).toHaveTextContent("quyền");
  const registry = readFileSync("src/platform/blocks/registry.tsx", "utf8");
  expect(registry).not.toMatch(/block-editors|features\/admin/);
});

function receiveDraft(locale: "vi" | "en") {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((media: string) => ({
      matches: false,
      media,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  const parent = { postMessage: vi.fn() };
  vi.stubGlobal("parent", parent);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  window.location.hash = "#" + nonce;
  state.session = {
    kind: "http",
    userId: "u",
    principal: { fullAccess: false, permissions: ["homepage.view"] },
  };
  render(<HeroPreviewRoute />);
  fireEvent(
    window,
    new MessageEvent("message", {
      origin,
      source: parent as unknown as Window,
      data: previewMessage({ ...draft(), locale }, nonce, 1),
    }),
  );
}
it("falls back to the default dictionary and content for an EN draft on a VI-only site", async () => {
  state.locales = ["vi"];
  receiveDraft("en");
  expect(await screen.findByRole("main")).toHaveAttribute("lang", "vi");
  expect(state.calls).toEqual(["vi"]);
});
it("renders a configured EN preview without depending on the active site's fixture dictionaries", async () => {
  receiveDraft("en");
  expect(await screen.findByRole("main")).toHaveAttribute("lang", "en");
  expect(state.calls).toEqual(["en"]);
});
it("reports a configured dictionary failure rather than hanging the iframe", async () => {
  state.fail = true;
  receiveDraft("vi");
  expect(await screen.findByRole("alert")).toHaveTextContent("Không thể tải ngôn ngữ xem trước");
  expect(screen.queryByRole("main")).not.toBeInTheDocument();
});
