import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { JSDOM } from "jsdom";
import {
  iterateSitemapEntries,
  buildSitemapDocument,
  buildSitemapFiles,
} from "../dist/seo/sitemap.js";
import { seoRoutes } from "../dist/seo/routes.js";
import { createSeoFixture, localizedSeoSite } from "./helpers/seo.mjs";
import { serve } from "./helpers/http.mjs";

const collect = async (iterator) => {
  const entries = [];
  for await (const entry of iterator) entries.push(entry);
  return entries;
};
const xml = (value) => new JSDOM(value, { contentType: "application/xml" }).window.document;
const sitemapServer = (t, f, pool = f.pool) => {
  const app = express();
  app.use(
    "/api/seo",
    seoRoutes({ pool, site: f.site, clock: f.clock, shell: "<head></head><body></body>" }),
  );
  return serve(t, app);
};

test("unknown static snapshot paths are skipped rather than cast into page kinds", async (t) => {
  const f = await createSeoFixture(t, { productCount: 0, postCount: 0 });
  f.site.staticPages["/not-a-static-page"] = { title: "Unknown", description: "Unknown" };
  const entries = await collect(
    iterateSitemapEntries({ query: async () => [[]] }, f.site, f.clock),
  );
  assert.equal(entries.length, 6);
  assert.ok(!entries.some((entry) => entry.loc.includes("not-a-static-page")));
});

test("only published raw EN evidence forms reciprocal sitemap pairs; type slugs remain authoritative", async (t) => {
  const f = await createSeoFixture(t, { productCount: 8 });
  const site = localizedSeoSite(f.site, true);
  site.localePublication.readyStaticPaths.en = [
    "/",
    "/products",
    "/collections",
    "/about",
    "/blog",
  ];
  await f.pool.query("UPDATE product_types SET translations=?", [
    JSON.stringify({ en: { name: "EN type", plural: "EN types", tagline: "EN intro" } }),
  ]);
  await f.pool.query("UPDATE product_categories SET translations=?", [
    JSON.stringify({ en: { name: "EN collection", intro: "EN intro" } }),
  ]);
  await f.pool.query(
    "UPDATE products SET name_en='English name',description_en='English body' WHERE slug IN ('p-000','p-005','p-006','p-007')",
  );
  await f.pool.query(
    "UPDATE products SET name_en='Only name',description_en='  ' WHERE slug='p-001'",
  );
  await f.pool.query("UPDATE products SET description_en='Only body' WHERE slug='p-002'");
  await f.pool.query("UPDATE products SET name_en=' ',description_en=' ' WHERE slug='p-003'");
  await f.pool.query(
    "UPDATE products SET seo_title_en='SEO title',seo_description_en='SEO description',short_description_en='Short body' WHERE slug='p-004'",
  );
  await f.pool.query("UPDATE products SET status='draft' WHERE slug='p-005'");
  await f.pool.query("UPDATE products SET slug='giấy & ink' WHERE slug='p-006'");
  await f.pool.query("UPDATE products SET slug='paper' WHERE slug='p-007'");
  await f.pool.query("UPDATE posts SET publish_at=? WHERE slug='post-001'", [
    new Date(+f.clock.now() + 1000),
  ]);
  const date = new Date("2026-02-03T04:05:06Z");
  for (const table of ["product_types", "product_categories", "products", "posts"])
    await f.pool.query(`UPDATE ${table} SET updated_at=?`, [date]);
  const before = structuredClone(site);
  const reads = [];
  const pool = {
    query(sql, parameters) {
      reads.push({ sql, parameters });
      return f.pool.query(sql, parameters);
    },
  };
  const entries = await collect(iterateSitemapEntries(pool, site, f.clock));
  assert.equal(reads.length, 5, "one global blog readiness read plus existing scans, never N+1");
  for (const read of reads) assert.equal(read.parameters.at(-1), 500);
  const english = entries.filter((entry) => new URL(entry.loc).pathname.startsWith("/en"));
  assert.deepEqual(
    new Set(english.map((entry) => new URL(entry.loc).pathname)),
    new Set([
      "/en",
      "/en/products",
      "/en/collections",
      "/en/about",
      "/en/products/paper",
      "/en/collections/stories",
      "/en/products/p-000",
      "/en/products/gi%E1%BA%A5y%20%26%20ink",
    ]),
  );
  assert.equal(new Set(entries.map((entry) => entry.loc)).size, entries.length);
  for (const entry of english) {
    const path = new URL(entry.loc).pathname.slice(3) || "/";
    const vi = entries.find((candidate) => candidate.loc === site.origin + path);
    assert.ok(vi);
    assert.equal(entries.indexOf(entry), entries.indexOf(vi) + 1);
    assert.equal(entry.lastmod, vi.lastmod);
    assert.deepEqual(entry.alternates, [
      { hreflang: "vi", href: vi.loc },
      { hreflang: "en", href: entry.loc },
      { hreflang: "x-default", href: vi.loc },
    ]);
    assert.deepEqual(vi.alternates, entry.alternates);
  }
  assert.ok(entries.some((entry) => entry.loc.endsWith("/blog/post-000")));
  assert.ok(!entries.some((entry) => entry.loc.endsWith("/blog/post-001")));
  assert.ok(!entries.some((entry) => /\/en\/blog/.test(JSON.stringify(entry))));
  assert.deepEqual(site, before);
  for (const withheld of [localizedSeoSite(f.site, false), f.site]) {
    const onlyVi = await collect(iterateSitemapEntries(f.pool, withheld, f.clock));
    assert.ok(
      onlyVi.every(
        (entry) => !new URL(entry.loc).pathname.startsWith("/en") && !entry.alternates?.length,
      ),
    );
    assert.doesNotMatch(buildSitemapDocument(onlyVi), /xmlns:xhtml|xhtml:link/);
  }
  await f.pool.query("UPDATE product_types SET translations=?", [
    JSON.stringify({ en: { name: "Singular is not the title", plural: " ", tagline: "EN intro" } }),
  ]);
  await f.pool.query("UPDATE product_categories SET translations=?", [
    JSON.stringify({ en: { name: "EN collection", intro: " " } }),
  ]);
  const partial = await collect(iterateSitemapEntries(f.pool, site, f.clock));
  assert.ok(
    !partial.some(
      (entry) =>
        entry.loc.endsWith("/en/products/paper") || entry.loc.endsWith("/en/collections/stories"),
    ),
  );
  await f.pool.query("UPDATE product_types SET active=0");
  await f.pool.query("UPDATE product_categories SET active=0");
  const hidden = await collect(iterateSitemapEntries(f.pool, site, f.clock));
  assert.ok(
    hidden.some((entry) => entry.loc.endsWith("/en/products/paper")),
    "the complete product becomes authoritative after the type is hidden",
  );
  assert.ok(!hidden.some((entry) => entry.loc.endsWith("/collections/stories")));
});

