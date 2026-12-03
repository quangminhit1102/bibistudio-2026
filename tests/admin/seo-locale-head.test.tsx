import { afterEach, expect, it, vi } from "vitest";
import { fromJSON, toJSONAsync } from "seroval";
import { createMemoryHistory, RouterContextProvider, RouterProvider } from "@tanstack/react-router";
import { act, render, waitFor } from "@testing-library/react";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createLocaleCache, seoContextFor } from "@/lib/i18n";
import { staticHead, productHead, typeHead, collectionHead, notFoundHead } from "@/lib/seo";
import { toPublicProduct } from "@/lib/content-adapter";
import { loadTaxonomy, resetTaxonomy, taxonomy } from "@/lib/catalogue-taxonomy";
import { loadLocaleResources, site } from "@/platform/site";
import * as api from "@/lib/content-api";
import { getRouter } from "@/router";
import { Route as Root } from "@/routes/__root";
import { Route as Public } from "@/routes/{-$locale}";

const publication = vi.hoisted(() => ({
  indexableLocales: ["vi"],
  readyStaticPaths: { en: ["/about", "/products", "/collections"] },
}));
vi.mock("@/platform/site", async (original) => {
  const actual = await original<typeof import("@/platform/site")>();
  return {
    ...actual,
    site: { ...actual.site, locales: ["vi", "en"] },
    localePublication: publication,
  };
});
const base = await loadLocaleResources(site.defaultLocale);
vi.mock("@/platform/pages/about", () => ({ default: () => <p>About body</p> }));
const cache = createLocaleCache(async (locale) => ({
  ...base,
  ...(locale === "en"
    ? {
        "about.title": "English about",
        "about.description": "English summary",
        "blog.metaTitle": "Must not use EN blog metadata",
        "blog.metaDescription": "Must not use EN blog summary",
        "notFound.metaTitle": "English missing page",
      }
    : {}),
}));
await Promise.all([cache.get("vi"), cache.get("en")]);
const en = seoContextFor({ locale: "en", localeCache: cache });
afterEach(() => {
  vi.unstubAllEnvs();
  publication.indexableLocales = ["vi"];
  resetTaxonomy();
  vi.restoreAllMocks();
});

it.each([false, true])(
  "Start root document renders the committed EN language; publication %s",
  async (published) => {
    publication.indexableLocales = published ? ["vi", "en"] : ["vi"];
    vi.stubEnv("VITE_BIBI_CSR", "false");
    const router = getRouter({
      localeCache: cache,
      history: createMemoryHistory({ initialEntries: ["/en/about"] }),
    });
    router.isServer = true;
    await router.load();
    const Shell = Root.options.shellComponent as ComponentType<{ children: ReactNode }>;
    const html = renderToStaticMarkup(
      <RouterContextProvider router={router}>
        {createElement(Shell, { children: <p>body</p> })}
      </RouterContextProvider>,
    );
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('rel="canonical" href="' + site.url + '/en/about"');
    expect(html.match(/hreflang=/gi) ?? []).toHaveLength(published ? 3 : 0);
    expect(html.includes('content="noindex, follow"')).toBe(!published);
  },
);
const href = (head: ReturnType<typeof staticHead>) =>
  head.links.find((link) => link.rel === "canonical")?.href;

it("managed handoff and history retain one selected head and one alternate per language", async () => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.stubEnv("VITE_BIBI_CSR", "true");
  publication.indexableLocales = ["vi", "en"];
  document.head.innerHTML =
    '<title data-seo="ssr">old</title><link data-seo="ssr" rel="canonical" href="/old"><meta data-seo="ssr" name="description" content="old"><meta data-seo="ssr" name="robots" content="noindex"><script data-seo="ssr" type="application/ld+json">{}</script><link data-seo="ssr" rel="alternate" hreflang="en" href="/stale"><link id="retained-icon" rel="icon" href="/icon.svg">';
  const router = getRouter({
    localeCache: cache,
    history: createMemoryHistory({ initialEntries: ["/en/about"] }),
  });
  await router.load();
  const view = render(<RouterProvider router={router} />);
  const selected = async (locale: string, published: boolean) => {
    await waitFor(() => {
      expect(document.head.querySelectorAll('link[rel="canonical"]')).toHaveLength(1);
      expect(document.head.querySelector('link[rel="canonical"]')?.getAttribute("href")).toBe(
        site.url + (locale === "en" ? "/en/about" : "/about"),
      );
      expect(document.head.querySelectorAll('meta[name="description"]')).toHaveLength(1);
      expect(document.head.querySelectorAll('meta[name="robots"]')).toHaveLength(published ? 0 : 1);
      expect(document.querySelectorAll('script[type="application/ld+json"]')).toHaveLength(1);
      expect(document.documentElement.lang).toBe(locale);
      const links = [...document.head.querySelectorAll('link[rel="alternate"][hreflang]')];
      expect(links).toHaveLength(published ? 3 : 0);
      expect(new Set(links.map((link) => link.getAttribute("hreflang"))).size).toBe(links.length);
    });
  };
  try {
    await selected("en", true);
    await act(async () => {
      await router.navigate({ href: "/about" });
    });
    await selected("vi", true);
    publication.indexableLocales = ["vi"];
    await act(async () => {
      await router.navigate({ href: "/en/about" });
    });
    await selected("en", false);
    expect(document.getElementById("retained-icon")).not.toBeNull();
  } finally {
    view.unmount();
  }
});

