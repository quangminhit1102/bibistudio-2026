import { expect, it, vi } from "vitest";
import { resolveSeoPage } from "../../backend/src/seo/resolve";
import { buildSeoHead } from "../../backend/src/seo/model";
import { decideSeoLocale } from "../../backend/src/seo/locale-policy";
import { createContentPublicService } from "../../backend/src/content/public-service";
import * as api from "@/lib/content-api";
import { getProductType, loadTaxonomy, resetTaxonomy } from "@/lib/catalogue-taxonomy";
import { getAllProducts, productTypes } from "@/data/catalogue";
import { toPublicProduct } from "@/lib/content-adapter";
import { collectionHead, productHead, getSeoSite, toRouteHead, typeHead } from "@/lib/seo";
import { createLocaleCache, seoContextFor } from "@/lib/i18n";
import { site } from "@/platform/site";

const localeCache = createLocaleCache();
await localeCache.get(site.defaultLocale);
const ctx = seoContextFor({ locale: site.defaultLocale, localeCache });
const seoSite = getSeoSite(ctx);

it("browser-imported policy and head model support published and withheld EN without global state", async () => {
  const { decideSeoLocale } = await import("../../backend/src/seo/locale-policy");
  const page = {
    kind: "product" as const,
    path: "/products/caf%C3%A9",
    title: "English title",
    description: "English copy",
    breadcrumbs: [],
    enContentAvailable: true,
  };
  for (const published of [false, true]) {
    const configured = {
      ...seoSite,
      foundationLocales: { defaultLocale: "vi", locales: ["vi", "en"] },
      localePublication: {
        indexableLocales: published ? ["vi", "en"] : ["vi"],
        readyStaticPaths: {},
      },
    };
    const decision = decideSeoLocale(configured, page, "en");
    const head = buildSeoHead(configured, page, decision);
    expect(head.canonical).toBe(seoSite.origin + "/en/products/caf%C3%A9");
    expect(head.language).toBe("en");
    expect(head.alternates?.map((a) => a.hreflang)).toEqual(
      published ? ["vi", "en", "x-default"] : [],
    );
    expect(head.meta.find((m) => m.name === "robots")?.content).toBe(
      published ? undefined : "noindex, follow",
    );
  }
});

it("DB collection intro and product description/images match the actual client adapters", async () => {
  const known = getAllProducts()[0];
  const products = [known.slug, "db-only-parity", "db-empty-parity"].map((slug, index) => ({
    slug,
    name: "Product " + index,
    name_en: "English name",
    product_type: "parity-code",
    collection: "parity-collection",
    description: index === 0 ? " Full description " : "",
    description_en: "English description",
    short_description: index === 1 ? " Short fallback " : "",
    image_ids: JSON.stringify(index === 2 ? [] : ["/db-first.webp", "media-id"]),
    seo_title: "",
    seo_description: "",
    sort_order: index,
  }));
  const types = [
    {
      code: "parity-code",
      slug: "parity-type",
      name: "Paper",
      description: "Type",
      translations: {},
      image: "/type.webp",
    },
  ];
  const collections = [
    {
      slug: "parity-collection",
      name: "Collection",
      description: "DB description is the intro",
      translations: { vi: { tagline: "Badge, not description", intro: "Ignored translation" } },
      image: "/collection.webp",
    },
  ];
  const pool = {
    query: async (sql: string, values?: unknown[]) => {
      let rows: Record<string, unknown>[] = sql.includes("FROM product_types")
        ? types
        : sql.includes("FROM product_categories")
          ? collections
          : products;
      if (sql.includes("WHERE slug=?")) rows = rows.filter((row) => row.slug === values?.[0]);
      return [rows];
    },
  } as unknown as Parameters<typeof resolveSeoPage>[0];
  const clock = { now: () => new Date("2026-01-01T00:00:00Z") };
  const service = createContentPublicService(pool, clock);
  vi.spyOn(api, "getPublicCollections").mockResolvedValue(await service.listCollections());
  vi.spyOn(api, "getPublicProductTypes").mockResolvedValue(await service.listProductTypes());
  try {
    await loadTaxonomy();
    const publicProducts = await service.listProducts();
    const views = publicProducts.map(toPublicProduct);
    const site = {
      ...seoSite,
      imageOverrides: { ["product:" + known.slug]: known.images[0] ?? "" },
    };
    const collection = await resolveSeoPage(pool, "/collections/parity-collection", site, clock);
    expect(collection?.description).toBe("DB description is the intro");
    expect(collectionHead(ctx, "parity-collection", views)).toEqual(
      toRouteHead(buildSeoHead(site, collection!, decideSeoLocale(site, collection!, ctx.locale))),
    );
    for (let index = 0; index < products.length; index++) {
      const page = await resolveSeoPage(pool, "/products/" + products[index].slug, site, clock);
      expect(productHead(ctx, views[index], publicProducts[index])).toEqual(
        toRouteHead(buildSeoHead(site, page!, decideSeoLocale(site, page!, ctx.locale))),
      );
    }
  } finally {
    vi.restoreAllMocks();
  }
});

it.each([null, "/db-type.webp"])(
  "DB type image %s matches server head without changing the visible fallback",
  async (image) => {
    resetTaxonomy();
    const bundled = productTypes[0];
    const types = [
      {
        code: bundled.id,
        slug: "renamed-type",
        name: "Paper",
        description: "Type",
        translations: {},
        image,
      },
    ];
    const pool = {
      query: async (sql: string) => [sql.includes("FROM product_types") ? types : []],
    } as unknown as Parameters<typeof resolveSeoPage>[0];
    const clock = { now: () => new Date("2026-01-01T00:00:00Z") };
    const service = createContentPublicService(pool, clock);
    vi.spyOn(api, "getPublicCollections").mockResolvedValue([]);
    vi.spyOn(api, "getPublicProductTypes").mockResolvedValue(await service.listProductTypes());
    try {
      await loadTaxonomy();
      expect(getProductType(bundled.id).image).toBe(image ?? bundled.image);
      const page = await resolveSeoPage(pool, "/products/renamed-type", seoSite, clock);
      expect(page?.kind).toBe("productType");
      const client = typeHead(ctx, bundled.id, []);
      expect(client).toEqual(
        toRouteHead(buildSeoHead(seoSite, page!, decideSeoLocale(seoSite, page!, ctx.locale))),
      );
      const images = client.meta.filter(
        (meta) =>
          ("property" in meta && meta.property === "og:image") ||
          ("name" in meta && meta.name === "twitter:image"),
      );
      expect(images).toEqual(
        image
          ? [
              { property: "og:image", content: new URL(image, seoSite.origin).href },
              { name: "twitter:image", content: new URL(image, seoSite.origin).href },
            ]
          : [],
      );
    } finally {
      vi.restoreAllMocks();
      resetTaxonomy();
    }
  },
);