test("alternate XML declares its namespace only when needed and escapes language/href values", () => {
  const entry = {
    loc: "https://example.test/giấy?a=1&b=2",
    alternates: [{ hreflang: 'en"<&', href: 'https://example.test/en?a=1&b="<é>' }],
  };
  const document = buildSitemapDocument([entry]);
  const links = xml(document).getElementsByTagNameNS("http://www.w3.org/1999/xhtml", "link");
  assert.equal(links.length, 1);
  assert.equal(links[0].getAttribute("rel"), "alternate");
  assert.equal(links[0].getAttribute("hreflang"), entry.alternates[0].hreflang);
  assert.equal(links[0].getAttribute("href"), entry.alternates[0].href);
  assert.doesNotMatch(
    buildSitemapDocument([{ loc: entry.loc, alternates: [] }]),
    /xmlns:xhtml|xhtml:link/,
  );
  assert.throws(
    () => buildSitemapDocument([{ ...entry, alternates: [{ hreflang: "en", href: "\0" }] }]),
    /Invalid/,
  );
});

test("alternate namespace and UTF-8 link bytes count at the exact 50 MiB boundary", async () => {
  const limit = 50 * 1024 * 1024;
  const entry = {
    loc: "https://example.test/",
    alternates: [{ hreflang: "en", href: "https://example.test/en?é=1&b=2" }],
  };
  const padding = limit - Buffer.byteLength(buildSitemapDocument([entry]));
  entry.loc += "é".repeat(Math.floor(padding / 2)) + "x".repeat(padding % 2);
  assert.equal(Buffer.byteLength(buildSitemapDocument([entry])), limit);
  assert.throws(() => buildSitemapDocument([{ ...entry, loc: entry.loc + "x" }]), /limit/);
  const files = await buildSitemapFiles(
    (async function* () {
      yield entry;
      yield { loc: "https://example.test/next" };
    })(),
    { origin: "https://example.test" },
  );
  assert.equal(files.parts.length, 2);
  assert.equal(Buffer.byteLength(files.parts[0]), limit);
  assert.ok(files.parts[0].includes("xmlns:xhtml"));
  assert.ok(!files.parts[1].includes("xmlns:xhtml"));
  const first = { loc: "https://example.test/plain" };
  const second = {
    loc: "https://example.test/en",
    alternates: [{ hreflang: "vi", href: "https://example.test/" }],
  };
  first.loc += "x".repeat(limit - Buffer.byteLength(buildSitemapDocument([first, second])) + 1);
  const mixed = await buildSitemapFiles(
    (async function* () {
      yield first;
      yield second;
    })(),
    { origin: "https://example.test" },
  );
  assert.equal(mixed.parts.length, 2, "a later namespace must not push a plain shard over the cap");
  assert.ok(!mixed.parts[0].includes("xmlns:xhtml"));
  assert.ok(mixed.parts[1].includes("xmlns:xhtml"));
});

