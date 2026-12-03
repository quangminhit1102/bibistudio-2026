import { afterEach, expect, it, vi } from "vitest";
import { resolveLocaleCounterpart } from "@/lib/locale-counterpart";
import * as api from "@/lib/content-api";

const publication = {
  indexableLocales: ["fr"],
  readyStaticPaths: { de: ["/", "/about"] as const },
};
afterEach(() => vi.restoreAllMocks());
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
