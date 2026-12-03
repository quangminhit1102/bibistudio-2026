import test from "node:test";
import assert from "node:assert/strict";
import { buildSeoHead, seoOrigin } from "../dist/seo/model.js";

test("shared origin validator normalizes and rejects non-origin input", () => {
  assert.equal(seoOrigin("https://example.test/"), "https://example.test");
  for (const value of [
    "http://example.test",
    "https://user:pass@example.test",
    "https://example.test/base",
    "https://example.test/?q=1",
    "https://example.test/#hash",
    "invalid",
  ])
    assert.throws(() => seoOrigin(value));
});

const site = {
  origin: "https://example.test",
  name: "Example",
  description: "Default description",
  locale: "vi",
  titleSuffix: " — Example",
  messages: {},
  staticPages: {},
  notFound: { title: "Missing", description: "Default description" },
  imageOverrides: {},
  logo: "/logo.svg",
  contactPoint: { telephone: "+84000000000", availableLanguage: ["vi", "en"] },
  sameAs: ["https://social.example/profile"],
};
const page = {
  kind: "product",
  path: "/products/a",
  title: "Product A",
  description: "A description",
  image: "/a.webp",
  breadcrumbs: [
    { name: "Products", url: "/products" },
    { name: "A", url: "/products/a" },
  ],
  product: {
    name: "A",
    sku: "001",
    category: "Paper",
    images: ["/a.webp"],
    description: "Paper A",
  },
};
const schema = (head, type) => head.jsonLd.find((value) => value["@type"] === type);
const meta = (head, key) =>
  head.meta.find((value) => value.name === key || value.property === key)?.content;

test("explicit locale decisions align canonical, social and schema URLs without mutating inputs", () => {
  const configured = { ...site, foundationLocales: { defaultLocale: "vi", locales: ["vi", "en"] } };
  const decision = {
    locale: "en",
    contentLanguage: "en",
    canonicalPath: "/en/products/a",
    ogLocale: "en_US",
    indexable: true,
    alternates: [{ hreflang: "en", href: "https://example.test/en/products/a" }],
  };
  const before = JSON.stringify([configured, page, decision]);
  const head = buildSeoHead(configured, page, decision);
  assert.equal(head.canonical, "https://example.test/en/products/a");
  assert.equal(meta(head, "og:url"), head.canonical);
  assert.equal(meta(head, "og:locale"), "en_US");
  assert.equal(head.language, "en");
  assert.deepEqual(head.alternates, decision.alternates);
  assert.equal(schema(head, "Product").url, head.canonical);
  assert.equal(schema(head, "Product").name, page.product.name);
  assert.equal(schema(head, "Product").description, page.product.description);
  assert.equal(
    schema(head, "BreadcrumbList").itemListElement[0].item,
    "https://example.test/products",
  );
  assert.equal(schema(head, "Organization")["@id"], "https://example.test/#organization");
  for (const node of head.jsonLd) assert.equal(node.inLanguage, undefined);
  assert.deepEqual(schema(head, "Organization"), schema(buildSeoHead(site, page), "Organization"));
  assert.equal(JSON.stringify([configured, page, decision]), before);
  head.alternates[0].href = "changed";
  assert.equal(decision.alternates[0].href, "https://example.test/en/products/a");
  assert.equal(JSON.stringify(head).includes('"offers"'), false);
});

test("localized home and listing schemas use localized URLs and selected strings", () => {
  const configured = {
    ...site,
    foundationLocales: { defaultLocale: "vi", locales: ["vi", "en"] },
    localePublication: { indexableLocales: ["vi", "en"], readyStaticPaths: {} },
    staticPages: { "/": { image: { url: "/share.jpg", width: 1200 } } },
  };
  for (const [kind, path, type] of [
    ["home", "/en", "WebSite"],
    ["products", "/en/products", "CollectionPage"],
  ]) {
    const decision = {
      locale: "en",
      contentLanguage: "en",
      canonicalPath: path,
      ogLocale: "en_US",
      indexable: true,
      alternates: [],
    };
    const head = buildSeoHead(
      configured,
      {
        ...page,
        kind,
        path,
        image: undefined,
        title: "English title",
        description: "English description",
        items: [
          {
            name: "English product",
            url: "https://example.test/products/a",
            enContentAvailable: true,
          },
          { name: "Fallback", url: "/products/b" },
        ],
      },
      decision,
    );
    assert.equal(schema(head, type).url, site.origin + path);
    assert.equal(schema(head, type).inLanguage, "en");
    if (kind === "products")
      assert.equal(
        schema(head, type).mainEntity.itemListElement[1].url,
        "https://example.test/products/b",
      );
    if (kind === "products")
      assert.deepEqual(schema(head, type).mainEntity.itemListElement[0], {
        "@type": "ListItem",
        position: 1,
        name: "English product",
        url: "https://example.test/en/products/a",
      });
    else assert.equal(meta(head, "og:image:width"), "1200");
    assert.equal(schema(head, "Organization").url, "https://example.test/");
  }
});

