import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { buildSeoHead } from "../dist/seo/model.js";
import { renderSeoShell } from "../dist/seo/render.js";
import { assertViIdentity } from "../../tests/fixtures/i18n-seo/head-delta.mjs";

const decide = async (...args) =>
  (await import("../dist/seo/locale-policy.js")).decideSeoLocale(...args);
const site = {
  origin: "https://example.test",
  name: "Example",
  description: "Default",
  locale: "vi",
  titleSuffix: " — Example",
  messages: {},
  staticPages: {},
  imageOverrides: {},
  notFound: { title: "Missing", description: "Missing" },
  foundationLocales: { defaultLocale: "vi", locales: ["vi", "en"] },
  localePublication: {
    indexableLocales: ["vi", "en"],
    readyStaticPaths: {
      vi: ["/", "/products", "/collections", "/about", "/contact", "/blog"],
      en: ["/", "/products", "/collections", "/about", "/contact", "/blog"],
    },
  },
};
const page = {
  kind: "about",
  path: "/about",
  title: "About",
  description: "Our story",
  breadcrumbs: [],
};
const meta = (head, name) => head.meta.find((m) => m.name === name || m.property === name)?.content;

test("explicit locale prefixes cannot disagree with a decision and static kinds cannot borrow dynamic readiness", async () => {
  await assert.rejects(decide(site, { ...page, path: "/en/about" }, "vi"), /locale/i);
  const d = await decide(
    site,
    { ...page, path: "/products/shared", enContentAvailable: true },
    "en",
  );
  assert.equal(d.indexable, false);
  assert.deepEqual(d.alternates, []);
  const blog = await decide(site, { ...page, kind: "article", path: "/en/blog/post" }, "en");
  assert.equal(blog.contentLanguage, "vi");
  assert.equal(blog.ogLocale, "vi_VN");
});

test("published static pairs are reciprocal; /en home has no trailing slash", async () => {
  for (const [path, kind, canonical] of [
    ["/", "home", "/en"],
    ["/en/", "home", "/en"],
    ["/about?utm_source=x#intro", "about", "/en/about"],
    ["/en/products/?page=2", "products", "/en/products"],
  ]) {
    const p = { ...page, path, kind };
    for (const locale of ["vi", "en"]) {
      const d = await decide(
        site,
        { ...p, path: locale === "vi" ? canonical.slice(3) || "/" : path },
        locale,
      );
      assert.equal(d.canonicalPath, locale === "en" ? canonical : canonical.slice(3) || "/");
      assert.equal(d.indexable, true);
      assert.deepEqual(d.alternates, [
        { hreflang: "vi", href: site.origin + (canonical.slice(3) || "/") },
        { hreflang: "en", href: site.origin + canonical },
        { hreflang: "x-default", href: site.origin + (canonical.slice(3) || "/") },
      ]);
    }
  }
});

test("publication and raw evidence must both allow English; effective text cannot substitute", async () => {
  const variants = [
    { ...site, localePublication: { ...site.localePublication, indexableLocales: ["vi"] } },
    { ...site, localePublication: { ...site.localePublication, readyStaticPaths: { en: [] } } },
    { ...site, localePublication: undefined },
    { ...site, foundationLocales: { defaultLocale: "vi", locales: ["vi"] } },
  ];
  for (const s of variants) {
    const vi = await decide(s, page, "vi");
    assert.equal(vi.indexable, true);
    assert.deepEqual(vi.alternates, []);
    if (s.foundationLocales.locales.includes("en")) {
      const en = await decide(s, page, "en");
      assert.equal(en.indexable, false);
      assert.equal(en.canonicalPath, "/en/about");
      assert.deepEqual(en.alternates, []);
      assert.equal(meta(buildSeoHead(s, page, en), "robots"), "noindex, follow");
    } else await assert.rejects(decide(s, page, "en"), /locale/i);
  }
});

