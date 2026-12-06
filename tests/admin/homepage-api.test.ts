import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getPublicHomepage, useHomepageRefresh } from "@/lib/homepage-api";
import { heroBlock, heroSlide, publicHomepage } from "./helpers/hero-fixtures";
import { HERO_DESCRIPTION_MAX_LENGTH } from "../../backend/src/homepage/contracts";
const route = vi.hoisted(() => ({
  products: vi.fn(),
  taxonomy: vi.fn(),
  definition: null as unknown,
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (definition: unknown) => {
    route.definition = definition;
    return definition;
  },
}));
vi.mock("@/platform/pages/home", () => ({ default: () => null }));
vi.mock("@/lib/catalogue-taxonomy", () => ({ loadTaxonomy: route.taxonomy }));
vi.mock("@/lib/content-api", () => ({ getPublicProducts: route.products }));
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
it("validates the public DTO, revalidates the HTTP cache on every read and never keeps an additional minute cache", async () => {
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => publicHomepage() });
  vi.stubGlobal("fetch", fetch);
  expect(await getPublicHomepage()).toEqual(publicHomepage());
  expect(await getPublicHomepage()).toEqual(publicHomepage());
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch).toHaveBeenLastCalledWith(
    "/api/public/homepage",
    expect.objectContaining({ cache: "no-cache", signal: expect.any(AbortSignal) }),
  );
  expect(vi.getTimerCount()).toBe(0);
});
it("accepts uploaded media UUID references as well as static image paths, with resolved art-directed URLs", async () => {
  const id = "20000000-0000-4000-8000-000000000001",
    data = publicHomepage([
      heroBlock({
        slides: [
          heroSlide({
            imageDesktop: id,
            imageTablet: id,
            imageMobile: id,
            desktop: { url: "/api/media/" + id, width: 1920, height: 900, mime: "image/webp" },
          }),
        ],
      }),
    ]);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => data }));
  expect(await getPublicHomepage()).toEqual(data);
});
it("retains the complete hero with backend-valid 10,000-character VI and EN descriptions", async () => {
  const data = publicHomepage([
    heroBlock({
      slides: [
        heroSlide({
          description: "ế".repeat(HERO_DESCRIPTION_MAX_LENGTH),
          descriptionEn: "漢".repeat(HERO_DESCRIPTION_MAX_LENGTH),
        }),
      ],
    }),
  ]);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => data }));
  expect(await getPublicHomepage()).toEqual(data);
});
it.each(["description", "descriptionEn"])(
  "rejects %s above the shared description limit",
  async (field) => {
    const data = publicHomepage([
      heroBlock({ slides: [heroSlide({ [field]: "x".repeat(HERO_DESCRIPTION_MAX_LENGTH + 1) })] }),
    ]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => data }));
    expect((await getPublicHomepage()).blocks).toEqual([]);
  },
);
it.each([
  {},
  null,
  { blocks: [] },
  { blocks: [{}], generatedAt: "bad" },
  publicHomepage([heroBlock({ settings: { ...heroBlock().settings, delayMs: 1 } })]),
  publicHomepage([
    heroBlock({
      slides: [
        heroSlide({
          desktop: { url: "javascript:evil()", width: 100, height: 100, mime: "image/png" },
        }),
      ],
    }),
  ]),
  publicHomepage([heroBlock({ slides: [heroSlide({ primaryUrl: "javascript:evil()" })] })]),
])("invalid and legacy payloads restore empty blocks: %j", async (payload) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => payload }));
  expect((await getPublicHomepage()).blocks).toEqual([]);
});
it("empty, unavailable, missing and invalid JSON responses use empty blocks", async () => {
  for (const response of [
    { ok: true, json: async () => publicHomepage([]) },
    { ok: false, status: 404 },
    { ok: false, status: 503 },
    {
      ok: true,
      json: async () => {
        throw Error("html");
      },
    },
  ]) {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    expect((await getPublicHomepage()).blocks).toEqual([]);
  }
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(Error("offline")));
  expect((await getPublicHomepage()).blocks).toEqual([]);
  vi.stubGlobal("fetch", undefined);
  expect((await getPublicHomepage()).blocks).toEqual([]);
});
it("uses generatedAt rather than the client clock for scheduling and discards all ineffective blocks", async () => {
  vi.setSystemTime(new Date("2030-01-01"));
  const block = heroBlock({
    slides: [
      heroSlide({ publishAt: "2026-12-08T11:59:59Z", expireAt: "2026-12-08T12:00:01Z" }),
      heroSlide({ active: false }),
      heroSlide({ archivedAt: "2026-12-08T11:00:00Z" }),
      heroSlide({ publishAt: "2026-12-08T12:00:01Z" }),
      heroSlide({ expireAt: "2026-12-08T12:00:00Z" }),
    ],
  });
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () =>
        publicHomepage([block, heroBlock({ enabled: false }), heroBlock({ slides: [] })]),
    }),
  );
  expect((await getPublicHomepage()).blocks.map((b) => b.slides.length)).toEqual([1]);
});
it("bounds both fetch and body parsing at 1500ms, even if fetch ignores AbortSignal", async () => {
  for (const parse of [false, true]) {
    const fetch = vi
      .fn()
      .mockImplementation(() =>
        parse
          ? Promise.resolve({ ok: true, json: () => new Promise(() => {}) })
          : new Promise(() => {}),
      );
    vi.stubGlobal("fetch", fetch);
    let done = false;
    const pending = getPublicHomepage().then((value) => {
      done = true;
      return value;
    });
    await vi.advanceTimersByTimeAsync(1499);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await pending).blocks).toEqual([]);
    expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  }
});
it("refreshes at 60 seconds, cancels background work and starts a fresh active schedule on visibility", async () => {
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => publicHomepage([]) });
  vi.stubGlobal("fetch", fetch);
  const visible = vi.spyOn(document, "visibilityState", "get");
  visible.mockReturnValue("visible");
  const initial = publicHomepage();
  const view = renderHook(() => useHomepageRefresh(initial));
  expect(fetch).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(59999));
  expect(fetch).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(view.result.current.blocks).toEqual([]);
  visible.mockReturnValue("hidden");
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  await act(() => vi.advanceTimersByTimeAsync(180000));
  expect(fetch).toHaveBeenCalledTimes(1);
  visible.mockReturnValue("visible");
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(fetch).toHaveBeenCalledTimes(2);
  await act(() => vi.advanceTimersByTimeAsync(59999));
  expect(fetch).toHaveBeenCalledTimes(2);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(fetch).toHaveBeenCalledTimes(3);
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});
it("aborts outstanding reads on hide/unmount and ignores late replies", async () => {
  let resolve!: (value: unknown) => void;
  const fetch = vi.fn().mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  vi.stubGlobal("fetch", fetch);
  const visible = vi.spyOn(document, "visibilityState", "get");
  visible.mockReturnValue("visible");
  const initial = publicHomepage();
  const view = renderHook(() => useHomepageRefresh(initial));
  await act(() => vi.advanceTimersByTimeAsync(60000));
  const first = fetch.mock.calls[0][1].signal;
  visible.mockReturnValue("hidden");
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(first.aborted).toBe(true);
  await act(async () => resolve({ ok: true, json: async () => publicHomepage([]) }));
  expect(view.result.current.blocks).toHaveLength(1);
  visible.mockReturnValue("visible");
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  const signal = fetch.mock.calls[1][1].signal;
  view.unmount();
  expect(signal.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});
it("loads homepage concurrently with the product and taxonomy reads", async () => {
  let complete!: (value: null) => void;
  route.products.mockReturnValue(
    new Promise((resolve) => {
      complete = resolve;
    }),
  );
  route.taxonomy.mockResolvedValue(undefined);
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => publicHomepage([]) });
  vi.stubGlobal("fetch", fetch);
  await import("../../src/routes/{-$locale}.index");
  const result = (route.definition as { loader: () => Promise<{ homepage: unknown }> }).loader();
  expect(route.taxonomy).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledOnce();
  complete(null);
  expect((await result).homepage).toEqual(publicHomepage([]));
});
it.each(["network", "503", "schema", "json", "slow-fetch", "slow-body"])(
  "retains last good hero on %s refresh; only an empty success restores legacy",
  async (mode) => {
    const fetch = vi.fn().mockImplementation(() =>
      mode === "network"
        ? Promise.reject(Error("offline"))
        : mode === "slow-fetch"
          ? new Promise(() => {})
          : Promise.resolve(
              mode === "503"
                ? { ok: false, status: 503 }
                : {
                    ok: true,
                    json: () =>
                      mode === "slow-body"
                        ? new Promise(() => {})
                        : mode === "json"
                          ? Promise.reject(Error("bad json"))
                          : Promise.resolve({ invalid: true }),
                  },
            ),
    );
    vi.stubGlobal("fetch", fetch);
    const initial = publicHomepage(),
      view = renderHook(() => useHomepageRefresh(initial));
    await act(() => vi.advanceTimersByTimeAsync(61500));
    expect(view.result.current).toEqual(initial);
    fetch.mockResolvedValue({ ok: true, json: async () => publicHomepage([]) });
    await act(() => vi.advanceTimersByTimeAsync(60000));
    expect(view.result.current.blocks).toEqual([]);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  },
);
