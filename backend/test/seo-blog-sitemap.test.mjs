import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { JSDOM } from "jsdom";
import { iterateSitemapEntries, buildSitemapDocument } from "../dist/seo/sitemap.js";
import { resolveSeoPage } from "../dist/seo/resolve.js";
import { decideSeoLocale } from "../dist/seo/locale-policy.js";
import { seoRoutes } from "../dist/seo/routes.js";
import { createSeoFixture, localizedSeoSite } from "./helpers/seo.mjs";
import { serve } from "./helpers/http.mjs";

const body = (html = "<p>English story.</p>") => JSON.stringify({ format: "html-v1", html });
const collect = async (pool, site, clock) => {
  const entries = [];
  for await (const entry of iterateSitemapEntries(pool, site, clock)) entries.push(entry);
  return entries;
};
const publication = (site) => {
  const result = localizedSeoSite(site, true);
  result.localePublication.readyStaticPaths.en.push("/blog");
  return result;
};
const englishBlog = (entries) =>
  entries.filter((e) => new URL(e.loc).pathname.startsWith("/en/blog"));

test("ready blog sitemap pairs agree with page heads and preserve VI entries, order and lastmod", async (t) => {
  const f = await createSeoFixture(t, { productCount: 0, postCount: 8 });
  const site = publication(f.site);
  const before = await collect(f.pool, f.site, f.clock);
  await f.pool.query(
    "UPDATE posts SET title_en='English title',content_en=? WHERE slug IN ('post-000','post-003','post-004','post-005')",
    [body()],
  );
  await f.pool.query("UPDATE posts SET slug='giấy & mực' WHERE slug='post-000'");
  await f.pool.query("UPDATE posts SET title_en='Partial title' WHERE slug='post-002'");
  await f.pool.query("UPDATE posts SET status='draft' WHERE slug='post-003'");
  await f.pool.query("UPDATE posts SET publish_at=? WHERE slug='post-004'", [
    new Date(+f.clock.now() + 60000),
  ]);
  await f.pool.query("UPDATE posts SET publish_at=NULL WHERE slug='post-005'");
  await f.pool.query(
    "UPDATE posts SET title_en='Invisible body',content_en=? WHERE slug='post-006'",
    [body("<script>hidden()</script><p>&ensp;&#x034f;</p>")],
  );
  await f.pool.query(
    "UPDATE posts SET title_en='Malformed',content_en='not JSON' WHERE slug='post-007'",
  );
  const vi = await collect(f.pool, f.site, f.clock);
  const entries = await collect(f.pool, site, f.clock);
  const expected = ["/en/blog", "/en/blog/gi%E1%BA%A5y%20%26%20m%E1%BB%B1c", "/en/blog/post-005"];
  assert.deepEqual(
    new Set(englishBlog(entries).map((e) => new URL(e.loc).pathname)),
    new Set(expected),
  );
  assert.deepEqual(
    entries
      .filter((e) => !new URL(e.loc).pathname.startsWith("/en"))
      .map(({ alternates, ...entry }) => entry),
    vi,
  );
  assert.equal(before.length - vi.length, 2, "only draft/future VI posts disappear");
  assert.equal(new Set(entries.map((e) => e.loc)).size, entries.length);
  for (const en of englishBlog(entries)) {
    const path = new URL(en.loc).pathname.slice(3);
    const original = entries.find((e) => e.loc === site.origin + path);
    assert.ok(original);
    assert.equal(entries.indexOf(en), entries.indexOf(original) + 1);
    assert.equal(en.lastmod, original.lastmod);
    assert.deepEqual(en.alternates, [
      { hreflang: "vi", href: original.loc },
      { hreflang: "en", href: en.loc },
      { hreflang: "x-default", href: original.loc },
    ]);
    assert.deepEqual(original.alternates, en.alternates);
    const page = await resolveSeoPage(f.pool, path, site, f.clock, "vi");
    assert.ok(page);
    assert.deepEqual(decideSeoLocale(site, page, "vi").alternates, en.alternates);
  }
  const doc = new JSDOM(buildSitemapDocument(entries), { contentType: "application/xml" });
  try {
    assert.equal(doc.window.document.querySelector("parsererror"), null);
    const urls = [...doc.window.document.querySelectorAll("url")];
    for (const path of expected) {
      const entry = urls.find((e) => e.querySelector("loc").textContent === site.origin + path);
      assert.equal(entry.getElementsByTagNameNS("http://www.w3.org/1999/xhtml", "link").length, 3);
    }
  } finally {
    doc.window.close();
  }
});

