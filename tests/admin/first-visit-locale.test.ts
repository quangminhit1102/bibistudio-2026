import { beforeEach, expect, it, vi } from "vitest";
import { defineSite, type SiteConfig } from "@/platform/site-contract";
import blank from "../fixtures/site-blank/site.config";
import { firstVisitCandidate, prepareLocaleVisit } from "@/lib/first-visit-locale";

const config = {
  ...blank,
  seo: { ...blank.seo, indexableLocales: ["fr"] },
  defaultLocale: "fr",
  locales: ["fr", "de"],
  i18n: { autoDetect: { enabled: true, fallbackLocale: "de" } },
} satisfies SiteConfig;
const input = {
  path: "/about?x=%2F#story",
  languages: ["de-DE"],
  preference: null,
  userAgent: "Mozilla/5.0",
  webdriver: false,
};
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

it.each([
  [["de-DE"], "de"],
  [["DE-de", "fr-CA"], "fr"],
  [["FR-fr", "de-DE"], "fr"],
  [["ja-JP"], "de"],
  [[], "de"],
  [[null, 42], "de"],
  [["fringe"], "de"],
])("matches configured primary subtags for %j", (languages, want) => {
  expect(firstVisitCandidate(config, { ...input, languages })).toBe(want);
});
it.each(["fr", "de"])("never rewrites a later URL with stored %s", (preference) => {
  expect(firstVisitCandidate(config, { ...input, preference })).toBeNull();
});
it.each([
  "/admin",
  "/admin/login",
  "/api/public/products",
  "/assets/main.js",
  "/unknown",
  "/about/x",
  "/products/%2e%2e",
  "/products/a%2Fb",
])("excludes %s", (path) => {
  expect(firstVisitCandidate(config, { ...input, path })).toBeNull();
});
it.each([
  "Googlebot",
  "Bingbot",
  "BingPreview",
  "Google-InspectionTool",
  "AdsBot-Google",
  "Storebot",
  "GoogleOther",
  "Applebot",
  "DuckDuckBot",
  "Baiduspider",
  "YandexBot",
  "crawler",
  "spider",
  "Lighthouse",
  "PageSpeed",
  "Chrome-Lighthouse",
  "facebookexternalhit",
  "Facebot",
  "Twitterbot",
  "Slackbot",
  "Discordbot",
  "TelegramBot",
  "LinkedInBot",
  "Pinterestbot",
  "WhatsApp",
  "Zalo",
  "Yeti/1.1",
  "HeadlessChrome",
  "Mediapartners-Google",
  "Google-PageRenderer",
  "Google-Read-Aloud",
  "prerender",
])("excludes %s case-insensitively", (ua) => {
  expect(firstVisitCandidate(config, { ...input, userAgent: ua.toUpperCase() })).toBeNull();
});
it("excludes webdriver, disabled and unconfigured sites", () => {
  expect(firstVisitCandidate(config, { ...input, webdriver: true })).toBeNull();
  expect(firstVisitCandidate({ ...config, i18n: undefined }, input)).toBeNull();
  expect(
    firstVisitCandidate(
      { ...config, i18n: { autoDetect: { enabled: false, fallbackLocale: "de" } } },
      input,
    ),
  ).toBeNull();
  expect(() =>
    defineSite({ ...config, i18n: { autoDetect: { enabled: true, fallbackLocale: "es" } } }),
  ).toThrow(/fallbackLocale/);
});