test("dynamic readiness is explicit and belongs to the served kind, not fallback product strings", async () => {
  for (const kind of ["product", "productType", "collection"]) {
    for (const evidence of [undefined, false, true]) {
      const p = {
        ...page,
        kind,
        path: kind === "collection" ? "/collections/shared" : "/products/shared",
        enContentAvailable: evidence,
        product: { name: "English", description: "English", images: [] },
      };
      const en = await decide(site, p, "en");
      assert.equal(en.indexable, evidence === true);
      assert.equal(en.alternates.length, evidence === true ? 3 : 0);
    }
  }
});

test("shared encoded slugs normalize without moving deployment basepaths into canonical URLs", async () => {
  const p = {
    ...page,
    kind: "product",
    path: "/en/products/caf%C3%A9%20notes?ref=x",
    enContentAvailable: true,
  };
  assert.equal((await decide(site, p, "en")).canonicalPath, "/en/products/caf%C3%A9%20notes");
  await assert.rejects(decide(site, p, "vi"), /locale/i);
  await assert.rejects(decide(site, { ...p, path: "/studio/en/products/paper" }, "en"), /path/i);
});

test("untranslated English blog copies canonicalize to VI; pagination identity is retained, tracking dropped", async () => {
  for (const [path, kind, canonical] of [
    ["/en/blog?utm_source=x&page=02#top", "blog", "/blog?page=2"],
    ["/blog?page=1", "blog", "/blog"],
    ["/blog?page=2&page=3", "blog", "/blog"],
    ["/en/blog?page=9007199254740992", "blog", "/blog"],
    ["/en/blog/paper?page=2", "article", "/blog/paper"],
  ]) {
    const p = { ...page, path, kind, enContentAvailable: false };
    const en = await decide(site, p, "en");
    assert.equal(en.canonicalPath, canonical);
    assert.equal(en.indexable, false);
    assert.deepEqual(en.alternates, []);
    assert.equal(meta(buildSeoHead(site, p, en), "robots"), "noindex, follow");
    const vi = await decide(site, { ...p, path: canonical }, "vi");
    assert.equal(vi.indexable, true, "VI blogs retain their approved baseline policy");
    assert.deepEqual(vi.alternates, []);
  }
});

test("missing pages never become publishable, including unknown top-level paths", async () => {
  for (const path of [
    "/en/unknown",
    "/en/products/missing",
    "/en/collections/missing",
    "/en/blog/missing",
    "/vi/about",
    "/vi",
  ]) {
    const p = { ...page, kind: "notFound", path, enContentAvailable: true };
    const d = await decide(site, p, path.startsWith("/vi") ? "vi" : "en");
    assert.equal(d.indexable, false);
    assert.deepEqual(d.alternates, []);
    assert.equal(meta(buildSeoHead(site, p, d), "robots"), "noindex, follow");
  }
});

test("empty publication and duplicate legacy locale entries cannot create discovery links", async () => {
  const before = JSON.stringify(site);
  const empty = { ...site, localePublication: { ...site.localePublication, indexableLocales: [] } };
  for (const locale of ["vi", "en"]) {
    const d = await decide(empty, page, locale);
    assert.equal(d.indexable, false);
    assert.deepEqual(d.alternates, []);
  }
  const duplicated = {
    ...site,
    foundationLocales: { defaultLocale: "vi", locales: ["vi", "vi", "en", "en"] },
  };
  const snapshot = JSON.stringify(duplicated);
  const d = await decide(duplicated, page, "en");
  assert.deepEqual(
    d.alternates.map((link) => link.hreflang),
    ["vi", "en", "x-default"],
  );
  assert.equal(JSON.stringify(duplicated), snapshot);
  assert.equal(JSON.stringify(site), before);
});