it.each([false, true])(
  "EN static route decision and reciprocal alternates follow publication (%s)",
  (published) => {
    publication.indexableLocales = published ? ["vi", "en"] : ["vi"];
    const head = staticHead(en, "/about");
    expect(href(head)).toBe(site.url + "/en/about");
    expect(head.meta).toContainEqual({ title: "English about" });
    expect(head.meta).toContainEqual({ property: "og:locale", content: "en_US" });
    expect(head.meta.some((meta) => meta.name === "robots")).toBe(!published);
    expect(head.links.filter((link) => link.rel === "alternate")).toEqual(
      published
        ? [
            { rel: "alternate", hrefLang: "vi", href: site.url + "/about" },
            { rel: "alternate", hrefLang: "en", href: site.url + "/en/about" },
            { rel: "alternate", hrefLang: "x-default", href: site.url + "/about" },
          ]
        : [],
    );
  },
);

it("EN blog page two keeps VI language/canonical and missing pages never inherit indexability", () => {
  publication.indexableLocales = ["vi", "en"];
  const blog = staticHead(en, "/blog", [], [], 2);
  expect(blog.meta).toContainEqual({ title: base["blog.metaTitle"] });
  expect(blog.meta).toContainEqual({ name: "description", content: base["blog.metaDescription"] });
  expect(href(blog)).toBe(site.url + "/blog?page=2");
  expect(blog.meta).toContainEqual({ property: "og:locale", content: "vi_VN" });
  expect(blog.meta).toContainEqual({ name: "robots", content: "noindex, follow" });
  expect(blog.links.filter((link) => link.rel === "alternate")).toEqual([]);
  const missing = notFoundHead(en, "/products/absent");
  expect(href(missing)).toBe(site.url + "/en/products/absent");
  expect(missing.meta).toContainEqual({ name: "robots", content: "noindex, follow" });
});

it("a published static route cannot index a nested invalid EN request", () => {
  publication.indexableLocales = ["vi", "en"];
  const ctx = seoContextFor({ locale: "en", localeCache: cache, seoPath: "/en/about/extra" });
  const head = staticHead(ctx, "/about");
  expect(head.meta).toContainEqual({ name: "robots", content: "noindex, follow" });
  expect(href(head)).toBe(site.url + "/en/about/extra");
  expect(head.links.filter((link) => link.rel === "alternate")).toEqual([]);
});

it.each(["/en/products/%ZZ", "/en/../about", "/en/products/a%2fb"])(
  "invalid EN paths retain a safe noindex fallback: %s",
  (path) => {
    publication.indexableLocales = ["vi", "en"];
    const ctx = seoContextFor({ locale: "en", localeCache: cache, seoPath: path });
    for (const head of [notFoundHead(ctx, path), staticHead(ctx, "/about")]) {
      expect(href(head)).toBe(site.url + "/en");
      expect(head.meta).toContainEqual({ title: "English missing page" });
      expect(head.meta).toContainEqual({ name: "robots", content: "noindex, follow" });
      expect(head.links.filter((link) => link.rel === "alternate")).toEqual([]);
    }
  },
);

it("a direct EN root miss selects EN SEO without changing its fallback UI locale", async () => {
  const router = getRouter({
    localeCache: cache,
    history: createMemoryHistory({ initialEntries: ["/en/unknown"] }),
  });
  await router.load();
  expect(router.state.matches[0].context.locale).toBe("vi");
  expect(router.state.matches[0].meta).toContainEqual({ title: "English missing page" });
  expect(router.state.matches[0].links).toContainEqual({
    rel: "canonical",
    href: site.url + "/en/unknown",
  });
});