function run(overrides: Partial<Parameters<typeof prepareLocaleVisit>[1]> = {}) {
  const events: string[] = [];
  const replace = vi.fn((path: string) => events.push(`replace:${path}`));
  const counterpart = vi.fn(async () => ({ exists: true, ready: true }));
  const promise = prepareLocaleVisit(config, { ...input, counterpart, replace, ...overrides }).then(
    (redirected) => {
      if (!redirected) events.push("mount/analytics");
      return redirected;
    },
  );
  return { events, replace, counterpart, promise };
}
it.each(["/blog", "/blog/ready?a=1&a=2#part"])(
  "detects ready blog counterpart %s dynamically, never from static metadata",
  async (path) => {
    const state = run({
      path,
      publication: { indexableLocales: ["fr"], readyStaticPaths: { de: ["/blog"] } },
    });
    expect(await state.promise).toBe(true);
    expect(state.counterpart).toHaveBeenCalledWith(path, "de");
    expect(state.replace).toHaveBeenCalledWith("/de" + path);
    expect(localStorage.getItem("site.locale.preference")).toBe("de");
  },
);
it.each(["/blog", "/blog/partial"])(
  "does not use static readiness for an unready %s",
  async (path) => {
    const state = run({
      path,
      publication: { indexableLocales: ["fr"], readyStaticPaths: { de: ["/blog"] } },
      counterpart: async () => ({ exists: true, ready: false }),
    });
    expect(await state.promise).toBe(false);
    expect(localStorage.getItem("site.locale.preference")).toBeNull();
    expect(state.replace).not.toHaveBeenCalled();
  },
);
it("preserves raw blog suffixes/basepath and separates negative cache from later ready pages and sessions", async () => {
  const unavailable = vi.fn(async () => ({ exists: true, ready: false }));
  expect(
    await run({
      path: "/base/blog/partial?a=1&a=2#part",
      basepath: "/base",
      counterpart: unavailable,
    }).promise,
  ).toBe(false);
  const retry = run({ path: "/base/blog/partial?other#part", basepath: "/base" });
  expect(await retry.promise).toBe(false);
  expect(retry.counterpart).not.toHaveBeenCalled();
  const ready = run({ path: "/base/blog/ready?a=1&a=2#part", basepath: "/base" });
  expect(await ready.promise).toBe(true);
  expect(ready.replace).toHaveBeenCalledWith("/base/de/blog/ready?a=1&a=2#part");
  localStorage.clear();
  const otherBase = run({ path: "/other/blog/partial", basepath: "/other" });
  expect(await otherBase.promise).toBe(true);
  localStorage.clear();
  const anotherLocale = vi.fn(async () => ({ exists: true, ready: true }));
  expect(
    await prepareLocaleVisit(
      { ...config, locales: ["fr", "de", "en"] },
      {
        ...input,
        languages: ["en-US"],
        path: "/base/blog/partial",
        basepath: "/base",
        counterpart: anotherLocale,
        replace: vi.fn(),
      },
    ),
  ).toBe(true);
  expect(anotherLocale).toHaveBeenCalledWith("/blog/partial", "en");
  localStorage.clear();
  sessionStorage.clear();
  expect(await run({ path: "/base/blog/partial", basepath: "/base" }).promise).toBe(true);
});
it("honors an explicit choice before and during a blog lookup", async () => {
  localStorage.setItem("site.locale.preference", "fr");
  const before = run({ path: "/blog/ready" });
  expect(await before.promise).toBe(false);
  expect(before.counterpart).not.toHaveBeenCalled();
  localStorage.clear();
  const during = run({
    path: "/blog/ready",
    counterpart: async () => {
      localStorage.setItem("site.locale.preference", "fr");
      return { exists: true, ready: true };
    },
  });
  expect(await during.promise).toBe(false);
  expect(localStorage.getItem("site.locale.preference")).toBe("fr");
});
it.each([
  ["en-US", true, "en"],
  ["vi-VN", false, "vi"],
] as const)(
  "handles a %s first visit to a ready article",
  async (language, redirected, preference) => {
    const replace = vi.fn();
    const counterpart = vi.fn(async () => ({ exists: true, ready: true }));
    expect(
      await prepareLocaleVisit(
        {
          ...config,
          defaultLocale: "vi",
          locales: ["vi", "en"],
          i18n: { autoDetect: { enabled: true, fallbackLocale: "en" } },
        },
        { ...input, languages: [language], path: "/blog/ready?a=1&a=2#part", counterpart, replace },
      ),
    ).toBe(redirected);
    expect(localStorage.getItem("site.locale.preference")).toBe(preference);
    if (redirected) expect(replace).toHaveBeenCalledWith("/en/blog/ready?a=1&a=2#part");
    else expect(counterpart).not.toHaveBeenCalled();
  },
);
it.each([null, { exists: true, ready: "yes" }, { exists: "yes", ready: true }])(
  "does not redirect for malformed readiness %j",
  async (value) => {
    const state = run({ path: "/blog/story", counterpart: async () => value as never });
    expect(await state.promise).toBe(false);
    expect(state.replace).not.toHaveBeenCalled();
    expect(localStorage.getItem("site.locale.preference")).toBeNull();
  },
);
it("bounds blog readiness and does not follow a late answer", async () => {
  vi.useFakeTimers();
  try {
    let finish!: (value: { exists: boolean; ready: boolean }) => void;
    const state = run({
      path: "/blog",
      counterpart: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(await state.promise).toBe(false);
    finish({ exists: true, ready: true });
    await Promise.resolve();
    expect(state.replace).not.toHaveBeenCalled();
    expect(localStorage.getItem("site.locale.preference")).toBeNull();
    const retry = run({ path: "/blog" });
    expect(await retry.promise).toBe(false);
    expect(retry.counterpart).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
it("skips statically unavailable counterparts without a lookup", async () => {
  const state = run({ publication: { indexableLocales: ["fr"], readyStaticPaths: { de: [] } } });
  expect(await state.promise).toBe(false);
  expect(state.counterpart).not.toHaveBeenCalled();
  expect(localStorage.getItem("site.locale.preference")).toBeNull();
});
it("uses known static readiness without loading a counterpart", async () => {
  const state = run({
    publication: { indexableLocales: ["fr"], readyStaticPaths: { de: ["/about"] } },
  });
  expect(await state.promise).toBe(true);
  expect(state.counterpart).not.toHaveBeenCalled();
});
it("caches negative dynamic readiness per path for only the current session", async () => {
  const unavailable = vi.fn(async () => ({ exists: true, ready: false }));
  expect(await run({ path: "/products/unready?a=1#photo", counterpart: unavailable }).promise).toBe(
    false,
  );
  const same = run({ path: "/products/unready?a=2#other" });
  expect(await same.promise).toBe(false);
  expect(same.counterpart).not.toHaveBeenCalled();
  expect(localStorage.getItem("site.locale.preference")).toBeNull();
  const other = run({ path: "/products/ready" });
  expect(await other.promise).toBe(true);
  localStorage.clear();
  sessionStorage.clear();
  const laterSession = run({ path: "/products/unready" });
  expect(await laterSession.promise).toBe(true);
  expect(laterSession.counterpart).toHaveBeenCalledOnce();
});
it("does not let blocked session storage prevent detection", async () => {
  const storage = vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => {
    throw new Error("blocked");
  });
  try {
    const unavailable = run({ counterpart: async () => ({ exists: false, ready: false }) });
    expect(await unavailable.promise).toBe(false);
    const state = run({ path: "/products/ready" });
    expect(await state.promise).toBe(true);
  } finally {
    storage.mockRestore();
  }
});
it.each([undefined, { autoDetect: { enabled: false, fallbackLocale: blank.defaultLocale } }])(
  "single-locale bootstrap with %j never looks up, redirects or stores a choice",
  async (i18n) => {
    const counterpart = vi.fn(async () => ({ exists: true, ready: true }));
    const replace = vi.fn();
    expect(
      await prepareLocaleVisit(
        { ...blank, i18n },
        {
          ...input,
          languages: ["en-US", "de-DE"],
          counterpart,
          replace,
        },
      ),
    ).toBe(false);
    expect(counterpart).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    expect(localStorage.getItem("site.locale.preference")).toBeNull();
  },
);
it("replaces before mounting or analytics and remembers the final choice", async () => {
  const state = run();
  expect(await state.promise).toBe(true);
  expect(state.events).toEqual(["replace:/de/about?x=%2F#story"]);
  expect(localStorage.getItem("site.locale.preference")).toBe("de");
  const next = run();
  expect(await next.promise).toBe(false);
  expect(next.counterpart).not.toHaveBeenCalled();
});
it.each([
  { exists: false, ready: true },
  { exists: true, ready: false },
  { exists: false, ready: false },
])("stays for counterpart %j", async (availability) => {
  const state = run({ counterpart: async () => availability });
  expect(await state.promise).toBe(false);
  expect(state.events).toEqual(["mount/analytics"]);
  expect(localStorage.getItem("site.locale.preference")).toBeNull();
});
it.each(["/about", "/blog", "/blog/unready"])("stays on lookup failure for %s", async (path) => {
  const state = run({
    path,
    counterpart: async () => {
      throw new Error("offline");
    },
  });
  expect(await state.promise).toBe(false);
  expect(state.events).toEqual(["mount/analytics"]);
  expect(localStorage.getItem("site.locale.preference")).toBeNull();
  const retry = run({ path });
  expect(await retry.promise).toBe(false);
  expect(retry.counterpart).not.toHaveBeenCalled();
});
it("records default-language stays without loading a counterpart", async () => {
  const state = run({ languages: ["de", "fr-FR"] });
  await state.promise;
  expect(state.counterpart).not.toHaveBeenCalled();
  expect(localStorage.getItem("site.locale.preference")).toBe("fr");
});
it("records a direct non-default arrival even when detection is off", async () => {
  const replace = vi.fn();
  await prepareLocaleVisit(
    { ...config, i18n: undefined },
    { ...input, path: "/de/about", counterpart: vi.fn(), replace },
  );
  expect(localStorage.getItem("site.locale.preference")).toBe("de");
  expect(replace).not.toHaveBeenCalled();
});
it.each(["/de/blog", "/de/blog/story?page=2#body"])(
  "keeps direct prefixed blog arrival preference-neutral at %s",
  async (path) => {
    const state = run({ path });
    expect(await state.promise).toBe(false);
    expect(state.counterpart).not.toHaveBeenCalled();
    expect(localStorage.getItem("site.locale.preference")).toBeNull();
    localStorage.setItem("site.locale.preference", config.defaultLocale);
    expect(await run({ path }).promise).toBe(false);
    expect(localStorage.getItem("site.locale.preference")).toBe(config.defaultLocale);
  },
);
it("handles a basepath and encoded slug without adding a history entry or double prefix", async () => {
  const state = run({ path: "/base/products/pap%65r?x=%2F#photo", basepath: "/base/" });
  await state.promise;
  expect(state.events).toEqual(["replace:/base/de/products/pap%65r?x=%2F#photo"]);
});
it.each(["/about", "/blog", "/blog/unready"])(
  "keeps VI renderable when storage is blocked for %s",
  async (path) => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const state = run({ path });
    expect(await state.promise).toBe(false);
    expect(state.replace).not.toHaveBeenCalled();
    expect(state.events).toEqual(["mount/analytics"]);
    get.mockRestore();
    set.mockRestore();
  },
);
it("does not redirect when writes silently fail or cannot be read back", async () => {
  const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {});
  try {
    const state = run();
    expect(await state.promise).toBe(false);
    expect(state.replace).not.toHaveBeenCalled();
  } finally {
    set.mockRestore();
  }
  const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("read blocked");
  });
  try {
    const state = run();
    expect(await state.promise).toBe(false);
    expect(state.replace).not.toHaveBeenCalled();
  } finally {
    get.mockRestore();
  }
});
it("does not replace an explicit VI-equivalent choice made during a readiness lookup", async () => {
  const state = run({
    counterpart: async () => {
      localStorage.setItem("site.locale.preference", config.defaultLocale);
      return { exists: true, ready: true };
    },
  });
  expect(await state.promise).toBe(false);
  expect(state.replace).not.toHaveBeenCalled();
  expect(localStorage.getItem("site.locale.preference")).toBe(config.defaultLocale);
});
it("bounds an unavailable lookup and ignores a late ready answer", async () => {
  vi.useFakeTimers();
  let finish!: (value: { exists: boolean; ready: boolean }) => void;
  const state = run({
    counterpart: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  await vi.advanceTimersByTimeAsync(1000);
  expect(await state.promise).toBe(false);
  finish({ exists: true, ready: true });
  await Promise.resolve();
  expect(state.events).toEqual(["mount/analytics"]);
  expect(localStorage.getItem("site.locale.preference")).toBeNull();
  const retry = run();
  expect(await retry.promise).toBe(false);
  expect(retry.counterpart).not.toHaveBeenCalled();
  vi.useRealTimers();
});
it("maps the home query/hash without an extra slash", async () => {
  const state = run({ path: "/?x=%2F#story" });
  await state.promise;
  expect(state.events).toEqual(["replace:/de?x=%2F#story"]);
});
it("detects the bare basepath home with query/hash", async () => {
  const state = run({ path: "/base?x=%2F#story", basepath: "/base/" });
  await state.promise;
  expect(state.events).toEqual(["replace:/base/de?x=%2F#story"]);
});
