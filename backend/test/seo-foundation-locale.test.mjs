import test from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { JSDOM } from "jsdom";
import { resolveFoundationPath, withFoundationNoindex } from "../dist/seo/foundation-locale.js";
import { buildSeoHead } from "../dist/seo/model.js";
import { renderSeoShell } from "../dist/seo/render.js";
import { resolveSeoPage } from "../dist/seo/resolve.js";
import { createApp } from "../dist/app.js";
import { createSeoFixture } from "./helpers/seo.mjs";
import { serve } from "./helpers/http.mjs";

const config = { defaultLocale: "vi", locales: ["vi", "en"] };
const shell =
  '<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>Shell</title><meta name="robots" content="index, follow"><link rel="stylesheet" href="/assets/main.css"></head><body><div id="root"></div><script type="module" src="/assets/main.js"></script></body></html>';
const documentOf = (text) => new JSDOM(text).window.document;
const endpoint = (path) => "/api/seo/render?path=" + encodeURIComponent(path);
function http(base, path, method = "GET") {
  return new Promise((resolve, reject) => {
    const req = request(base, { path, method }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () =>
        resolve({
          status: res.statusCode,
          headers: Object.fromEntries(
            Object.entries(res.headers).filter(([key]) => key !== "date"),
          ),
          body: Buffer.concat(chunks).toString(),
        }),
      );
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}

test("foundation path uses decoded complete segments and keeps the untouched query", () => {
  for (const path of ["/", "/products/p-000?x=%zz", "/about", "/blog?page=2&x=%2F"])
    assert.deepEqual(resolveFoundationPath(path, config), { locale: "vi", path, prefixed: false });
  for (const [path, expected] of [
    ["/en", "/"],
    ["/en/", "/"],
    ["/en/products/%70-000?x=%2F#toc", "/products/%70-000?x=%2F#toc"],
  ])
    assert.deepEqual(resolveFoundationPath(path, config), {
      locale: "en",
      path: expected,
      prefixed: true,
    });
  for (const path of [
    "/%65n/about",
    "/e%6e/about",
    "/en/admin",
    "/en/api-test",
    "/en/api",
    "/en/node-test",
    "/en/assets/a.js",
    "/en/unknown",
    "/fr/products",
    "/vi/products",
    "/en/en/products",
    "/en/vi/about",
    "/enough/about",
    "/en/products/a/b",
    "/en//about",
    "/en/%2fadmin",
    "/en%2fadmin",
    "/en/products/a%5cb",
    "/en/products/%252fadmin",
    "/en/%2e%2e/admin",
    "/en/../admin",
    "/en/%00",
    "/en/%zz",
    "/en/%E0%A4%A",
    "//en/about",
    "/en\\about",
  ])
    assert.equal(resolveFoundationPath(path, config), null, path);
  assert.equal(resolveFoundationPath("/en/about", { defaultLocale: "vi", locales: ["vi"] }), null);
  assert.deepEqual(
    resolveFoundationPath("/vi/about", { defaultLocale: "en", locales: ["en", "vi"] }),
    { locale: "vi", path: "/about", prefixed: true },
  );
});

test("temporary noindex is immutable and leaves default/missing models alone", () => {
  const head = {
    title: "Title",
    canonical: "https://example.test/about",
    meta: [
      { name: "robots", content: "index" },
      { property: "og:title", content: "Title" },
    ],
    jsonLd: [],
  };
  const original = structuredClone(head);
  assert.equal(withFoundationNoindex(head, false), head);
  assert.deepEqual(withFoundationNoindex(head, true), {
    ...head,
    meta: [head.meta[1], { name: "robots", content: "noindex, follow" }],
  });
  assert.deepEqual(head, original);
  assert.deepEqual(withFoundationNoindex({ ...head, meta: [] }, true).meta, [
    { name: "robots", content: "noindex, follow" },
  ]);
  assert.deepEqual(
    withFoundationNoindex(withFoundationNoindex(head, true), true),
    withFoundationNoindex(head, true),
  );
});

test("both real SEO transports support guarded EN GET/HEAD and preserve VI bytes and legacy snapshots", async (t) => {
  const f = await createSeoFixture(t, { postCount: 12 });
  const { foundationLocales: unused, ...legacy } = f.site;
  const site = { ...legacy, foundationLocales: config };
  const options = (site) => ({ db: f.pool, clock: f.clock, seo: { shell, site } });
  const base = await serve(t, createApp({ releaseId: "foundation" }, options(site)));
  const old = await serve(t, createApp({ releaseId: "foundation" }, options(legacy)));
  for (const path of [
    "/",
    "/products",
    "/products/paper",
    "/products/p-000",
    "/collections",
    "/collections/stories",
    "/blog",
    "/blog/post-000",
    "/about",
    "/contact",
    "/blog?page=2&x=%zz",
    "/products/missing",
    "/collections/missing",
    "/blog/missing",
    "/unknown",
  ]) {
    for (const method of ["GET", "HEAD"]) {
      const current = await http(base, endpoint(path), method);
      const before = await http(old, endpoint(path), method);
      assert.deepEqual(current, before, `VI ${method} ${path}`);
      if (
        ["/products/missing", "/collections/missing", "/blog/missing", "/unknown"].includes(path)
      ) {
        for (const enPath of ["/en" + path, endpoint("/en" + path)]) {
          const missing = await http(base, enPath, method);
          assert.equal(missing.status, before.status, `legacy parity ${method} ${enPath}`);
          assert.equal(missing.status, 404, `real missing status ${method} ${enPath}`);
        }
        continue;
      }
      const en = "/en" + (path === "/" ? "" : path);
      const actual = await http(base, en, method);
      const api = await http(base, endpoint(en), method);
      assert.equal(actual.status, 200, `${method} ${en}`);
      assert.deepEqual(actual, api, `original URI vs API ${en}`);
      if (method === "HEAD") {
        assert.equal(actual.body, "");
        continue;
      }
      const page = await resolveSeoPage(f.pool, path, legacy, f.clock);
      const expected = renderSeoShell(
        shell,
        withFoundationNoindex(buildSeoHead(legacy, page), true),
      );
      assert.equal(actual.body, expected, en);
      const doc = documentOf(actual.body);
      assert.equal(doc.querySelector('meta[name="robots"]').content, "noindex, follow");
      assert.equal(doc.documentElement.lang, "vi");
      assert.equal(doc.body.outerHTML, documentOf(before.body).body.outerHTML);
    }
  }
  for (const path of [
    "/en/products/missing",
    "/en/collections/missing",
    "/en/blog/missing",
    "/en/admin",
    "/en/admin/login",
    "/en/api-test",
    "/en/api",
    "/en/node-test",
    "/en/en/about",
    "/vi/products",
    "/fr/products",
    "/en/unknown",
    "/en/products/a%2fb",
    "/en/%2e%2e/admin",
  ]) {
    for (const method of ["GET", "HEAD"]) {
      const response = await http(base, path, method);
      const api = await http(base, endpoint(path), method);
      assert.equal(response.status, 404, `${method} ${path}`);
      assert.deepEqual(response, api, path);
      if (method === "GET")
        assert.match(
          documentOf(response.body).querySelector('meta[name="robots"]').content,
          /noindex/,
        );
      else assert.equal(response.body, "");
    }
  }
  for (const path of ["/en/products/%zz", "/en/%E0%A4%A"])
    for (const method of ["GET", "HEAD"]) {
      assert.equal((await http(base, endpoint(path), method)).status, 400);
      assert.equal((await http(base, path, method)).status, 400);
    }
  assert.equal((await http(old, endpoint("/en/about"))).status, 404);
  assert.equal((await http(base, "/en/about", "POST")).status, 405);
  for (const path of ["/sitemap.xml", "/api/seo/sitemap.xml"]) {
    const sitemap = await http(base, path);
    assert.equal(sitemap.status, 200);
    assert.equal(sitemap.body, (await http(old, path)).body);
    assert.doesNotMatch(sitemap.body, /\/en(?:\/|<)|hreflang/);
  }
});

test("EN outage shells stay noindex while VI outage behavior and private-prefix 404s remain intact", async (t) => {
  const f = await createSeoFixture(t);
  const site = { ...f.site, foundationLocales: config };
  t.mock.method(console, "warn", () => {});
  for (const db of [
    undefined,
    {
      query: async () => {
        throw new Error("private SQL detail");
      },
    },
  ]) {
    const base = await serve(t, createApp({ releaseId: "outage" }, { db, seo: { shell, site } }));
    for (const method of ["GET", "HEAD"]) {
      const response = await http(base, "/en/products/p-000", method);
      assert.equal(response.status, 200);
      assert.equal(response.headers["x-robots-tag"], "noindex, follow");
      if (method === "GET") {
        assert.match(
          documentOf(response.body).querySelector('meta[name="robots"]').content,
          /noindex/,
        );
        assert.doesNotMatch(response.body, /private SQL detail/);
      }
      assert.equal((await http(base, "/en/admin", method)).status, 404);
      assert.equal((await http(base, "/en/unknown", method)).status, 404);
      const vi = await http(base, "/products/p-000", method);
      assert.equal(vi.status, 200);
      assert.equal(vi.body, method === "GET" ? shell : "");
    }
  }
});
