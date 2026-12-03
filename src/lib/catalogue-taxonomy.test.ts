import { afterEach, describe, expect, it, vi } from "vitest";
import { collections, productTypes, tx } from "@/data/catalogue";
import {
  getCollection,
  getCollectionBySlug,
  getProductType,
  getProductTypeBySlug,
  getProductTypeSeoImage,
  loadTaxonomy,
  resetTaxonomy,
  taxonomy,
} from "./catalogue-taxonomy";

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

function api(lists: { types?: unknown; collections?: unknown }) {
  const fetchMock = vi.fn(async (path: string) => {
    const body = path.endsWith("/product-types") ? lists.types : lists.collections;
    return body === undefined ? new Response("down", { status: 503 }) : json(body);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  resetTaxonomy();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("catalogue taxonomy", () => {
  it("falls back the EN plural to the EN name, then other fields to VI, keeping raw readiness", async () => {
    api({
      types: [
        {
          code: "paper",
          slug: "papers",
          name: "Giấy",
          tagline: "Mô tả",
          translations: {
            vi: { plural: "Các loại giấy" },
            en: { name: "Paper", plural: "", tagline: " \n" },
          },
        },
      ],
      collections: [],
    });
    await loadTaxonomy();
    const type = getProductType("paper");
    expect(tx(type.name, "en")).toBe("Paper");
    expect(tx(type.plural, "en")).toBe("Paper");
    expect(tx(type.tagline, "en")).toBe("Mô tả");
    expect(type.seoContent).toEqual({ name: "Paper", plural: "", description: " \n" });
    expect(tx(getProductType("hidden").plural, "en")).toBe("hidden");
  });
  it.each([
    { en: { name: "Paper", plural: " \n" }, expected: "Paper" },
    { en: { name: "", plural: "" }, expected: "Các loại giấy" },
    { en: { name: " \n", plural: "" }, expected: "Các loại giấy" },
    { en: { name: "Paper", plural: "Papers" }, expected: "Papers" },
  ])("uses only nonblank EN fields before the VI plural: %j", async ({ en, expected }) => {
    api({
      types: [
        {
          code: "paper",
          slug: "papers",
          name: "Giấy",
          tagline: "Mô tả",
          translations: { vi: { plural: "Các loại giấy" }, en },
        },
      ],
      collections: [],
    });
    await loadTaxonomy();
    const type = getProductType("paper");
    expect(tx(type.plural, "en")).toBe(expected);
    expect(tx(type.plural, "vi")).toBe("Các loại giấy");
    expect(type.seoContent?.plural).toBe(en.plural);
  });
  it("starts from the lists bundled with the site", () => {
    expect(taxonomy().productTypes).toBe(productTypes);
    expect(taxonomy().collections).toBe(collections);
    expect(getProductTypeBySlug("notebooks")?.id).toBe("notebook");
    expect(getProductTypeSeoImage(productTypes[0].id)).toBeUndefined();
  });

  it("shows the types and collections the API lists, in its order", async () => {
    api({
      types: [
        {
          code: "sticker",
          slug: "stickers",
          name: "Sticker",
          tagline: "Dán ở đâu cũng vui",
          translations: {
            // The name column is what an admin edits, so it wins over the copy kept here.
            vi: { name: "Tên cũ", plural: "Bộ sticker" },
            en: { name: "Sticker", plural: "Stickers" },
          },
          image: "/api/media/abc",
        },
        {
          code: "notebook",
          slug: "so-tay",
          name: "Sổ",
          tagline: "",
          translations: {},
          image: null,
        },
      ],
      collections: [
        {
          slug: "tet",
          name: "Tết",
          tagline: "Mô tả cũ",
          translations: { vi: { tagline: "Xuân về" }, en: { name: "Lunar New Year" } },
          image: null,
        },
      ],
    });
    await loadTaxonomy();

    expect(taxonomy().productTypes.map((t) => t.id)).toEqual(["sticker", "notebook"]);
    expect(getProductType("sticker")).toEqual({
      id: "sticker",
      slug: "stickers",
      name: { vi: "Sticker", en: "Sticker" },
      plural: { vi: "Bộ sticker", en: "Stickers" },
      tagline: { vi: "Dán ở đâu cũng vui", en: "Dán ở đâu cũng vui" },
      image: "/api/media/abc",
      seoContent: { name: "Sticker", plural: "Stickers", description: "" },
      seoImage: "/api/media/abc",
    });
    // Renamed in the admin: the new slug has the page, the old one does not.
    expect(getProductTypeBySlug("so-tay")?.id).toBe("notebook");
    expect(getProductTypeBySlug("notebooks")).toBeUndefined();
    // No image of its own: the picture bundled for the same type stays.
    expect(getProductType("notebook").image).toBe(productTypes[0].image);
    // A type the API no longer lists is shown by its own id.
    expect(getProductType("magnet").name).toEqual({ vi: "magnet", en: "magnet" });

    expect(getCollectionBySlug("tet")).toEqual({
      id: "tet",
      slug: "tet",
      name: { vi: "Tết", en: "Lunar New Year" },
      tagline: { vi: "Xuân về", en: "Xuân về" },
      intro: { vi: "Mô tả cũ", en: "Mô tả cũ" },
      image: undefined,
      seoContent: { name: "Lunar New Year", description: "" },
    });
    expect(getCollection("motivation").name.vi).toBe("motivation");
  });

  it("keeps the bundled lists when the API is down, and asks again next time", async () => {
    const down = api({});
    await loadTaxonomy();
    expect(taxonomy().productTypes).toBe(productTypes);
    expect(down).toHaveBeenCalledTimes(2);

    api({ types: [{ code: "sticker", slug: "stickers", name: "Sticker", tagline: "" }] });
    await loadTaxonomy();
    expect(taxonomy().productTypes.map((t) => t.id)).toEqual(["sticker"]);
    // The collections call failed, so the bundled collections stay.
    expect(taxonomy().collections).toBe(collections);
  });

  it("keeps a DB-cleared head image through empty/unavailable replies without changing its visible fallback", async () => {
    vi.useFakeTimers();
    const bundled = productTypes[0];
    api({
      types: [
        { code: bundled.id, slug: "head-image-parity", name: "Type", tagline: "", image: null },
      ],
      collections: [],
    });
    await loadTaxonomy();
    for (const lists of [{ types: [], collections: [] }, {}]) {
      expect(getProductType(bundled.id).image).toBe(bundled.image);
      expect(getProductTypeSeoImage(bundled.id)).toBeUndefined();
      vi.advanceTimersByTime(61_000);
      api(lists);
      await loadTaxonomy();
    }
    expect(getProductType(bundled.id).image).toBe(bundled.image);
    expect(getProductTypeSeoImage(bundled.id)).toBeUndefined();
    resetTaxonomy();
    expect(getProductTypeSeoImage(bundled.id)).toBeUndefined();
    expect(getProductTypeSeoImage("unknown-type")).toBeUndefined();
  });

  it("keeps a bundled list the API returns empty", async () => {
    api({ types: [], collections: [] });
    await loadTaxonomy();
    expect(taxonomy().productTypes).toBe(productTypes);
    expect(taxonomy().collections).toBe(collections);
  });

  it("clears head images on an empty DB list but keeps the visible cached image", async () => {
    vi.useFakeTimers();
    const bundled = productTypes[0];
    api({
      types: [
        {
          code: bundled.id,
          slug: "head-image-parity",
          name: "Type",
          tagline: "",
          image: "/db-type.webp",
        },
      ],
      collections: [],
    });
    await loadTaxonomy();
    expect(getProductTypeSeoImage(bundled.id)).toBe("/db-type.webp");
    vi.advanceTimersByTime(61_000);
    api({});
    await loadTaxonomy();
    expect(getProductTypeSeoImage(bundled.id)).toBe("/db-type.webp");
    vi.advanceTimersByTime(61_000);
    api({ types: [], collections: [] });
    await loadTaxonomy();
    expect(getProductType(bundled.id).image).toBe("/db-type.webp");
    expect(getProductTypeSeoImage(bundled.id)).toBeUndefined();
  });

  it("reads the API once for calls within a minute, then again", async () => {
    vi.useFakeTimers();
    const fetchMock = api({ types: [], collections: [] });
    await Promise.all([loadTaxonomy(), loadTaxonomy()]);
    await loadTaxonomy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(61_000);
    await loadTaxonomy();
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