it("a frozen bundled taxonomy cannot inherit another request's API-only SEO image", async () => {
  const ctx = {
    ...en,
    taxonomy: {
      collections: [],
      productTypes: [
        {
          id: "shadow",
          slug: "shadows",
          name: { vi: "VI name", en: "EN name" },
          plural: { vi: "VI names", en: "EN names" },
          tagline: { vi: "VI intro", en: "EN intro" },
          image: "/body-only.webp",
        },
      ],
    },
  };
  vi.spyOn(api, "getPublicProductTypes").mockResolvedValue([
    {
      code: "shadow",
      slug: "shadows",
      name: "API name",
      tagline: "API intro",
      image: "/another-request.webp",
      translations: {},
    },
  ]);
  vi.spyOn(api, "getPublicCollections").mockResolvedValue([]);
  await loadTaxonomy();
  expect(typeHead(ctx, "shadow", []).meta.some((meta) => meta.property === "og:image")).toBe(false);
});

it("raw product/taxonomy evidence survives serialization instead of fallback-filled EN copy", async () => {
  publication.indexableLocales = ["vi", "en"];
  const row: api.PublicProductShape = {
    slug: "api-only",
    name: { vi: "VI name", en: "English name" },
    description: { vi: "VI body", en: "" },
    short_description: "VI short",
    short_description_en: "English short",
    product_type: "type-code",
    collection: "stories",
    price: 0,
    compare_at: 0,
    images: [],
    image_alt: { vi: "VI alt", en: "" },
    dimensions: null,
    pages: null,
    material: { vi: "", en: "" },
    format: { vi: "", en: "" },
    occasion: null,
    featured: false,
    sort_order: 0,
    seo_title: "VI SEO",
    seo_description: "VI SEO summary",
    seo_title_en: "EN SEO",
    seo_description_en: "EN SEO summary",
  };
  vi.spyOn(api, "getPublicProductTypes").mockResolvedValue([
    {
      code: "type-code",
      slug: "papers",
      name: "VI type",
      tagline: "VI type body",
      translations: {},
    },
  ]);
  vi.spyOn(api, "getPublicCollections").mockResolvedValue([
    { slug: "stories", name: "VI stories", tagline: "VI intro", translations: {} },
  ]);
  await loadTaxonomy();
  const product = fromJSON(await toJSONAsync(toPublicProduct(row)));
  const head = productHead(en, product, row);
  expect(head.meta).toContainEqual({ title: "EN SEO" });
  expect(head.meta).toContainEqual({ name: "robots", content: "noindex, follow" });
  expect(product.description.en).toBe("VI body");
  const schema = head.scripts
    .map((script) => JSON.parse(script.children))
    .find((node) => node["@type"] === "Product");
  expect(schema.name).toBe("English name");
  expect(schema.description).toBe("English short");
  expect(schema.inLanguage).toBeUndefined();
  const ctx = { ...en, taxonomy: fromJSON(await toJSONAsync(taxonomy())) };
  resetTaxonomy();
  for (const result of [
    typeHead(ctx, "type-code", [product]),
    collectionHead(ctx, "stories", [product]),
  ]) {
    expect(result.meta).toContainEqual({ name: "robots", content: "noindex, follow" });
    expect(result.links.filter((link) => link.rel === "alternate")).toEqual([]);
  }
  expect(href(typeHead(ctx, "type-code", []))).toBe(site.url + "/en/products/papers");
  expect(href(collectionHead(ctx, "stories", []))).toBe(site.url + "/en/collections/stories");
  const complete = toPublicProduct({
    ...row,
    description: { ...row.description, en: "English body" },
  });
  const completeHead = productHead(ctx, complete, {
    seo_title_en: "English override",
    seo_description_en: "English SEO summary",
  });
  expect(completeHead.meta.some((meta) => meta.name === "robots")).toBe(false);
  expect(completeHead.links.filter((link) => link.rel === "alternate")).toHaveLength(3);
  const crumbs = JSON.parse(completeHead.scripts[1].children).itemListElement;
  expect(crumbs[1].item).toBe(site.url + "/products/papers");
  const fallback = productHead(ctx, complete, {
    seo_title: "VI override",
    seo_description: "VI SEO",
    seo_title_en: " ",
    seo_description_en: "",
  });
  expect(fallback.meta).toContainEqual({ title: "English name" + site.seo.titleSuffix });
  expect(fallback.meta).toContainEqual({ name: "description", content: "English body" });
  ctx.taxonomy.productTypes[0].plural.vi = "VI plural";
  ctx.taxonomy.productTypes[0].seoContent.name = "EN singular";
  ctx.taxonomy.productTypes[0].seoContent.description = "EN intro";
  expect(typeHead(ctx, "type-code", []).meta).toContainEqual({
    title: "VI plural" + site.seo.titleSuffix,
  });
  const typeCrumbs = JSON.parse(
    productHead(ctx, complete, null).scripts[1].children,
  ).itemListElement;
  expect(typeCrumbs[1].name).toBe("VI plural");
  expect(typeHead(ctx, "type-code", []).meta).toContainEqual({
    name: "robots",
    content: "noindex, follow",
  });
});