test("bilingual shards retain the exact 50000 URL boundary", async () => {
  async function* entries() {
    for (let index = 0; index < 50001; index++)
      yield {
        loc: "https://example.test/" + index,
        alternates: [{ hreflang: "vi", href: "https://example.test/" + index }],
      };
  }
  const files = await buildSitemapFiles(entries(), { origin: "https://example.test" });
  assert.deepEqual(
    files.parts.map((part) => [...part.matchAll(/<url>/g)].length),
    [50000, 1],
  );
  for (const part of files.parts) assert.ok(part.includes("xmlns:xhtml"));
});

test("raw taxonomy JSON strings/objects qualify; malformed, empty and non-string fields do not", async (t) => {
  const f = await createSeoFixture(t, { productCount: 0, postCount: 0 });
  const pool = {
    async query(sql) {
      const translations = [
        { en: { plural: "EN types", tagline: "EN intro" } },
        JSON.stringify({ en: { plural: "EN types", tagline: "EN intro" } }),
        { en: { name: "EN singular", tagline: "EN intro" } },
        { en: { plural: "EN types", tagline: " " } },
        "not JSON",
        "[]",
        { en: null },
        { en: { plural: 7, tagline: "EN intro" } },
      ];
      return [
        sql.includes("FROM product_types")
          ? translations.map((value, index) => ({
              id: String(index),
              slug: "raw-" + index,
              translations: value,
            }))
          : [],
      ];
    },
  };
  const entries = await collect(
    iterateSitemapEntries(pool, localizedSeoSite(f.site, true), f.clock),
  );
  assert.deepEqual(
    entries
      .filter((entry) => entry.loc.includes("/en/products/"))
      .map((entry) => new URL(entry.loc).pathname),
    ["/en/products/raw-0", "/en/products/raw-1"],
  );
});

test("uncapped keyset enumeration includes 1205 products and 501 due posts exactly once", async (t) => {
  const f = await createSeoFixture(t, { productCount: 1208, postCount: 505 });
  await f.pool.query("UPDATE products SET status='draft' WHERE slug IN ('p-000','p-001','p-002')");
  await f.pool.query("UPDATE posts SET status='draft' WHERE slug IN ('post-000','post-001')");
  await f.pool.query("UPDATE posts SET publish_at=? WHERE slug IN ('post-002','post-003')", [
    new Date(+f.clock.now() + 1000),
  ]);
  await f.pool.query("UPDATE posts SET publish_at=NULL WHERE slug='post-004'");
  await f.pool.query("UPDATE posts SET publish_at=? WHERE slug='post-005'", [f.clock.now()]);
  const modified = new Date("2026-10-01T02:03:04.005Z");
  for (const table of ["products", "posts", "product_types", "product_categories"])
    await f.pool.query(`UPDATE ${table} SET updated_at=?`, [modified]);
  const reads = [];
  const pool = {
    query(sql, values) {
      reads.push({ sql, values });
      return f.pool.query(sql, values);
    },
  };
  const entries = await collect(iterateSitemapEntries(pool, f.site, f.clock));
  const locs = entries.map((entry) => entry.loc);
  assert.equal(locs.filter((loc) => loc.includes("/products/p-")).length, 1205);
  assert.equal(locs.filter((loc) => loc.includes("/blog/post-")).length, 501);
  assert.equal(locs.length, 6 + 1 + 1 + 1205 + 501);
  assert.equal(new Set(locs).size, locs.length);
  const expected = [
    ...Object.keys(f.site.staticPages),
    "/products/paper",
    "/collections/stories",
    ...Array.from({ length: 1208 }, (_, index) => index)
      .filter((index) => index >= 3)
      .map((index) => "/products/p-" + String(index).padStart(3, "0")),
    ...Array.from({ length: 505 }, (_, index) => index)
      .filter((index) => index >= 4)
      .map((index) => "/blog/post-" + String(index).padStart(3, "0")),
  ].map((path) => new URL(path, f.site.origin).href);
  assert.deepEqual(new Set(locs), new Set(expected));
  for (const entry of entries) {
    assert.equal(new URL(entry.loc).origin, f.site.origin);
    assert.equal(
      entry.lastmod,
      Object.keys(f.site.staticPages).includes(new URL(entry.loc).pathname)
        ? undefined
        : modified.toISOString(),
    );
    assert.doesNotMatch(entry.loc, /admin|api-test|bundled-only|\?page=/);
  }
  for (const read of reads) {
    assert.match(read.sql, /id\s*>\s*\?/);
    assert.match(read.sql, /ORDER BY id/);
    assert.doesNotMatch(read.sql, /OFFSET/);
    assert.equal(read.values.at(-1), 500);
  }
  assert.deepEqual(await collect(iterateSitemapEntries(f.pool, f.site, f.clock)), entries);
});

