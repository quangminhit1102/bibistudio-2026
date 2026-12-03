import { createLocaleCache, seoContextFor } from "@/lib/i18n";
import { expect, it, vi } from "vitest";
import * as sharedModel from "../../backend/src/seo/model";
import { buildSeoHead } from "../../backend/src/seo/model";
import { makeSeoSite } from "../../scripts/seo-site.mjs";
import { site, loadLocaleResources, localePublication } from "@/platform/site";
import { getSeoSite, toRouteHead, notFoundHead } from "@/lib/seo";
import { Route as Home } from "@/routes/{-$locale}.index";
import { Route as Products } from "@/routes/{-$locale}.products.index";
import { Route as Detail } from "@/routes/{-$locale}.products.$slug";
import { Route as Collections } from "@/routes/{-$locale}.collections.index";
import { Route as Collection } from "@/routes/{-$locale}.collections.$slug";
import { Route as Blog } from "@/routes/{-$locale}.blog.index";
import { Route as Post } from "@/routes/{-$locale}.blog.$slug";
import { Route as About } from "@/routes/{-$locale}.about";
import { Route as Contact } from "@/routes/{-$locale}.contact";
import { Route as Root } from "@/routes/__root";
import { getAllProducts } from "@/data/catalogue";
import { taxonomy } from "@/lib/catalogue-taxonomy";
import { getAllBlogPosts } from "@/data/blog";
import { staticPostToView, toPublicPost } from "@/lib/blog-content-adapter";
import { paginate } from "@/data/pagination";

const localeCache = createLocaleCache();
await localeCache.get(site.defaultLocale);
const match = { context: { locale: site.defaultLocale, localeCache } };
const ctx = seoContextFor(match.context);
const t = ctx.translate;
const seoSite = getSeoSite(ctx);
const messages = await loadLocaleResources(site.defaultLocale);

it.runIf(site.locales.includes("en"))(
  "EN route heads honor configured publication while blog and missing routes stay noindex",
  async () => {
    const enCache = createLocaleCache(async () => messages);
    await enCache.get("en");
    await enCache.get(site.defaultLocale);
    for (const [route, path] of [
      [Home, "/en"],
      [Products, "/en/products"],
      [Collections, "/en/collections"],
      [Blog, "/blog"],
      [About, "/en/about"],
      [Contact, "/en/contact"],
      [Detail, "/en/products/missing"],
      [Collection, "/en/collections/missing"],
      [Post, "/en/blog/missing"],
    ] as const) {
      const result = await route.options.head!({
        match: { context: { locale: "en", localeCache: enCache } },
        params: { locale: "en", slug: "missing" },
      } as never);
      const rawPath = path.replace(/^\/en(?=\/|$)/, "") || "/";
      const indexable =
        path !== "/blog" &&
        localePublication.indexableLocales.includes("en") &&
        localePublication.readyStaticPaths.en?.some((readyPath) => readyPath === rawPath);
      const robots = { name: "robots", content: "noindex, follow" };
      if (indexable) expect(result?.meta).not.toContainEqual(robots);
      else expect(result?.meta).toContainEqual(robots);
      expect(result?.links?.find((link) => link.rel === "canonical")?.href).toBe(site.url + path);
    }
  },
);

it("retains the original route-specific missing tab titles and only catches path errors", async () => {
  for (const [route, title] of [
    [Post, t("blog.notFoundMetaTitle")],
    [Detail, t("notFound.metaTitle")],
    [Collection, t("notFound.metaTitle")],
  ] as const) {
    const head = await route.options.head!({ match, params: { slug: "missing" } } as never);
    expect(head?.meta).toContainEqual({ title });
  }
  expect(notFoundHead(ctx, "/../bad").links[0].href).toBe(site.url + "/");
  const spy = vi.spyOn(sharedModel, "buildSeoHead").mockImplementationOnce(() => {
    throw new Error("unrelated model failure");
  });
  try {
    expect(() => notFoundHead(ctx, "/missing")).toThrow("unrelated model failure");
  } finally {
    spy.mockRestore();
  }
});

it("replaces the global missing-route head, not the root's UI or asset links", async () => {
  const previous = window.location.href;
  window.history.replaceState(null, "", "/missing");
  const head = await Root.options.head!({
    match,
    matches: [{ _notFound: true, params: { "**": "missing" } }],
  } as never);
  window.history.replaceState(null, "", previous);
  expect(head?.meta).toContainEqual({ name: "robots", content: "noindex, follow" });
  expect(head?.links).toContainEqual({ rel: "canonical", href: site.url + "/missing" });
});

it("empty listing and missing detail heads stay valid without mutating loader data", async () => {
  const input = Object.freeze([...getAllProducts()]);
  const original = [...input];
  await Products.options.head!({ match, loaderData: { products: input } } as never);
  expect(input).toEqual(original);
  const empty = await Products.options.head!({ match, loaderData: { products: [] } } as never);
  const schemas = (empty?.scripts ?? []).map((script) => JSON.parse(String(script.children)));
  expect(
    schemas.find((schema) => schema["@type"] === "CollectionPage").mainEntity.numberOfItems,
  ).toBe(0);
  for (const route of [Detail, Collection, Post]) {
    const head = await route.options.head!({ match, params: { slug: "missing" } } as never);
    expect(head?.meta).toContainEqual({ name: "robots", content: "noindex, follow" });
  }
});