it("cold Start hydration serializes and warms both UI and VI blog metadata locales", async () => {
  const context = { localeCache: cache };
  const root = await Root.options.beforeLoad!({
    context,
    location: { pathname: "/en/blog" },
    matches: [{ staticData: { seoKind: "blog" } }],
  } as never);
  const child = await Public.options.beforeLoad!({
    context: { ...context, ...root },
    params: { locale: "en" },
  } as never);
  const restored = fromJSON(await toJSONAsync({ root, child }));
  const server = getRouter({
    localeCache: cache,
    history: createMemoryHistory({ initialEntries: ["/en/blog"] }),
  });
  await server.load();
  const payload = fromJSON(await toJSONAsync(await server.options.dehydrate!()));
  expect(payload.locales.sort()).toEqual(["en", "vi"]);
  const cold = createLocaleCache(async (locale) =>
    locale === "vi" ? base : { ...base, "blog.metaTitle": "Not VI" },
  );
  const client = getRouter({ localeCache: cold });
  await client.options.hydrate!(payload);
  const head = staticHead(
    seoContextFor({ ...restored.root, ...restored.child, localeCache: cold }),
    "/blog",
    [],
    [],
    2,
  );
  expect(head.meta).toContainEqual({ title: base["blog.metaTitle"] });
  expect(head.meta).toContainEqual({ property: "og:locale", content: "vi_VN" });
  expect(href(head)).toBe(site.url + "/blog?page=2");
});

it.each(["/en/blog", "/en/blog/post-000"])(
  "%s warms fallback metadata without deciding the blog language before readiness",
  async (path) => {
    const localeCache = createLocaleCache(() => loadLocaleResources(site.defaultLocale));
    const context = await Root.options.beforeLoad!({
      context: { localeCache },
      location: { href: path, pathname: path },
      matches: [{ staticData: { seoKind: path.endsWith("post-000") ? "article" : "blog" } }],
    } as never);
    expect(context).toMatchObject({ locale: "en" });
    expect(context).not.toHaveProperty("seoLocale");
    expect(localeCache.read("vi").language).toBe("vi");
  },
);

it("does not force VI metadata from the matched route kind before readiness is known", async () => {
  const localeCache = createLocaleCache(() => loadLocaleResources(site.defaultLocale));
  const context = await Root.options.beforeLoad!({
    context: { localeCache },
    location: { pathname: "/en/about" },
    matches: [{ staticData: { seoKind: "article" } }],
  } as never);
  expect(context).toMatchObject({ locale: "en" });
  expect(context).not.toHaveProperty("seoLocale");
});

it("real Start beforeLoad contexts serialize and cold hydration recovers EN SEO without global instances", async () => {
  const context = { localeCache: cache };
  const root = await Root.options.beforeLoad!({
    context,
    location: { pathname: "/en/about" },
  } as never);
  const child = await Public.options.beforeLoad!({
    context: { ...context, ...root },
    params: { locale: "en" },
    location: { pathname: "/en/about" },
  } as never);
  const restored = fromJSON(await toJSONAsync({ root, child }));
  expect(restored.root.seoPath).toBe("/en/about");
  const clientCache = createLocaleCache(async () => ({ ...base, "about.title": "Hydrated EN" }));
  const router = getRouter({
    localeCache: clientCache,
    history: createMemoryHistory({ initialEntries: ["/en/about"] }),
  });
  await router.options.hydrate!({ locales: [restored.child.locale] });
  const head = staticHead(seoContextFor({ ...restored.child, localeCache: clientCache }), "/about");
  expect(href(head)).toBe(site.url + "/en/about");
  expect(head.meta).toContainEqual({ title: "Hydrated EN" });
});