test("active taxonomy wins URL collisions; inactive, unsafe and empty content are handled", async (t) => {
  const f = await createSeoFixture(t);
  await f.pool.query("UPDATE products SET slug='paper' WHERE slug='p-000'");
  await f.pool.query("UPDATE product_types SET updated_at='2026-01-01 00:00:00.000'");
  let entries = await collect(iterateSitemapEntries(f.pool, f.site, f.clock));
  assert.equal(entries.filter((e) => e.loc.endsWith("/products/paper")).length, 1);
  assert.equal(
    entries.find((e) => e.loc.endsWith("/products/paper")).lastmod,
    "2026-01-01T00:00:00.000Z",
  );
  await f.pool.query("UPDATE product_types SET active=0");
  await f.pool.query("UPDATE product_categories SET active=0");
  entries = await collect(iterateSitemapEntries(f.pool, f.site, f.clock));
  assert.ok(entries.some((e) => e.loc.endsWith("/products/paper")));
  assert.ok(!entries.some((e) => e.loc.endsWith("/collections/stories")));
  for (const table of ["products", "posts"])
    await f.pool.query(`UPDATE ${table} SET status='draft'`);
  entries = await collect(iterateSitemapEntries(f.pool, f.site, f.clock));
  assert.deepEqual(
    entries.map((e) => new URL(e.loc).pathname),
    Object.keys(f.site.staticPages),
  );
  const unsafe = {
    query: async (sql) => [
      sql.includes("FROM products")
        ? [
            { id: "1", slug: "..", updated_at: null },
            { id: "2", slug: "a/b", updated_at: "bad-date" },
            { id: "3", slug: "%2f", updated_at: null },
            { id: "4", slug: "safe & sound", updated_at: "bad-date" },
            { id: "5", slug: "\0", updated_at: null },
          ]
        : [],
    ],
  };
  entries = await collect(iterateSitemapEntries(unsafe, f.site, f.clock));
  assert.equal(entries.length, 7);
  assert.deepEqual(entries.at(-1), { loc: f.site.origin + "/products/safe%20%26%20sound" });
});

test("XML escapes values, keeps truthful dates and rejects oversized documents", () => {
  const document = buildSitemapDocument([
    { loc: 'https://example.test/?a=1&b=<"x">\'', lastmod: "2026-01-02T03:04:05.006Z" },
    { loc: "https://example.test/empty" },
  ]);
  assert.match(document, /&amp;|&lt;|&quot;|&apos;/);
  const doc = xml(document);
  assert.equal(doc.querySelectorAll("url").length, 2);
  assert.equal(doc.querySelector("loc").textContent, 'https://example.test/?a=1&b=<"x">\'');
  assert.equal(doc.querySelectorAll("lastmod").length, 1);
  assert.equal(xml(buildSitemapDocument([])).querySelectorAll("url").length, 0);
  assert.throws(() => buildSitemapDocument([{ loc: "\0" }]), /Invalid/);
  assert.doesNotMatch(
    buildSitemapDocument([{ loc: "https://example.test/", lastmod: "unknown" }]),
    /<lastmod>/,
  );
  assert.throws(
    () =>
      buildSitemapDocument(Array.from({ length: 50001 }, () => ({ loc: "https://example.test/" }))),
    /limit/i,
  );
  assert.throws(() => buildSitemapDocument([{ loc: "x".repeat(50 * 1024 * 1024) }]), /limit/i);
});