test("static pages use configured share images and metadata without overriding content images", () => {
  const fallback = { url: "/share.jpg", width: 1200, height: 630, alt: "Paper goods" };
  const hero = { url: "/hero.jpg", width: 1920, height: 1152, alt: "Desk" };
  const configured = { ...site, ogImage: fallback, staticPages: { "/": { image: hero } } };
  for (const [path, kind] of [
    ["/", "home"],
    ["/products", "products"],
    ["/collections", "collections"],
    ["/blog?page=2", "blog"],
    ["/about", "about"],
    ["/contact", "contact"],
  ]) {
    const image = path === "/" ? hero : fallback;
    const head = buildSeoHead(configured, { ...page, path, kind, image: undefined });
    assert.equal(meta(head, "og:image"), site.origin + image.url);
    assert.equal(meta(head, "twitter:image"), meta(head, "og:image"));
    assert.equal(meta(head, "og:image:width"), String(image.width));
    assert.equal(meta(head, "og:image:height"), String(image.height));
    assert.equal(meta(head, "og:image:alt"), image.alt);
    assert.equal(meta(head, "twitter:image:alt"), image.alt);
  }
  const content = buildSeoHead(configured, page);
  assert.equal(meta(content, "og:image"), site.origin + page.image);
  assert.equal(meta(content, "og:image:width"), undefined);
  assert.equal(
    meta(buildSeoHead(configured, { ...page, kind: "notFound", image: undefined }), "og:image"),
    undefined,
  );
  assert.equal(
    meta(
      buildSeoHead(
        { ...site, ogImage: "/legacy.jpg" },
        { ...page, path: "/", kind: "home", image: undefined },
      ),
      "og:image",
    ),
    site.origin + "/legacy.jpg",
  );
});

test("missing or unsafe static share configuration cannot emit off-origin images or invalid dimensions", () => {
  const home = { ...page, kind: "home", path: "/", image: undefined };
  for (const ogImage of [
    undefined,
    "",
    "http://example.test/image.jpg",
    "https://other.test/image.jpg",
    "javascript:alert(1)",
    "/image.jpg?version=1",
    {},
    { url: "" },
    { url: "/image.jpg", width: 0 },
    { url: "/image.jpg", height: -1 },
    { url: "/image.jpg", alt: " " },
  ]) {
    const head = buildSeoHead({ ...site, ogImage }, home);
    assert.equal(meta(head, "og:image"), undefined);
    assert.equal(meta(head, "twitter:image"), undefined);
    assert.equal(meta(head, "og:image:width"), undefined);
  }
});