it("normalizes the active site exactly like the server snapshot, without image overrides", () => {
  expect(seoSite).toEqual({ ...makeSeoSite(site, messages, {}), localePublication });
});

it("keeps the article's staff author rather than the root brand metadata", async () => {
  const post = { ...staticPostToView(getAllBlogPosts()[0]), author: "Staff Writer" };
  const head = await Post.options.head!({
    match,
    params: { slug: post.slug },
    loaderData: { post },
  } as never);
  expect(head?.meta).toContainEqual({ name: "author", content: "Staff Writer" });
});

it.each([null, ""])(
  "an API article without a staff author (%s) uses Organization metadata only",
  async (author_name) => {
    const post = toPublicPost(
      {
        slug: "db-only-authorless",
        title: "Story",
        excerpt: null,
        category_name: null,
        author_name,
        publish_at: null,
        read_time: null,
        cover_url: null,
        seo_title: "",
        seo_description: "",
      },
      ctx.translate,
    );
    expect(post.author).toBe(author_name ?? site.name);
    const head = await Post.options.head!({
      match,
      params: { slug: post.slug },
      loaderData: { post },
    } as never);
    const article = head?.scripts
      ?.map((script) => JSON.parse(String(script.children)))
      .find((schema) => schema["@type"] === "Article");
    expect(article.author).toEqual({ "@type": "Organization", name: site.name });
  },
);

it("adapts raw shared metadata without HTML escaping and safely serializes inert JSON-LD", () => {
  const title = 'A "quoted" & <title>';
  const schema = { text: "</script><script>bad</script>\u2028\u2029&" };
  const head = toRouteHead({
    title,
    canonical: site.url + "/",
    meta: [{ name: "description", content: title }],
    jsonLd: [schema],
  });
  expect(head.meta).toContainEqual({ title });
  expect(head.meta).toContainEqual({ name: "description", content: title });
  expect(head.links).toEqual([{ rel: "canonical", href: site.url + "/" }]);
  expect(head.scripts[0].children).not.toMatch(/<|>|&|\u2028|\u2029/);
  expect(JSON.parse(head.scripts[0].children)).toEqual(schema);
  expect(toRouteHead({ title: "", canonical: site.url, meta: [], jsonLd: [] }).scripts).toEqual([]);
});

it("all ten actual public route heads use shared canonical, social and structured metadata", async () => {
  const products = getAllProducts();
  const type = taxonomy().productTypes[0];
  const collection = taxonomy().collections[0];
  const post = staticPostToView(getAllBlogPosts()[0]);
  const cases = [
    [Home, { loaderData: { products } }, "/", "Organization"],
    [Products, { loaderData: { products } }, "/products", "CollectionPage"],
    [
      Detail,
      { params: { slug: type.slug }, loaderData: { kind: "type", typeId: type.id, products } },
      "/products/" + type.slug,
      "CollectionPage",
    ],
    [
      Detail,
      {
        params: { slug: products[0].slug },
        loaderData: { kind: "product", product: products[0], related: [], seo: null },
      },
      "/products/" + products[0].slug,
      "Product",
    ],
    [Collections, { loaderData: { products } }, "/collections", "CollectionPage"],
    [
      Collection,
      { loaderData: { id: collection.id, products } },
      "/collections/" + collection.slug,
      "CollectionPage",
    ],
    [Blog, { loaderData: { postPage: paginate([post], 1, 9) } }, "/blog", "CollectionPage"],
    [Post, { params: { slug: post.slug }, loaderData: { post } }, "/blog/" + post.slug, "Article"],
    [About, {}, "/about", "Organization"],
    [Contact, {}, "/contact", "Organization"],
  ] as const;
  for (const [route, context, path, schemaType] of cases) {
    const head = await route.options.head!({ ...context, match } as never);
    expect(head?.links).toContainEqual({ rel: "canonical", href: new URL(path, site.url).href });
    expect(head?.meta).toContainEqual({
      property: "og:url",
      content: new URL(path, site.url).href,
    });
    const schemas = (head?.scripts ?? []).map((script) => JSON.parse(String(script.children)));
    expect(schemas.filter((schema) => schema["@type"] === "Organization")).toHaveLength(1);
    expect(schemas.some((schema) => schema["@type"] === schemaType)).toBe(true);
    expect(schemas.find((schema) => schema["@type"] === "Product")?.offers).toBeUndefined();
  }
  expect(
    toRouteHead(
      buildSeoHead(seoSite, {
        kind: "notFound",
        path: "/missing",
        title: "Missing",
        description: "",
        breadcrumbs: [],
      }),
    ).meta,
  ).toContainEqual({ name: "robots", content: "noindex, follow" });
});