test("50001-entry fake iterators partition by URL count and UTF-8 XML bytes without truncation", async () => {
  const empty = await buildSitemapFiles((async function* () {})(), {
    origin: "https://example.test",
  });
  assert.deepEqual(empty, { root: buildSitemapDocument([]), parts: [buildSitemapDocument([])] });
  for (const padding of ["", "é".repeat(550)]) {
    async function* entries() {
      for (let index = 0; index < 50001; index++)
        yield { loc: "https://example.test/p-" + index + padding };
    }
    const files = await buildSitemapFiles(entries(), { origin: "https://example.test" });
    assert.match(files.root, /<sitemapindex/);
    assert.equal(files.parts.length, 2);
    let count = 0;
    for (const part of files.parts) {
      const urls = [...part.matchAll(/<url>/g)].length;
      assert.ok(urls <= 50000);
      assert.ok(Buffer.byteLength(part) <= 50 * 1024 * 1024);
      count += urls;
    }
    assert.equal(count, 50001);
    const index = xml(files.root);
    assert.deepEqual(
      [...index.querySelectorAll("loc")].map((n) => n.textContent),
      ["https://example.test/sitemap-1.xml", "https://example.test/sitemap-2.xml"],
    );
    assert.ok(files.parts[0].includes("/p-0"));
    assert.ok(files.parts[1].includes("/p-50000"));
  }
});

test("parallel index/part requests share one generation; 60s expiry, outage, HEAD and invalid parts", async (t) => {
  t.mock.method(console, "warn", () => {});
  const f = await createSeoFixture(t);
  f.site = localizedSeoSite(f.site, true);
  await f.pool.query(
    "UPDATE products SET name_en='English name',description_en='English body' WHERE slug='p-000'",
  );
  let queries = 0,
    fail = false,
    entered,
    release;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const pool = {
    async query(...args) {
      queries++;
      if (queries === 1) {
        entered();
        await gate;
      }
      const sql = typeof args[0] === "string" ? args[0] : args[0].sql;
      if (fail && sql.includes("FROM products")) throw new Error("private database failure");
      return f.pool.query(...args);
    },
  };
  const base = await sitemapServer(t, f, pool);
  const requests = Promise.all(
    Array.from({ length: 8 }, (_, index) =>
      fetch(base + "/api/seo/" + (index % 2 ? "sitemap-1.xml" : "sitemap.xml")),
    ),
  );
  await started;
  assert.equal(queries, 1);
  release();
  const responses = await requests;
  const documents = await Promise.all(responses.map((r) => r.text()));
  assert.equal(new Set(documents).size, 1);
  assert.ok(documents[0].includes("/en/products/p-000"));
  assert.ok(documents[0].includes("xmlns:xhtml"));
  assert.equal(queries, 4);
  for (const response of responses) {
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /application\/xml/);
    assert.equal(response.headers.get("cache-control"), "public, max-age=60");
  }
  const head = await fetch(base + "/api/seo/sitemap.xml", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
  assert.equal(head.headers.get("content-length"), responses[0].headers.get("content-length"));
  f.clock.advance(59000);
  assert.equal(
    (await fetch(base + "/api/seo/sitemap.xml")).headers.get("cache-control"),
    "public, max-age=1",
  );
  assert.equal(queries, 4);
  for (const part of ["0", "-1", "01", "foo", "9007199254740992", "2"]) {
    const missing = await fetch(base + `/api/seo/sitemap-${part}.xml`);
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get("cache-control"), "no-store");
  }
  fail = true;
  f.clock.advance(1000);
  const outage = await fetch(base + "/api/seo/sitemap.xml");
  assert.equal(outage.status, 503);
  assert.equal(outage.headers.get("cache-control"), "no-store");
  assert.doesNotMatch(await outage.text(), /private|<urlset/);
  const failedHead = await fetch(base + "/api/seo/sitemap-1.xml", { method: "HEAD" });
  assert.equal(failedHead.status, 503);
  assert.equal(await failedHead.text(), "");
  const failedQueries = queries;
  fail = false;
  const earlyRetry = await fetch(base + "/api/seo/sitemap.xml");
  assert.equal(earlyRetry.status, 503);
  assert.equal(earlyRetry.headers.get("cache-control"), "no-store");
  assert.equal(queries, failedQueries);
  f.clock.advance(5000);
  const recovered = await fetch(base + "/api/seo/sitemap.xml");
  assert.equal(recovered.status, 200);
  assert.equal(await recovered.text(), documents[0]);
  const post = await fetch(base + "/api/seo/sitemap.xml", { method: "POST" });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("allow"), "GET, HEAD");
});