test("empty, untranslated, partial and withheld blogs have no EN entries or alternates", async (t) => {
  const f = await createSeoFixture(t, { productCount: 0, postCount: 2 });
  const site = publication(f.site);
  for (const value of ["", body("<p><br></p>"), body("<img data-media-id='not-a-uuid'>"), "[]"]) {
    await f.pool.query("UPDATE posts SET title_en='English title',content_en=?", [value]);
    const entries = await collect(f.pool, site, f.clock);
    assert.deepEqual(englishBlog(entries), []);
    assert.ok(
      entries
        .filter((e) => new URL(e.loc).pathname.startsWith("/blog"))
        .every((e) => !e.alternates),
    );
  }
  await f.pool.query("UPDATE posts SET title_en='\u200b',content_en=?", [body()]);
  assert.deepEqual(englishBlog(await collect(f.pool, site, f.clock)), []);
  await f.pool.query("UPDATE posts SET title_en='Ready',content_en=?", [body()]);
  for (const config of [
    f.site,
    { ...site, localePublication: { ...site.localePublication, indexableLocales: ["vi"] } },
  ])
    assert.deepEqual(englishBlog(await collect(f.pool, config, f.clock)), []);
  const noList = structuredClone(site);
  noList.localePublication.readyStaticPaths.en = [];
  const entries = await collect(f.pool, noList, f.clock);
  assert.ok(!entries.some((e) => e.loc === site.origin + "/en/blog"));
  assert.equal(
    englishBlog(entries).length,
    2,
    "article readiness does not depend on list metadata readiness",
  );
  await f.pool.query("DELETE FROM posts");
  assert.deepEqual(englishBlog(await collect(f.pool, site, f.clock)), []);
});

test("global EN blog readiness scans beyond 500 live posts with bounded keyset reads", async (t) => {
  const f = await createSeoFixture(t, { productCount: 0, postCount: 503 });
  const site = publication(f.site);
  const [ordered] = await f.pool.query("SELECT id,slug FROM posts ORDER BY id");
  const ready = ordered[501];
  await f.pool.query("UPDATE posts SET title_en='Late English story',content_en=? WHERE id=?", [
    body(),
    ready.id,
  ]);
  const reads = [];
  const pool = {
    query(sql, values) {
      reads.push({ sql, values });
      return f.pool.query(sql, values);
    },
  };
  const entries = await collect(pool, site, f.clock);
  assert.deepEqual(
    new Set(englishBlog(entries).map((e) => e.loc)),
    new Set([site.origin + "/en/blog", site.origin + "/en/blog/" + ready.slug]),
  );
  assert.equal(
    reads.length,
    7,
    "two global batches, three catalogue scans and two post batches; no per-post queries",
  );
  for (const read of reads) {
    assert.match(read.sql, /id\s*>\s*\?/);
    assert.doesNotMatch(read.sql, /OFFSET/);
    assert.equal(read.values.at(-1), 500);
  }
});

test("new global-readiness failures fail closed for GET/HEAD without leaking partial XML", async (t) => {
  t.mock.method(console, "warn", () => {});
  const f = await createSeoFixture(t, { productCount: 0, postCount: 1 });
  const site = publication(f.site);
  const app = express();
  const pool = {
    query(options, ...args) {
      const sql = typeof options === "string" ? options : options.sql;
      if (sql.includes("FROM posts p")) throw new Error("private readiness failure");
      return f.pool.query(options, ...args);
    },
  };
  app.use(
    "/api/seo",
    seoRoutes({ pool, site, clock: f.clock, shell: "<head></head><body></body>" }),
  );
  const base = await serve(t, app);
  for (const method of ["GET", "HEAD"]) {
    const result = await fetch(base + "/api/seo/sitemap.xml", { method });
    assert.equal(result.status, 503);
    assert.equal(result.headers.get("cache-control"), "no-store");
    assert.doesNotMatch(await result.text(), /private|<urlset/);
  }
});
