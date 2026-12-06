import test from "node:test";
import assert from "node:assert/strict";
import { decideSeoLocale } from "../dist/seo/locale-policy.js";
import { buildSeoHead } from "../dist/seo/model.js";
import * as readiness from "../dist/seo/content-readiness.js";
import { renderSeoShell } from "../dist/seo/render.js";
import { assertViIdentity } from "../../tests/fixtures/i18n-seo/head-delta.mjs";

const site = {
  origin: "https://example.test",
  name: "Example",
  description: "Fallback",
  locale: "vi",
  titleSuffix: " — Example",
  messages: {},
  imageOverrides: {},
  staticPages: {},
  notFound: { title: "Missing", description: "Missing" },
  foundationLocales: { defaultLocale: "vi", locales: ["vi", "en"] },
  localePublication: { indexableLocales: ["vi", "en"], readyStaticPaths: { en: ["/blog"] } },
};
const page = (kind, ready = true) => ({
  kind,
  path: kind === "blog" ? "/blog?page=2" : "/blog/story",
  title: "English story",
  description: "English summary",
  breadcrumbs: [],
  enContentAvailable: ready,
});

test("ready VI blog heads use only the exact reciprocal alternate allowance; mutations still fail", () => {
  const shell =
    '<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>Old</title></head><body>Unchanged</body></html>';
  for (const kind of ["blog", "article"]) {
    const p = {
      ...page(kind),
      title: "Tiêu đề",
      description: "Tóm tắt",
      ...(kind === "article" ? { article: { headline: "Tiêu đề" } } : {}),
    };
    const before = renderSeoShell(shell, buildSeoHead(site, p));
    const after = renderSeoShell(shell, buildSeoHead(site, p, decideSeoLocale(site, p, "vi")));
    const alternates = [
      { hreflang: "vi", href: site.origin + p.path },
      { hreflang: "en", href: site.origin + "/en" + p.path },
      { hreflang: "x-default", href: site.origin + p.path },
    ];
    assertViIdentity(before, after, { alternates });
    assert.throws(() => assertViIdentity(before, after));
    for (const mutation of [
      after.replace("Tiêu đề", "Changed title"),
      after.replace("Tóm tắt", "Changed summary"),
      after.replace('content="vi_VN"', 'content="en_US"'),
      after.replace("/en/blog", "/en/other"),
      after.replace('hreflang="en"', 'hreflang="de"'),
      after.replace('rel="alternate"', 'rel="alternate" target="_blank"'),
      after.replace('"@type":"Organization"', '"@type":"Person"'),
      after.replace("Unchanged", "Changed body"),
    ]) {
      assert.notEqual(mutation, after);
      assert.throws(() => assertViIdentity(before, mutation, { alternates }));
    }
  }
});
test("ready blog/article pairs publish reciprocal heads and untranslated mirrors stay Vietnamese", () => {
  for (const kind of ["blog", "article"]) {
    const ready = page(kind),
      fallback = page(kind, false);
    for (const locale of ["vi", "en"]) {
      const decision = decideSeoLocale(site, ready, locale);
      assert.equal(decision.indexable, true);
      assert.equal(decision.canonicalPath, (locale === "en" ? "/en" : "") + ready.path);
      assert.deepEqual(
        decision.alternates.map((a) => a.hreflang),
        ["vi", "en", "x-default"],
      );
    }
    const en = decideSeoLocale(site, fallback, "en");
    assert.equal(en.contentLanguage, "vi");
    assert.equal(en.canonicalPath, fallback.path);
    assert.equal(en.indexable, false);
    assert.deepEqual(en.alternates, []);
    const withheld = {
      ...site,
      localePublication: { ...site.localePublication, indexableLocales: ["vi"] },
    };
    assert.equal(decideSeoLocale(withheld, ready, "en").indexable, false);
    assert.deepEqual(decideSeoLocale(withheld, ready, "vi").alternates, []);
  }
});
test("blog readiness needs raw static metadata and global availability", () => {
  assert.equal(typeof readiness.blogLocaleReady, "function");
  assert.equal(readiness.blogLocaleReady(site.localePublication, "en", true, "vi"), true);
  assert.equal(readiness.blogLocaleReady(site.localePublication, "en", false, "vi"), false);
  const unavailable = {
    ...site,
    localePublication: { ...site.localePublication, readyStaticPaths: { en: [] } },
  };
  assert.equal(readiness.blogLocaleReady(unavailable.localePublication, "en", true, "vi"), false);
  assert.equal(decideSeoLocale(unavailable, page("blog"), "en").indexable, false);
  assert.deepEqual(decideSeoLocale(unavailable, page("blog"), "vi").alternates, []);
});
test("blog readiness uses the configured default locale rather than assuming Vietnamese", () => {
  assert.equal(readiness.blogLocaleReady(undefined, "fr", false, "fr"), true);
  assert.equal(readiness.blogLocaleReady(undefined, "vi", false, "fr"), false);
  assert.equal(readiness.blogLocaleReady(site.localePublication, "en", true, "fr"), true);
});
test("English blog discovery targets localize only ready articles and preserve organization identity", () => {
  const p = {
    ...page("blog"),
    items: [
      { name: "English story", url: "/blog/story", enContentAvailable: true },
      { name: "Bài VI", url: "/blog/vi-only", enContentAvailable: false },
    ],
  };
  const head = buildSeoHead(site, p, decideSeoLocale(site, p, "en"));
  assert.equal(head.language, "en");
  const collection = head.jsonLd.find((n) => n["@type"] === "CollectionPage");
  assert.equal(collection.url, site.origin + "/en/blog?page=2");
  assert.deepEqual(
    collection.mainEntity.itemListElement.map((n) => n.url),
    [site.origin + "/en/blog/story", site.origin + "/blog/vi-only"],
  );
  const article = {
    ...page("article"),
    article: { headline: "English story" },
    breadcrumbs: [
      { name: "Journal", url: "/blog", enContentAvailable: true },
      { name: "English story", url: "/blog/story", enContentAvailable: true },
    ],
  };
  const articleHead = buildSeoHead(site, article, decideSeoLocale(site, article, "en"));
  assert.deepEqual(
    articleHead.jsonLd
      .find((n) => n["@type"] === "BreadcrumbList")
      .itemListElement.map((n) => n.item),
    [site.origin + "/en/blog", site.origin + "/en/blog/story"],
  );
  assert.equal(articleHead.jsonLd.find((n) => n["@type"] === "Article").inLanguage, "en");
  assert.deepEqual(
    articleHead.jsonLd.find((n) => n["@type"] === "Organization"),
    buildSeoHead(site, article, decideSeoLocale(site, article, "vi")).jsonLd.find(
      (n) => n["@type"] === "Organization",
    ),
  );
});