test("canonical-and-truthful-schemas", () => {
  const head = buildSeoHead(site, page);
  assert.equal(head.canonical, "https://example.test/products/a");
  assert.equal(head.title, page.title);
  assert.equal(schema(head, "Product").offers, undefined);
  assert.equal(head.jsonLd.filter((value) => value["@type"] === "Organization").length, 1);
  assert.equal(schema(head, "Product").category, "Paper");
  assert.equal(schema(head, "Product").sku, "001");
  assert.deepEqual(schema(head, "Product").image, ["https://example.test/a.webp"]);
  assert.deepEqual(schema(head, "Organization").contactPoint, {
    ...site.contactPoint,
    "@type": "ContactPoint",
  });
  assert.equal(schema(head, "Organization").contactPoint["@type"], "ContactPoint");
  assert.deepEqual(schema(head, "Organization").sameAs, site.sameAs);
  assert.equal(schema(head, "Organization").logo, "https://example.test/logo.svg");
  assert.equal(schema(head, "Product").brand.name, site.name);
  assert.equal(meta(head, "og:image"), "https://example.test/a.webp");
  assert.equal(meta(head, "twitter:image"), meta(head, "og:image"));
  assert.equal(meta(head, "description"), page.description);
  assert.equal(meta(head, "og:title"), head.title);
  assert.equal(meta(head, "og:url"), head.canonical);
  assert.deepEqual(
    schema(head, "BreadcrumbList").itemListElement.map((value) => [value.position, value.item]),
    [
      [1, "https://example.test/products"],
      [2, "https://example.test/products/a"],
    ],
  );
});

test("all ten public page kinds and 404 have appropriate schemas and metadata", () => {
  for (const kind of [
    "home",
    "products",
    "productType",
    "product",
    "collections",
    "collection",
    "blog",
    "article",
    "about",
    "contact",
    "notFound",
  ]) {
    const head = buildSeoHead(site, {
      ...page,
      kind,
      article: { headline: "Story" },
      items: [{ name: "A", url: "/products/a" }],
    });
    assert.ok(schema(head, "Organization"), kind);
    assert.equal(
      new Set(head.meta.map((value) => value.name ?? value.property)).size,
      head.meta.length,
      kind,
    );
    if (kind === "home") assert.equal(schema(head, "WebSite").url, "https://example.test/");
    if (["products", "productType", "collections", "collection", "blog"].includes(kind)) {
      const collection = schema(head, "CollectionPage");
      assert.equal(collection.mainEntity["@type"], "ItemList");
      assert.equal(collection.mainEntity.itemListElement[0].url, "https://example.test/products/a");
    }
    if (kind === "article") assert.equal(meta(head, "og:type"), "article");
    if (kind === "notFound") assert.equal(meta(head, "robots"), "noindex, follow");
    else assert.equal(meta(head, "robots"), undefined);
  }
});

test("canonical removes tracking/page=1 and normalizes only listing pagination", () => {
  for (const kind of ["products", "productType", "collections", "collection"]) {
    assert.equal(
      buildSeoHead(site, { ...page, kind, path: "/products?page=2" }).canonical,
      "https://example.test/products",
    );
  }
  for (const query of [
    "?page=1&utm_source=test",
    "?page=0",
    "?page=-1",
    "?page=x",
    "?page=1.5",
    "?page=99999999999999999999999",
  ]) {
    assert.equal(
      buildSeoHead(site, { ...page, kind: "blog", path: "/blog" + query }).canonical,
      "https://example.test/blog",
    );
  }
  assert.equal(
    buildSeoHead(site, { ...page, kind: "blog", path: "/blog?utm_source=x&page=02#anchor" })
      .canonical,
    "https://example.test/blog?page=2",
  );
  assert.equal(
    buildSeoHead(site, { ...page, path: "/products/a?page=2" }).canonical,
    "https://example.test/products/a",
  );
  assert.equal(
    buildSeoHead(site, { ...page, path: "/products/s%E1%BB%95" }).canonical,
    "https://example.test/products/s%E1%BB%95",
  );
});

test("escapes-untrusted-metadata: raw data stays inert, URL destinations are validated", () => {
  const title = '</script><script>alert("title")</script> & <b>';
  const head = buildSeoHead(site, {
    ...page,
    title,
    description: title,
    image: "javascript:alert(1)",
    product: { ...page.product, images: ["data:image/png;base64,invalid", "/ok.webp"] },
  });
  assert.equal(head.title, title);
  assert.equal(meta(head, "description"), title);
  assert.equal(meta(head, "og:image"), undefined);
  assert.equal(typeof head.jsonLd[0], "object");
  assert.deepEqual(schema(head, "Product").image, ["https://example.test/ok.webp"]);
  for (const path of [
    "javascript:alert(1)",
    "https://attacker.test/a",
    "//attacker.test/a",
    "/../private",
    "/%2e%2e/private",
    "/p/%2Fprivate",
    "/p/%5cprivate",
    "/p/%E0%A4%A",
    "/p/\nprivate",
    "/p/\\private",
  ]) {
    assert.throws(() => buildSeoHead(site, { ...page, path }), /Invalid SEO path/, path);
  }
  for (const origin of [
    "http://example.test",
    "https://user:pass@example.test",
    "https://example.test/nested",
    "https://example.test?x=y",
  ]) {
    assert.throws(() => buildSeoHead({ ...site, origin }, page), /Invalid SEO origin/, origin);
  }
  assert.throws(
    () =>
      buildSeoHead(site, {
        ...page,
        breadcrumbs: [{ name: "Bad", url: "https://attacker.test/path" }],
      }),
    /Invalid SEO path/,
  );
});

