import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as rich from "../dist/seo/rich-content-readiness.js";
import { postLocaleReady } from "../dist/seo/content-readiness.js";
import { validateEnglishContent } from "../dist/content/english-data.js";
import { buildSeoHead } from "../dist/seo/model.js";
import { decideSeoLocale } from "../dist/seo/locale-policy.js";

test("legacy plain text and legacy JSON do not treat literal less-than signs as HTML tags", () => {
  for (const raw of [
    "x < y\n".repeat(3000),
    JSON.stringify({ type: "doc", content: [{ type: "text", text: "<".repeat(3000) }] }),
    "<b>".repeat(3000),
  ])
    assert.equal(rich.richContentWithinLimits(raw), true);
});

test("post complexity limits reject deep, mismatched, self-closing and wide parser workloads", async () => {
  assert.equal(typeof rich.richHtmlWithinLimits, "function");
  const data = JSON.parse(await readFile("backend/content-translations.en.json", "utf8"));
  for (const html of [
    "<b>".repeat(174762),
    "<table><tr><td>".repeat(37449),
    "<b/>".repeat(100),
    "<b></i>".repeat(100),
    "<p>Text</p>".repeat(1500),
  ]) {
    const start = performance.now();
    assert.equal(rich.richHtmlWithinLimits(html), false);
    const raw = JSON.stringify({ format: "html-v1", html });
    assert.equal(rich.richContentWithinLimits(raw), false);
    assert.equal(postLocaleReady({ title_en: "English", content_en: raw }, "en"), false);
    const changed = structuredClone(data);
    changed.posts[0].fields.contentEn = raw;
    assert.throws(() => validateEnglishContent(changed), /Invalid English content/);
    assert.ok(
      performance.now() - start < 200,
      "Complexity rejection must be linear and pre-parser",
    );
  }
  for (const html of [
    "",
    "<p>VI text</p>",
    "<p>Café</p>",
    "<p>Line<br>Line<img></p>",
    "<table><tbody><tr><td>Text</td></tr></tbody></table>",
  ])
    assert.equal(rich.richHtmlWithinLimits(html), true);
  assert.equal(rich.visibleText("e\u0301"), true);
});
test("all reviewed EN bodies, captured VI bodies and frozen seed fit the generous limits", async () => {
  const reviewed = JSON.parse(await readFile("backend/content-translations.en.json", "utf8"));
  const source = JSON.parse(await readFile("site/content-translations.sources.json", "utf8"));
  const seed = JSON.parse(await readFile("backend/content-seed.json", "utf8"));
  const bodies = [
    ...reviewed.posts.map((p) => p.fields.contentEn),
    ...source.posts.map((p) => p.fields.content),
    ...seed.posts.map((p) => p.content),
  ];
  for (const raw of bodies) assert.equal(rich.richContentWithinLimits(raw), true);
  assert.equal(reviewed.posts.length, 11);
  validateEnglishContent(reviewed);
  const maxTags = Math.max(...bodies.map((raw) => (raw.match(/</g) ?? []).length));
  assert.ok(maxTags < rich.MAX_RICH_CONTENT_TAGS / 4);
  console.log(
    `POST_COMPLEXITY_COMPAT_OK reviewed=${reviewed.posts.length} VI=${source.posts.length} seed=${seed.posts.length}; maxTags=${maxTags}; limits=${rich.MAX_RICH_CONTENT_TAGS} tags/${rich.MAX_RICH_CONTENT_DEPTH} depth`,
  );
});
test("document language follows the requested EN UI while mirror metadata remains Vietnamese", () => {
  const site = {
    origin: "https://example.test",
    name: "Example",
    description: "VI",
    locale: "vi",
    titleSuffix: "",
    messages: {},
    staticPages: {},
    imageOverrides: {},
    notFound: { title: "Missing", description: "Missing" },
    foundationLocales: { defaultLocale: "vi", locales: ["vi", "en"] },
  };
  for (const kind of ["blog", "article"]) {
    const page = {
      kind,
      path: kind === "blog" ? "/blog" : "/blog/story",
      title: "VI",
      description: "VI",
      breadcrumbs: [],
    };
    const decision = decideSeoLocale(site, page, "en");
    const head = buildSeoHead(site, page, decision);
    assert.equal(head.language, "en");
    assert.equal(decision.contentLanguage, "vi");
    assert.equal(head.canonical, site.origin + page.path);
    assert.equal(head.meta.find((m) => m.property === "og:locale").content, "vi_VN");
  }
});