test("successful cache expiry refreshes root and parts together with updated content", async (t) => {
  const f = await createSeoFixture(t);
  let reads = 0;
  const pool = {
    query(...args) {
      reads++;
      return f.pool.query(...args);
    },
  };
  const base = await sitemapServer(t, f, pool);
  const initial = await (await fetch(base + "/api/seo/sitemap.xml")).text();
  assert.equal(reads, 4);
  await f.pool.query("UPDATE products SET slug='after-expiry' WHERE slug='p-000'");
  f.clock.advance(59999);
  assert.equal(await (await fetch(base + "/api/seo/sitemap.xml")).text(), initial);
  assert.equal(reads, 4);
  f.clock.advance(1);
  const response = await fetch(base + "/api/seo/sitemap.xml");
  const refreshed = await response.text();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "public, max-age=60");
  assert.match(refreshed, /products\/after-expiry/);
  assert.doesNotMatch(refreshed, /products\/p-000/);
  assert.equal(reads, 8);
  assert.equal(await (await fetch(base + "/api/seo/sitemap-1.xml")).text(), refreshed);
  assert.equal(reads, 8);
});

test("sitemap refresh logs a classified origin error only once during failure backoff", async (t) => {
  const warnings = [];
  t.mock.method(console, "warn", (...args) => warnings.push(args));
  const f = await createSeoFixture(t);
  f.site.origin = "http://invalid-origin.test";
  const base = await sitemapServer(t, f);
  for (let index = 0; index < 2; index++)
    assert.equal((await fetch(base + "/api/seo/sitemap.xml")).status, 503);
  assert.deepEqual(warnings, [["SEO sitemap unavailable", "origin"]]);
});

test("missing DB and never-settling DB queries yield no-store 503, not an empty successful sitemap", async (t) => {
  t.mock.method(console, "warn", () => {});
  const f = await createSeoFixture(t);
  for (const pool of [undefined, { query: () => new Promise(() => {}) }]) {
    const base = await sitemapServer(t, f, pool === undefined ? null : pool);
    const start = performance.now();
    const response = await fetch(base + "/api/seo/sitemap.xml");
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.ok(performance.now() - start < 3500);
  }
});

for (const published of [false, true])
  test(`HTTP sitemap index/parts share a complete large generation; EN publication=${published}`, async (t) => {
    const f = await createSeoFixture(t, { productCount: 0, postCount: 0 });
    if (published) f.site = localizedSeoSite(f.site, true);
    const total = published ? 25001 : 50001;
    let reads = 0;
    const pool = {
      async query(options, values) {
        reads++;
        const sql = typeof options === "string" ? options : options.sql;
        assert.equal(options.timeout, 2000);
        if (!sql.includes("FROM products")) return [[]];
        const cursor = values.at(-2);
        const offset = cursor ? Number(cursor) + 1 : 0;
        return [
          Array.from({ length: Math.max(0, Math.min(500, total - offset)) }, (_, index) => ({
            id: String(offset + index).padStart(6, "0"),
            slug: "large-" + (offset + index),
            updated_at: null,
            name_en: "English name",
            description_en: "English body",
          })),
        ];
      },
    };
    const base = await sitemapServer(t, f, pool);
    // Generation size, not host CPU speed, is under test; deadlines have separate coverage.
    t.mock.method(performance, "now", () => 1000);
    const realTimeout = globalThis.setTimeout;
    t.mock.method(globalThis, "setTimeout", (callback, delay, ...args) =>
      delay === 2000 ? realTimeout(() => {}, 60000).unref() : realTimeout(callback, delay, ...args),
    );
    const response = await fetch(base + "/api/seo/sitemap.xml", {
      headers: { Host: "untrusted.invalid" },
    });
    assert.equal(response.status, 200);
    const index = xml(await response.text());
    assert.equal(index.documentElement.localName, "sitemapindex");
    const queryCount = reads;
    let count = 0;
    for (const node of index.querySelectorAll("loc")) {
      const loc = new URL(node.textContent);
      assert.equal(loc.origin, f.site.origin);
      const part = await fetch(base + "/api/seo" + loc.pathname);
      assert.equal(part.status, 200);
      count += [...(await part.text()).matchAll(/<url>/g)].length;
    }
    assert.equal(count, published ? total * 2 + 11 : total + 6);
    assert.equal(reads, queryCount);
  });