test("missing optional fields and empty descriptions do not invent facts", () => {
  const minimal = { ...site, logo: undefined, sameAs: undefined, contactPoint: undefined };
  const head = buildSeoHead(minimal, {
    ...page,
    title: "",
    description: "",
    image: undefined,
    breadcrumbs: [],
    product: { name: "A", images: [], description: "" },
  });
  assert.equal(head.title, site.name);
  assert.equal(meta(head, "description"), site.description);
  assert.equal(meta(head, "og:image"), undefined);
  assert.equal(schema(head, "Organization").logo, undefined);
  assert.equal(schema(head, "Organization").sameAs, undefined);
  assert.equal(schema(head, "Organization").contactPoint, undefined);
  assert.equal(schema(head, "Product").sku, undefined);
  assert.equal(schema(head, "Product").image, undefined);
  assert.equal(schema(head, "BreadcrumbList"), undefined);
  const article = schema(
    buildSeoHead(minimal, { ...page, kind: "article", article: { headline: "Story" } }),
    "Article",
  );
  assert.deepEqual(article.author, { "@type": "Organization", name: site.name });
  assert.equal(article.datePublished, undefined);
  assert.equal(article.dateModified, undefined);
});

test("Article carries only supplied author, dates and cover; empty listings stay valid", () => {
  const article = schema(
    buildSeoHead(site, {
      ...page,
      kind: "article",
      article: {
        headline: "Story",
        author: "Writer",
        datePublished: "2026-01-01",
        dateModified: "2026-02-01T12:00:00Z",
      },
    }),
    "Article",
  );
  assert.equal(article.headline, "Story");
  assert.deepEqual(article.author, { "@type": "Person", name: "Writer" });
  assert.equal(article.datePublished, "2026-01-01");
  assert.equal(article.dateModified, "2026-02-01T12:00:00Z");
  assert.equal(article.image, "https://example.test/a.webp");
  const empty = schema(
    buildSeoHead(site, { ...page, kind: "collection", items: [] }),
    "CollectionPage",
  );
  assert.deepEqual(empty.mainEntity.itemListElement, []);
  assert.equal(empty.mainEntity.numberOfItems, 0);
});

test("article author metadata overrides the root brand only when an author is supplied", () => {
  const article = {
    ...page,
    kind: "article",
    article: { headline: "Story", author: "Staff Writer" },
  };
  assert.equal(meta(buildSeoHead(site, article), "author"), "Staff Writer");
  assert.equal(
    meta(buildSeoHead(site, { ...article, article: { headline: "Story" } }), "author"),
    undefined,
  );
  assert.equal(
    meta(buildSeoHead(site, { ...article, article: { headline: "Story", author: "" } }), "author"),
    undefined,
  );
  assert.equal(meta(buildSeoHead(site, page), "author"), undefined);
});

test("optional verification appears once, and building never mutates inputs", () => {
  assert.equal(meta(buildSeoHead(site, page), "google-site-verification"), undefined);
  const original = structuredClone({ site, page });
  const head = buildSeoHead({ ...site, googleSiteVerification: "owner-token" }, page);
  assert.equal(head.meta.filter((value) => value.name === "google-site-verification").length, 1);
  assert.equal(meta(head, "google-site-verification"), "owner-token");
  assert.deepEqual({ site, page }, original);
  schema(head, "Organization").contactPoint.availableLanguage.push("fr");
  assert.deepEqual(site.contactPoint.availableLanguage, ["vi", "en"]);
});