test("hostile origins, private paths and encoded traversal fail closed", async () => {
  for (const origin of [
    "https://evil.test/base",
    "https://u:p@example.test",
    "http://example.test",
    "https://example.test/?q=x",
  ])
    await assert.rejects(decide({ ...site, origin }, page, "en"));
  for (const path of [
    "//evil.test/about",
    "/en/../about",
    "/en/%2e%2e/about",
    "/products/%252e%252e",
    "/products/a%2fb",
    "/products/a%255cb",
    "/products/%00",
    "/products/%ZZ",
    "/admin",
    "/api/products",
    "/vi/about",
    "/en/about/extra",
  ])
    await assert.rejects(decide(site, { ...page, path }, "en"), /path/i);
  await assert.rejects(decide(site, page, "fr"), /locale/i);
});

test("schema discovery targets require publication as well as raw English readiness", async () => {
  for (const published of [false, true, undefined]) {
    const configured = {
      ...site,
      localePublication:
        published === undefined
          ? undefined
          : { ...site.localePublication, indexableLocales: published ? ["vi", "en"] : ["vi"] },
    };
    const p = {
      ...page,
      kind: "collection",
      path: "/en/collections/paper",
      enContentAvailable: true,
      breadcrumbs: [
        { name: "Home", url: "/" },
        { name: "Collections", url: "/collections" },
        { name: "Paper", url: "/collections/paper", enContentAvailable: true },
      ],
      items: [
        { name: "Ready", url: "/products/ready", enContentAvailable: true },
        { name: "Unready", url: "/products/unready", enContentAvailable: false },
      ],
    };
    const head = buildSeoHead(configured, p, await decide(configured, p, "en"));
    const prefix = published === true ? "/en" : "";
    assert.equal(head.canonical, site.origin + "/en/collections/paper");
    assert.deepEqual(
      head.jsonLd
        .find((node) => node["@type"] === "BreadcrumbList")
        .itemListElement.map((item) => item.item),
      ["/", "/collections", "/collections/paper"].map(
        (path) => site.origin + prefix + (prefix && path === "/" ? "" : path),
      ),
    );
    assert.deepEqual(
      head.jsonLd
        .find((node) => node["@type"] === "CollectionPage")
        .mainEntity.itemListElement.map((item) => item.url),
      [site.origin + prefix + "/products/ready", site.origin + "/products/unready"],
    );
    const empty = { ...p, items: [], breadcrumbs: [] };
    const emptyHead = buildSeoHead(configured, empty, await decide(configured, empty, "en"));
    assert.deepEqual(
      emptyHead.jsonLd.find((node) => node["@type"] === "CollectionPage").mainEntity
        .itemListElement,
      [],
    );
  }
});

test("single-locale non-VI sites stay default-only without English dictionaries", async () => {
  const s = {
    ...site,
    locale: "fr",
    foundationLocales: { defaultLocale: "fr", locales: ["fr"] },
    localePublication: undefined,
  };
  const d = await decide(s, page, "fr");
  assert.equal(d.canonicalPath, "/about");
  assert.equal(d.contentLanguage, "fr");
  assert.equal(d.indexable, true);
  assert.deepEqual(d.alternates, []);
});

test("opt-in VI heads obey the immutable approved-delta validator; omitted decision is unchanged", async () => {
  const baseline = JSON.parse(
    await readFile(
      new URL("../../tests/fixtures/i18n-seo/vi-baseline.json", import.meta.url),
      "utf8",
    ),
  );
  for (const entry of baseline.cases.filter((c) => c.page)) {
    const configured = {
      ...baseline.site,
      foundationLocales: site.foundationLocales,
      localePublication: { ...site.localePublication, indexableLocales: ["vi"] },
    };
    const legacy = buildSeoHead(configured, entry.page);
    assertViIdentity(entry.response, renderSeoShell(baseline.shell, legacy));
    const d = await decide(configured, entry.page, "vi");
    const head = buildSeoHead(configured, entry.page, d);
    assert.equal(meta(head, "og:locale"), "vi_VN");
    for (const node of head.jsonLd)
      assert.equal(
        node.inLanguage,
        ["WebSite", "WebPage", "Article", "CollectionPage"].includes(node["@type"])
          ? "vi"
          : undefined,
      );
    assertViIdentity(entry.response, renderSeoShell(baseline.shell, head));
  }
});
