import { afterEach, expect, it, vi } from "vitest";
import { resolveLocaleCounterpart } from "@/lib/locale-counterpart";
import * as api from "@/lib/content-api";

const publication = {
  indexableLocales: ["fr"],
  readyStaticPaths: { de: ["/", "/about"] as const },
};
afterEach(() => vi.restoreAllMocks());
it.each([true, false, null])(
  "resolves global blog readiness %j rather than static metadata",
  async (available) => {
    const lookup = vi
      .spyOn(api, "getPublicBlogReadiness")
      .mockResolvedValue(available === null ? null : { enContentAvailable: available });
    expect(
      await resolveLocaleCounterpart("/blog?page=2#list", "en", {
        indexableLocales: [],
        readyStaticPaths: { en: [] },
      }),
    ).toEqual({ exists: available !== null, ready: available === true });
    expect(lookup).toHaveBeenCalledOnce();
  },
);
it.each([
  ["English title", "<p>English story</p>", true],
  ["", "<p>English story</p>", false],
  ["\u200b", "<p>English story</p>", false],
  ["English title", "<iframe>Invisible</iframe>", false],
  ["English title", "", false],
])("uses raw post readiness for %j / %j", async (title_en, html, ready) => {
  const post = vi
    .spyOn(api, "findPublicPost")
    .mockResolvedValue({
      status: "found",
      value: {
        title_en,
        content_en: JSON.stringify({ format: "html-v1", html }),
        en_content_available: true,
      } as api.PublicPostShape,
    });
  expect(
    await resolveLocaleCounterpart("/blog/ready%2Dstory?a=1&a=2#part", "en", publication),
  ).toEqual({ exists: true, ready });
  expect(post).toHaveBeenCalledWith("ready-story");
});
it.each(["missing", "unavailable"] as const)(
  "does not invent an English %s article",
  async (status) => {
    vi.spyOn(api, "findPublicPost").mockResolvedValue({ status });
    expect(await resolveLocaleCounterpart("/blog/story", "en", publication)).toEqual({
      exists: false,
      ready: false,
    });
  },
);
it("does not auto-detect English when a contradictory API response withholds English display", async () => {
  vi.spyOn(api, "findPublicPost").mockResolvedValue({
    status: "found",
    value: {
      title_en: "English",
      content_en: JSON.stringify({ format: "html-v1", html: "<p>English story</p>" }),
      en_content_available: false,
    } as api.PublicPostShape,
  });
  expect(await resolveLocaleCounterpart("/blog/story", "en", publication)).toEqual({
    exists: true,
    ready: false,
  });
});
it("starts the product lookup alongside types but preserves type priority", async () => {
  let finish!: (value: api.PublicProductTypeShape[]) => void;
  vi.spyOn(api, "getPublicProductTypes").mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const product = vi.spyOn(api, "findPublicProduct").mockResolvedValue({ status: "missing" });
  const result = resolveLocaleCounterpart("/products/paper", "de", publication);
  expect(product).toHaveBeenCalledWith("paper");
  finish([
    {
      slug: "paper",
      translations: { de: { plural: "Papiere", tagline: "Beschreibung" } },
    } as api.PublicProductTypeShape,
  ]);
  expect(await result).toEqual({ exists: true, ready: true });
});
it.each([
  ["/about?x=1#s", true],
  ["/contact", false],
  ["/unknown", false],
  ["/blog", false],
] as const)(
  "resolves raw static readiness for %s without consulting publication",
  async (path, ready) => {
    expect((await resolveLocaleCounterpart(path, "de", publication)).ready).toBe(ready);
  },
);
it.each([true, false])(
  "requires both raw translated product fields; complete=%s",
  async (complete) => {
    vi.spyOn(api, "getPublicProductTypes").mockResolvedValue([]);
    vi.spyOn(api, "findPublicProduct").mockResolvedValue({
      status: "found",
      value: {
        name: { fr: "Papier", de: "Papier DE" },
        description: { fr: "Description", de: complete ? "Beschreibung" : "  " },
      } as unknown as api.PublicProductShape,
    });
    expect(await resolveLocaleCounterpart("/products/pap%65r?x=1#s", "de", publication)).toEqual({
      exists: true,
      ready: complete,
    });
  },
);
it.each([true, false])("requires a raw type plural and tagline; complete=%s", async (complete) => {
  vi.spyOn(api, "getPublicProductTypes").mockResolvedValue([
    {
      slug: "paper",
      translations: {
        de: { name: "Papier", plural: complete ? "Papiere" : "", tagline: "Beschreibung" },
      },
    } as api.PublicProductTypeShape,
  ]);
  expect(await resolveLocaleCounterpart("/products/paper", "de", publication)).toEqual({
    exists: true,
    ready: complete,
  });
});
it.each([true, false])("requires raw collection name and intro; complete=%s", async (complete) => {
  vi.spyOn(api, "getPublicCollections").mockResolvedValue([
    {
      slug: "paper",
      translations: { de: { name: "Papier", intro: complete ? "Beschreibung" : "" } },
    } as api.PublicCollectionShape,
  ]);
  expect(await resolveLocaleCounterpart("/collections/paper", "de", publication)).toEqual({
    exists: true,
    ready: complete,
  });
});
it.each(["missing", "unavailable"] as const)(
  "does not invent %s products from display fallback",
  async (status) => {
    vi.spyOn(api, "getPublicProductTypes").mockResolvedValue([]);
    vi.spyOn(api, "findPublicProduct").mockResolvedValue({ status });
    expect(await resolveLocaleCounterpart("/products/paper", "de", publication)).toEqual({
      exists: false,
      ready: false,
    });
  },
);
it("stays conservative when taxonomy lookup is unavailable", async () => {
  vi.spyOn(api, "getPublicProductTypes").mockResolvedValue(null);
  expect(await resolveLocaleCounterpart("/products/paper", "de", publication)).toEqual({
    exists: false,
    ready: false,
  });
});
