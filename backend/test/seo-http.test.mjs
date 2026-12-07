import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { request } from "node:http";
import { JSDOM } from "jsdom";
import { renderSeoShell } from "../dist/seo/render.js";
import { buildSeoHead } from "../dist/seo/model.js";
import { createApp } from "../dist/app.js";
import { startServer } from "../dist/server.js";
import { createSeoFixture, localizedSeoSite } from "./helpers/seo.mjs";
import { serve } from "./helpers/http.mjs";

const release = { releaseId: "seo-test", sourceSha: "fixture-sha" };
const retained = [
  '<meta charset="UTF-8">',
  '<meta name="viewport" content="width=device-width > 0">',
  '<link rel="stylesheet" href="/assets/main-hash.css">',
  '<link rel="preconnect" href="https://fonts.googleapis.com">',
  '<link rel="modulepreload" href="/assets/dependency-hash.js">',
  '<script type="module" src="/assets/main-hash.js"></script>',
  '<script>const example = "<title>Keep this string</title></head>";</script>',
  '<style>.example::before { content: "<meta name=description>"; }</style>',
  "<!-- <title>Keep this comment</title> -->",
];
const shell = `<!doctype html><html lang="vi"><head data-shell="unchanged">
${retained.join("\n")}
<TITLE>Old title</TITLE>
<meta CONTENT='Old description' NAME='description'>
<link href="https://old.invalid/" rel="CANONICAL">
<meta property="og:title" content="Old OG">
<meta name="twitter:title" content="Old Twitter">
<meta name="robots" content="index,follow">
<script type="application/ld+json">{"old":true}</script>
</head><body class="unchanged"><div id="root"></div><script src="/assets/body-hash.js"></script></body></html>`;
const bodyOf = (html) => html.slice(html.indexOf("<body"));
const documentOf = (html) => new JSDOM(html).window.document;
const endpoint = (base, path) => base + "/api/seo/render?path=" + encodeURIComponent(path);

test("ready English blog heads publish on both raw transports; VI-only and missing/future posts remain safe", async (t) => {
  const f = await createSeoFixture(t, { postCount: 12 });
  const site = localizedSeoSite(f.site, true);
  site.localePublication.readyStaticPaths.en.push("/blog");
  site.localeVariants.en.description = "English site fallback";
  await f.pool.query(
    "UPDATE posts SET title_en='An English story',excerpt_en='',content_en=? WHERE slug='post-011'",
    [JSON.stringify({ format: "html-v1", html: "<p>English story.</p>" })],
  );
  await f.pool.query("UPDATE posts SET publish_at='2099-01-01' WHERE slug='post-010'");
  const base = await serve(t, createApp(release, appOptions(f, { seo: { shell, site } })));
  for (const [path, status, canonical, english] of [
    ["/en/blog", 200, "/en/blog", true],
    ["/en/blog?page=2", 200, "/en/blog?page=2", true],
    ["/en/blog/post-011", 200, "/en/blog/post-011", true],
    ["/en/blog/post-000", 200, "/blog/post-000", false],
    ["/en/blog/missing", 404, "/en/blog/missing", false],
    ["/en/blog/post-010", 404, "/en/blog/post-010", false],
  ])
    for (const target of [path, endpoint("", path)]) {
      const get = await rawRequest(base, target);
      assert.equal(get.status, status, target);
      const doc = documentOf(get.body);
      assert.equal(doc.documentElement.lang, "en", target);
      assert.equal(doc.querySelector('link[rel="canonical"]').href, site.origin + canonical);
      assert.equal(doc.querySelectorAll('link[hreflang="en"]').length, english ? 1 : 0);
      assert.equal(
        doc.querySelector('meta[name="robots"]')?.content,
        english ? undefined : "noindex, follow",
      );
      if (english) assert.equal(doc.querySelector('meta[property="og:locale"]').content, "en_US");
      if (path.endsWith("post-011")) {
        assert.equal(
          doc.querySelector('meta[name="description"]').content,
          "English site fallback",
        );
        assert.match(doc.title, /An English story/);
        const article = [...doc.querySelectorAll('script[type="application/ld+json"]')]
          .map((n) => JSON.parse(n.textContent))
          .find((n) => n["@type"] === "Article");
        assert.equal(article.inLanguage, "en");
        assert.equal(article.headline, "An English story");
      }
      const head = await rawRequest(base, target, "HEAD");
      assert.equal(head.status, status);
      assert.equal(head.body, "");
      assert.equal(head.headers["content-length"], get.headers["content-length"]);
    }
  const vi = documentOf((await rawRequest(base, "/blog/post-011")).body);
  assert.equal(vi.querySelector('link[hreflang="en"]').href, site.origin + "/en/blog/post-011");
  assert.match(vi.title, /Post 011/);
});

test("EN blog uses VI site-owned fallback description and share alt on both transports", async (t) => {
  const f = await createSeoFixture(t, { postCount: 12 });
  const site = localizedSeoSite(f.site, true);
  site.description = "VI site fallback";
  site.ogImage = { url: "/share.jpg", alt: "VI share alt" };
  site.localeVariants.en.description = "EN site fallback";
  site.localeVariants.en.ogImage = { url: "/share.jpg", alt: "EN share alt" };
  site.staticPages["/blog"].description = "";
  site.localeVariants.en.staticPages["/blog"].description = "";
  await f.pool.query("UPDATE posts SET excerpt='',seo_description=''");
  const base = await serve(t, createApp(release, appOptions(f, { seo: { shell, site } })));
  for (const path of ["/en/blog", "/en/blog?page=2", "/en/blog/post-000"]) {
    for (const target of [path, endpoint("", path)]) {
      const get = await rawRequest(base, target);
      assert.equal(get.status, 200);
      const doc = documentOf(get.body);
      assert.equal(doc.querySelector('meta[name="description"]').content, "VI site fallback");
      if (!path.includes("post-000"))
        assert.equal(doc.querySelector('meta[property="og:image:alt"]').content, "VI share alt");
      const head = await rawRequest(base, target, "HEAD");
      assert.equal(head.status, get.status);
      assert.equal(head.headers["content-length"], get.headers["content-length"]);
    }
  }
});

test("HTML language rewriting never edits a lang= token inside another attribute", () => {
  for (const attributes of [
    'data-token=\' lang="vi" \' lang="vi"',
    'data-token=" lang=vi "',
    'data-token=" lang=vi " LANG=vi',
  ]) {
    const input = shell.replace('lang="vi"', attributes);
    const before = documentOf(input).documentElement.getAttribute("data-token");
    const doc = documentOf(
      renderSeoShell(input, {
        title: "EN",
        canonical: "https://example.test/en",
        language: "en",
        meta: [],
        jsonLd: [],
      }),
    );
    assert.equal(doc.documentElement.lang, "en");
    assert.equal(doc.documentElement.getAttribute("data-token"), before);
  }
});

test("localized head markup escapes alternates, preserves shell/body and only removes owned stale alternates", () => {
  const head = {
    title: "Localized",
    canonical: "https://example.test/en",
    language: "en",
    meta: [],
    jsonLd: [{ "@type": "WebSite", name: "</script><script>bad</script>" }],
    alternates: [{ hreflang: 'en" bad="', href: 'https://example.test/en?a=1&b="' }],
  };
  const extra =
    '<link rel="alternate" type="application/rss+xml" href="/feed"><link data-seo="ssr" rel="alternate" hreflang="en" href="/stale">';
  const input = shell.replace("</head><body", extra + "</head><body");
  const rendered = renderSeoShell(input, head);
  const doc = documentOf(rendered);
  assert.equal(doc.documentElement.lang, "en");
  assert.equal(bodyOf(rendered), bodyOf(input));
  assert.equal(doc.querySelectorAll("link[hreflang]").length, 1);
  assert.equal(
    doc.querySelector("link[hreflang]").getAttribute("hreflang"),
    head.alternates[0].hreflang,
  );
  assert.equal(doc.querySelector("link[hreflang]").getAttribute("href"), head.alternates[0].href);
  assert.equal(doc.querySelector('link[href="/feed"]').type, "application/rss+xml");
  assert(!rendered.includes("</script><script>bad"));
  for (const text of retained) assert(rendered.includes(text));
  assert.equal(
    documentOf(renderSeoShell(rendered, head)).querySelectorAll("link[hreflang]").length,
    1,
    "rendering replaces managed links rather than duplicating them",
  );
});

test("both transports localize published/withheld heads, unknowns and blog while preserving GET/HEAD parity", async (t) => {
  const f = await createSeoFixture(t, { postCount: 12 });
  await f.pool.query(
    "UPDATE products SET name_en='English product',description_en='English body',seo_title_en='English SEO',seo_description_en='English summary' WHERE slug='p-000'",
  );
  await f.pool.query(
    "UPDATE products SET slug='giấy',seo_title_en='SEO without translated content',seo_description_en='SEO only' WHERE slug='p-001'",
  );
  for (const published of [false, true]) {
    await f.pool.query("UPDATE product_types SET translations='{}'");
    await f.pool.query("UPDATE product_categories SET translations='{}'");
    const site = localizedSeoSite(f.site, published);
    const before = structuredClone(site);
    const base = await serve(t, createApp(release, appOptions(f, { seo: { shell, site } })));
    for (const [path, status, ready, canonical] of [
      ["/en", 200, true, "/en"],
      ["/en/about?utm=1", 200, true, "/en/about"],
      ["/en/products", 200, true, "/en/products"],
      ["/en/products/p-000", 200, true, "/en/products/p-000"],
      ["/en/products/gi%E1%BA%A5y", 200, false, "/en/products/gi%E1%BA%A5y"],
      ["/en/products/paper", 200, false, "/en/products/paper"],
      ["/en/collections/stories", 200, false, "/en/collections/stories"],
      ["/en/blog?page=2&utm=1", 200, false, "/blog?page=2"],
      ["/en/blog/post-000", 200, false, "/blog/post-000"],
      ...["/unknown", "/products/missing", "/collections/missing", "/blog/missing", "/admin"].map(
        (p) => ["/en" + p, 404, false, "/en" + p],
      ),
    ]) {
      const get = await rawRequest(base, path);
      assert.equal(get.status, status, path);
      const doc = documentOf(get.body);
      const blog = path === "/en/blog/post-000" || path.startsWith("/en/blog?");
      assert.equal(doc.documentElement.lang, "en", path);
      assert.equal(doc.querySelector('link[rel="canonical"]').href, site.origin + canonical);
      assert.equal(doc.querySelector('meta[property="og:url"]').content, site.origin + canonical);
      assert.equal(
        doc.querySelector('meta[property="og:locale"]').content,
        blog ? "vi_VN" : "en_US",
      );
      const indexable = ready && published;
      assert.equal(get.headers["x-robots-tag"], indexable ? undefined : "noindex, follow");
      assert.equal(
        doc.querySelector('meta[name="robots"]')?.content,
        indexable ? undefined : "noindex, follow",
      );
      assert.equal(doc.querySelectorAll("link[hreflang]").length, indexable ? 3 : 0);
      if (indexable)
        assert.deepEqual(
          [...doc.querySelectorAll("link[hreflang]")].map((node) => [node.hreflang, node.href]),
          [
            ["vi", site.origin + (canonical.slice(3) || "/")],
            ["en", site.origin + canonical],
            ["x-default", site.origin + (canonical.slice(3) || "/")],
          ],
        );
      assert.equal(bodyOf(get.body), bodyOf(shell));
      for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
        const node = JSON.parse(script.textContent);
        assert.equal(
          node.inLanguage,
          ["WebSite", "WebPage", "Article", "CollectionPage"].includes(node["@type"])
            ? blog
              ? "vi"
              : "en"
            : undefined,
        );
      }
      if (path === "/en/products/p-000") {
        assert.equal(doc.title, "English SEO");
        assert.equal(doc.querySelector('meta[name="description"]').content, "English summary");
        const crumb = [...doc.querySelectorAll('script[type="application/ld+json"]')]
          .map((node) => JSON.parse(node.textContent))
          .find((node) => node["@type"] === "BreadcrumbList");
        assert.deepEqual(
          crumb.itemListElement.map((item) => item.item),
          [
            site.origin + (published ? "/en/products" : "/products"),
            site.origin + "/products/paper",
            site.origin + (published ? "/en/products/p-000" : "/products/p-000"),
          ],
        );
      }
      if (path === "/en/products") {
        const listing = [...doc.querySelectorAll('script[type="application/ld+json"]')]
          .map((node) => JSON.parse(node.textContent))
          .find((node) => node["@type"] === "CollectionPage");
        assert.deepEqual(
          listing.mainEntity.itemListElement.map((item) => item.url),
          [
            site.origin + "/products/gi%E1%BA%A5y",
            site.origin + (published ? "/en/products/p-000" : "/products/p-000"),
          ],
        );
      }
      if (path.startsWith("/en/about"))
        assert.equal(doc.title, site.localeVariants.en.staticPages["/about"].title);
      for (const target of [path, "/api/seo/render?path=" + encodeURIComponent(path)]) {
        for (const method of ["GET", "HEAD"]) {
          const response = await rawRequest(base, target, method);
          assert.equal(response.status, status);
          assert.equal(response.body, method === "HEAD" ? "" : get.body);
          for (const header of [
            "content-type",
            "content-length",
            "cache-control",
            "x-robots-tag",
            "content-security-policy-report-only",
          ])
            assert.equal(response.headers[header], get.headers[header]);
        }
      }
    }
    await f.pool.query("UPDATE product_types SET translations=?", [
      JSON.stringify({
        en: { name: "English paper", plural: "English papers", tagline: "English type intro" },
      }),
    ]);
    await f.pool.query("UPDATE product_categories SET translations=?", [
      JSON.stringify({ en: { name: "English stories", intro: "English collection intro" } }),
    ]);
    for (const [path, title, description] of [
      ["/en/products/paper", "English papers" + site.titleSuffix, "English type intro"],
      ["/en/collections/stories", "English collection English stories", "English collection intro"],
    ]) {
      for (const target of [path, "/api/seo/render?path=" + encodeURIComponent(path)]) {
        const response = await rawRequest(base, target);
        const doc = documentOf(response.body);
        assert.equal(response.status, 200);
        assert.equal(doc.title, title);
        assert.equal(doc.querySelector('meta[name="description"]').content, description);
        assert.equal(response.headers["x-robots-tag"], published ? undefined : "noindex, follow");
        assert.equal(doc.querySelectorAll("link[hreflang]").length, published ? 3 : 0);
      }
    }
    for (const alias of ["/%65n/about", "/e%6e/about"]) {
      const response = await rawRequest(base, alias);
      assert.equal(response.status, 404);
      assert.equal(documentOf(response.body).documentElement.lang, "vi");
    }
    const [viAbout, enAbout] = await Promise.all([
      rawRequest(base, "/about"),
      rawRequest(base, "/en/about"),
    ]);
    assert.equal(documentOf(viAbout.body).title, site.staticPages["/about"].title);
    assert.equal(
      documentOf(enAbout.body).title,
      site.localeVariants.en.staticPages["/about"].title,
    );
    const vi = documentOf((await rawRequest(base, "/products/p-000")).body);
    assert.equal(vi.querySelectorAll("link[hreflang]").length, published ? 3 : 0);
    assert.equal(vi.querySelector('meta[property="og:locale"]').content, "vi_VN");
    assert.deepEqual(site, before);
  }
});

test("published EN outages fail closed without changing the legacy 200 fallback contract", async (t) => {
  const f = await createSeoFixture(t);
  t.mock.method(console, "warn", () => {});
  const site = localizedSeoSite(f.site, true);
  for (const db of [
    undefined,
    {
      query: async () => {
        throw new Error("private SQL detail");
      },
    },
  ]) {
    const base = await serve(t, createApp(release, { db, seo: { shell, site } }));
    for (const path of ["/en/products/p-000", "/en/unknown"]) {
      for (const target of [path, "/api/seo/render?path=" + encodeURIComponent(path)]) {
        const response = await rawRequest(base, target);
        assert.equal(response.status, path === "/en/unknown" ? 404 : 200);
        assert.equal(response.headers["x-robots-tag"], "noindex, follow");
        const doc = documentOf(response.body);
        assert.equal(doc.documentElement.lang, "en");
        assert.equal(doc.querySelector('meta[name="robots"]').content, "noindex, follow");
        assert.equal(doc.querySelectorAll("link[hreflang]").length, 0);
        assert(!response.body.includes("private SQL detail"));
        const head = await rawRequest(base, target, "HEAD");
        assert.equal(head.status, response.status);
        assert.equal(head.body, "");
      }
    }
    if (!db) assert.equal((await rawRequest(base, "/about")).body, shell);
    else {
      const staticPage = await rawRequest(base, "/en/about");
      assert.equal(
        documentOf(staticPage.body).title,
        site.localeVariants.en.staticPages["/about"].title,
      );
      assert.equal(
        staticPage.headers["x-robots-tag"],
        undefined,
        "a file-backed static page does not need a successful DB read",
      );
    }
  }
});

test("partial and legacy locale snapshots cannot publish fallback English metadata", async (t) => {
  const f = await createSeoFixture(t);
  const partial = localizedSeoSite(f.site, true);
  partial.localePublication.readyStaticPaths.en = [];
  partial.localeVariants.en.staticPages["/about"] = { title: " ", description: "" };
  const incomplete = localizedSeoSite(f.site, true);
  delete incomplete.localeVariants.en;
  for (const [site, language, canonical] of [
    [partial, "en", "/en/about"],
    [incomplete, "vi", "/about"],
  ]) {
    const base = await serve(t, createApp(release, appOptions(f, { seo: { shell, site } })));
    for (const target of ["/en/about", "/api/seo/render?path=%2Fen%2Fabout"]) {
      const response = await rawRequest(base, target);
      const doc = documentOf(response.body);
      assert.equal(doc.documentElement.lang, language);
      assert.equal(doc.title, site.staticPages["/about"].title);
      assert.equal(doc.querySelector('link[rel="canonical"]').href, site.origin + canonical);
      assert.equal(response.headers["x-robots-tag"], "noindex, follow");
      assert.equal(doc.querySelectorAll("link[hreflang]").length, 0);
    }
    assert.equal(
      documentOf((await rawRequest(base, "/about")).body).querySelectorAll("link[hreflang]").length,
      0,
    );
  }
});
const appOptions = (f, patch = {}) => ({
  db: f.pool,
  clock: f.clock,
  seo: { shell, site: f.site },
  ...patch,
});

function rawRequest(base, path, method = "GET") {
  return new Promise((resolve, reject) => {
    const req = request(base, { path, method }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("error", reject);
      res.on("end", () =>
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString(),
        }),
      );
    });
    req.on("error", reject);
    req.end();
  });
}

test("LiteSpeed original public URIs render identically to the Apache API transport", async (t) => {
  const f = await createSeoFixture(t, { postCount: 12 });
  await f.pool.query("UPDATE products SET slug=? WHERE slug=?", ["x", "p-000"]);
  await f.pool.query("UPDATE products SET slug=? WHERE slug=?", ["giấy", "p-001"]);
  const base = await serve(t, createApp(release, appOptions(f)));
  for (const [path, status, canonical] of [
    ["/", 200, "/"],
    ["/?path=/missing", 200, "/"],
    ["/products/x?utm=1", 200, "/products/x"],
    ["/blog?page=2", 200, "/blog?page=2"],
    ["/products/gi%E1%BA%A5y?utm=1", 200, "/products/gi%E1%BA%A5y"],
    ["/missing", 404, "/missing"],
    ["/sitemap-unlisted.xml", 404, "/sitemap-unlisted.xml"],
  ]) {
    for (const method of ["GET", "HEAD"]) {
      const actual = await rawRequest(base, path, method);
      const direct = await rawRequest(
        base,
        "/api/seo/render?path=" + encodeURIComponent(path),
        method,
      );
      assert.equal(actual.status, status, path);
      assert.equal(actual.status, direct.status);
      assert.equal(actual.body, direct.body);
      for (const header of [
        "content-type",
        "content-length",
        "cache-control",
        "x-content-type-options",
        "strict-transport-security",
        "referrer-policy",
        "content-security-policy-report-only",
      ])
        assert.equal(actual.headers[header], direct.headers[header], header);
      assert.equal(actual.headers["x-bibi-seo-release"], release.releaseId);
      assert.equal(direct.headers["x-bibi-seo-release"], release.releaseId);
      if (method === "HEAD") assert.equal(actual.body, "");
      else {
        const doc = documentOf(actual.body);
        assert.equal(doc.querySelector('link[rel="canonical"]').href, f.site.origin + canonical);
        assert.equal(bodyOf(actual.body), bodyOf(shell));
        if (status === 404)
          assert.match(doc.querySelector('meta[name="robots"]').content, /noindex/);
      }
    }
  }
});

test("original URI validation preserves escapes and rejects unsafe paths exactly like the API", async (t) => {
  const f = await createSeoFixture(t);
  const base = await serve(t, createApp(release, appOptions(f)));
  for (const [path, status] of [
    ["/products/%zz", 400],
    ["/products/%E0%A4%A", 400],
    ["/products/../about", 404],
    ["/products/%2e%2e/about", 404],
    ["/products/p-000%2fextra", 404],
    ["/products/p-000%5cextra", 404],
    ["/products/%252e%252e", 404],
    ["/products/p-000?utm=50%off", 200],
    ["/blog?page=%zz", 200],
  ]) {
    for (const method of ["GET", "HEAD"]) {
      const actual = await rawRequest(base, path, method);
      const direct = await rawRequest(
        base,
        "/api/seo/render?path=" + encodeURIComponent(path),
        method,
      );
      assert.equal(actual.status, status, path);
      assert.equal(actual.body, direct.body, path);
      assert.equal(actual.headers["x-bibi-seo-release"], release.releaseId);
      if (method === "GET" && status === 404)
        assert.match(
          documentOf(actual.body).querySelector('meta[name="robots"]').content,
          /noindex/,
        );
    }
  }
});

test("public URI fallback is capability-gated, read-only and does not intercept API routes", async (t) => {
  const f = await createSeoFixture(t);
  const base = await serve(t, createApp(release, appOptions(f)));
  const legacy = await serve(t, createApp(release));
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
    const response = await rawRequest(base, "/", method);
    assert.equal(response.status, 405);
    assert.equal(response.headers.allow, "GET, HEAD");
    assert.deepEqual(JSON.parse(response.body), { error: "Method not allowed" });
  }
  for (const path of ["/", "/products/p-000", "/api/seo/render?path=%2F"]) {
    const response = await rawRequest(legacy, path);
    assert.equal(response.status, 404);
    assert.equal(response.headers["x-bibi-seo-release"], undefined);
    assert.deepEqual(JSON.parse(response.body), { error: "Not found" });
  }
  for (const path of [
    "/api",
    "/api/unknown",
    "/API/unknown",
    "/api/seo/unknown",
    "/admin",
    "/admin/products",
    "/api-test",
    "/node-test",
    "/assets/missing.js",
    "/_bibi/index.html",
    "/.well-known/acme-challenge/token",
  ]) {
    const response = await rawRequest(base, path);
    assert.equal(response.status, 404);
    assert.deepEqual(JSON.parse(response.body), { error: "Not found" });
  }
  for (const path of ["/api/health", "/api/version"]) {
    const actual = await rawRequest(base, path);
    const previous = await rawRequest(legacy, path);
    assert.equal(actual.status, 200);
    assert.equal(actual.body, previous.body);
    assert.equal(actual.headers["x-bibi-seo-release"], undefined);
  }
});

test("original public sitemap URIs retain XML rather than falling into HTML rendering", async (t) => {
  const f = await createSeoFixture(t);
  const base = await serve(t, createApp(release, appOptions(f)));
  for (const path of ["/sitemap.xml", "/sitemap-1.xml", "/sitemap-99.xml"]) {
    for (const method of ["GET", "HEAD"]) {
      const actual = await rawRequest(base, path, method);
      const direct = await rawRequest(base, "/api/seo" + path, method);
      assert.equal(actual.status, direct.status);
      assert.equal(actual.body, direct.body);
      assert.equal(actual.headers["content-type"], direct.headers["content-type"]);
      assert.equal(actual.headers["x-bibi-seo-release"], release.releaseId);
      if (actual.status === 200) assert.match(actual.headers["content-type"], /application\/xml/);
    }
  }
});

test("both sitemap transports advertise only head-approved bilingual clusters", async (t) => {
  const f = await createSeoFixture(t);
  await f.pool.query(
    "UPDATE posts SET title_en='English story',content_en=? WHERE slug='post-000'",
    [JSON.stringify({ format: "html-v1", html: "<p>English story body.</p>" })],
  );
  await f.pool.query(
    "UPDATE products SET name_en='English name',description_en='English body' WHERE slug='p-000'",
  );
  await f.pool.query(
    "UPDATE products SET seo_title_en='SEO only',seo_description_en='SEO only' WHERE slug='p-001'",
  );
  await f.pool.query("UPDATE product_types SET translations=?", [
    JSON.stringify({ en: { plural: "English types", tagline: "English intro" } }),
  ]);
  await f.pool.query("UPDATE product_categories SET translations=?", [
    JSON.stringify({ en: { name: "English collection", intro: "English intro" } }),
  ]);
  for (const published of [false, true]) {
    const site = localizedSeoSite(f.site, published);
    site.localePublication.readyStaticPaths.en.push("/blog");
    const base = await serve(t, createApp(release, appOptions(f, { seo: { shell, site } })));
    const original = await rawRequest(base, "/sitemap.xml");
    const direct = await rawRequest(base, "/api/seo/sitemap.xml");
    assert.equal(original.status, 200);
    assert.equal(original.body, direct.body);
    const document = new JSDOM(original.body, { contentType: "application/xml" }).window.document;
    const urls = [...document.querySelectorAll("url")];
    const en = urls.filter((node) =>
      new URL(node.querySelector("loc").textContent).pathname.startsWith("/en"),
    );
    assert.equal(en.length, published ? 10 : 0);
    assert.ok(!en.some((node) => /\/blog\/post-001$/.test(node.querySelector("loc").textContent)));
    assert.ok(!en.some((node) => node.querySelector("loc").textContent.endsWith("/p-001")));
    if (!published) assert.doesNotMatch(original.body, /xmlns:xhtml|xhtml:link/);
    for (const path of [
      "/sitemap.xml",
      "/api/seo/sitemap.xml",
      "/sitemap-1.xml",
      "/api/seo/sitemap-1.xml",
    ]) {
      const get = await rawRequest(base, path);
      const head = await rawRequest(base, path, "HEAD");
      assert.equal(get.body, original.body);
      assert.equal(head.status, 200);
      assert.equal(head.body, "");
      assert.equal(head.headers["content-length"], get.headers["content-length"]);
    }
    for (const entry of urls.filter((node) =>
      /\/(?:en\/)?(?:about|products\/p-000|products\/paper|collections\/stories|blog|blog\/post-000)$/.test(
        new URL(node.querySelector("loc").textContent).pathname,
      ),
    )) {
      const loc = entry.querySelector("loc").textContent;
      const expected = [
        ...entry.getElementsByTagNameNS("http://www.w3.org/1999/xhtml", "link"),
      ].map((link) => ({
        hreflang: link.getAttribute("hreflang"),
        href: link.getAttribute("href"),
      }));
      for (const transport of [new URL(loc).pathname, endpoint("", new URL(loc).pathname)]) {
        const response = await rawRequest(base, transport);
        assert.equal(response.status, 200);
        const head = documentOf(response.body);
        assert.equal(head.querySelector('link[rel="canonical"]').href, loc);
        assert.doesNotMatch(head.querySelector('meta[name="robots"]')?.content ?? "", /noindex/);
        assert.deepEqual(
          [...head.querySelectorAll('link[rel="alternate"][hreflang]')].map((link) => ({
            hreflang: link.hreflang,
            href: link.href,
          })),
          expected,
        );
      }
    }
  }
});

test("original public URIs retain the renderer's no-DB and database-outage shell fallback", async (t) => {
  const f = await createSeoFixture(t);
  t.mock.method(console, "warn", () => {});
  for (const db of [
    undefined,
    {
      query: async () => {
        throw new Error("private database failure");
      },
    },
  ]) {
    const base = await serve(t, createApp(release, appOptions(f, { db })));
    for (const path of ["/products/p-000", "/products/missing"]) {
      for (const method of ["GET", "HEAD"]) {
        const actual = await rawRequest(base, path, method);
        const direct = await rawRequest(
          base,
          "/api/seo/render?path=" + encodeURIComponent(path),
          method,
        );
        assert.equal(actual.status, 200);
        assert.equal(actual.body, method === "GET" ? shell : "");
        assert.equal(actual.body, direct.body);
        assert.equal(actual.headers["x-bibi-seo-release"], release.releaseId);
      }
    }
  }
});

test("SSR article author replaces stale shell author metadata without touching the body", () => {
  const author = 'Staff "Writer" & <Editor>';
  const head = {
    title: "Story",
    canonical: "https://example.test/blog/story",
    meta: [{ name: "author", content: author }],
    jsonLd: [],
  };
  const source = shell.replace("</head><body", '<meta name="author" content="Brand"></head><body');
  const rendered = renderSeoShell(source, head);
  const doc = documentOf(rendered);
  assert.equal(doc.querySelectorAll('meta[name="author"]').length, 1);
  assert.equal(doc.querySelector('meta[name="author"]').content, author);
  assert.equal(doc.querySelector('meta[name="author"]').dataset.seo, "ssr");
  assert.equal(bodyOf(rendered), bodyOf(source));
});

test("missing detail titles retain the client's original route-specific keys", async (t) => {
  const f = await createSeoFixture(t);
  const base = await serve(t, createApp(release, appOptions(f)));
  for (const [path, title] of [
    ["/blog/missing", f.site.messages["blog.notFoundMetaTitle"]],
    ["/products/missing", f.site.notFound.title],
    ["/collections/missing", f.site.notFound.title],
  ]) {
    const response = await fetch(endpoint(base, path));
    assert.equal(response.status, 404);
    assert.equal(documentOf(await response.text()).title, title);
  }
});

test("head-only renderer escapes raw metadata and preserves non-SEO bytes, raw text and body", async () => {
  const site = {
    origin: "https://example.test",
    name: "Example",
    description: "Default",
    locale: "vi",
    imageOverrides: {},
  };
  const attack = '</title><script id="injected">alert(1)</script><title>';
  const head = buildSeoHead(site, {
    kind: "product",
    path: "/products/paper",
    title: attack,
    description: "Quotes \" & < > '",
    breadcrumbs: [],
    product: { name: attack, description: attack, images: [] },
  });
  const before = structuredClone(head);
  const rendered = renderSeoShell(shell, head);
  const doc = documentOf(rendered);
  assert.equal(bodyOf(rendered), bodyOf(shell));
  assert.equal(doc.querySelectorAll("head > title").length, 1);
  assert.equal(doc.title, attack);
  assert.equal(doc.querySelectorAll('meta[name="description"]').length, 1);
  assert.equal(doc.querySelector('meta[name="description"]').content, head.meta[0].content);
  assert.equal(doc.querySelectorAll('link[rel="canonical"]').length, 1);
  assert.equal(doc.querySelector('link[rel="canonical"]').href, head.canonical);
  assert.equal(doc.querySelector("#injected"), null);
  assert.equal(rendered.includes("</script><script"), false);
  for (const text of retained) assert.ok(rendered.includes(text), text);
  for (const node of doc.querySelectorAll(
    'title, link[rel="canonical"], meta[name="description"], script[type="application/ld+json"]',
  ))
    assert.equal(node.dataset.seo, "ssr");
  const schemas = [...doc.querySelectorAll('script[type="application/ld+json"]')].map((node) =>
    JSON.parse(node.textContent),
  );
  assert.equal(schemas.find((item) => item["@type"] === "Product").name, attack);
  assert.equal(
    schemas.some((item) => item.old),
    false,
  );
  assert.deepEqual(head, before);
  assert.equal(
    documentOf(renderSeoShell(rendered, head)).querySelectorAll("head > title").length,
    1,
  );
  const sourceShell = await readFile(new URL("../../cpanel.html", import.meta.url), "utf8");
  assert.equal(bodyOf(renderSeoShell(sourceShell, head)), bodyOf(sourceShell));
  assert.throws(() => renderSeoShell("<body>No head</body>", head), /shell/i);
  const empty = documentOf(
    renderSeoShell(shell, { title: "", canonical: site.origin + "/", meta: [], jsonLd: [] }),
  );
  assert.equal(empty.title, "");
  assert.equal(
    empty.querySelectorAll('script[type="application/ld+json"], meta[name="description"]').length,
    0,
  );
});

test("HTML endpoint works through startServer and GET/HEAD agree with page-compatible headers", async (t) => {
  const f = await createSeoFixture(t);
  const server = await startServer({
    host: "127.0.0.1",
    port: 0,
    release,
    appOptions: appOptions(f),
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const response = await fetch(endpoint(base, "/products/p-000?utm_source=a&page=2"), {
    headers: {
      Host: "attacker.invalid",
      "X-Forwarded-Host": "attacker.invalid",
      "X-Forwarded-Proto": "http",
    },
  });
  assert.equal(response.status, 200);
  const rendered = await response.text();
  assert.equal(bodyOf(rendered), bodyOf(shell));
  const doc = documentOf(rendered);
  assert.equal(doc.querySelector('link[rel="canonical"]').href, f.site.origin + "/products/p-000");
  assert.equal(doc.querySelectorAll('meta[property="og:title"]').length, 1);
  assert.equal(doc.querySelectorAll('meta[name="twitter:title"]').length, 1);
  assert.equal(doc.querySelector('meta[name="robots"]'), null);
  assert.match(response.headers.get("content-type"), /^text\/html; charset=utf-8$/);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  assert.equal(
    response.headers.get("strict-transport-security"),
    "max-age=31536000; includeSubDomains",
  );
  assert.equal(response.headers.get("content-security-policy"), null);
  const htaccess = await readFile(
    new URL("../../ops/frontend.htaccess.template", import.meta.url),
    "utf8",
  );
  assert.equal(
    response.headers.get("content-security-policy-report-only"),
    htaccess.match(/Header set Content-Security-Policy-Report-Only "([^"]+)"/)[1],
  );
  assert.equal(response.headers.get("x-powered-by"), null);
  const head = await fetch(endpoint(base, "/products/p-000"), { method: "HEAD" });
  assert.equal(head.status, response.status);
  assert.equal(await head.text(), "");
  for (const name of [
    "content-type",
    "cache-control",
    "content-length",
    "content-security-policy-report-only",
    "etag",
  ])
    assert.equal(head.headers.get(name), response.headers.get(name), name);
});

test("missing and traversal paths return the marked 404 shell, never builder 500 or outage 200", async (t) => {
  const f = await createSeoFixture(t);
  const base = await serve(t, createApp(release, appOptions(f)));
  for (const path of [
    "/unknown",
    "/products/missing",
    "/products/../secret",
    "/%2e%2e/secret",
    "/products/a%2fb",
    "/products/%00",
  ]) {
    const response = await fetch(endpoint(base, path));
    assert.equal(response.status, 404, path);
    const rendered = await response.text();
    assert.equal(bodyOf(rendered), bodyOf(shell), path);
    const noindex = documentOf(rendered).querySelector('meta[name="robots"]');
    assert.match(noindex.content, /noindex/);
    assert.equal(noindex.dataset.seo, "ssr");
    const head = await fetch(endpoint(base, path), { method: "HEAD" });
    assert.equal(head.status, 404);
    assert.equal(await head.text(), "");
    assert.equal(head.headers.get("content-length"), response.headers.get("content-length"));
  }
});

test("transport-malformed requests are 400; malformed tracking is tolerated; methods are read-only", async (t) => {
  const f = await createSeoFixture(t, { postCount: 12 });
  const base = await serve(t, createApp(release, appOptions(f)));
  for (const path of [
    "https://attacker.invalid/a",
    "//attacker.invalid/a",
    "/products/%zz",
    "/products/%E0%A4%A",
  ]) {
    const response = await fetch(endpoint(base, path));
    assert.equal(response.status, 400, path);
    const head = await fetch(endpoint(base, path), { method: "HEAD" });
    assert.equal(head.status, 400);
    assert.equal(await head.text(), "");
    assert.equal(head.headers.get("content-length"), response.headers.get("content-length"));
  }
  assert.equal((await fetch(base + "/api/seo/render")).status, 400);
  assert.equal((await fetch(base + "/api/seo/render?path=/&path=/blog")).status, 400);
  for (const path of ["/products/p-000?utm_campaign=50%off", "/blog?x=%zz", "/blog?page=%zz"])
    assert.equal((await fetch(endpoint(base, path))).status, 200, path);
  const paginated = await fetch(endpoint(base, "/blog?page=2&x=%zz"));
  assert.equal(
    documentOf(await paginated.text()).querySelector('link[rel="canonical"]').href,
    f.site.origin + "/blog?page=2",
  );
  const post = await fetch(endpoint(base, "/"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("allow"), "GET, HEAD");
  assert.match(post.headers.get("content-type"), /application\/json/);
});

test("HTTP metadata escapes DB strings and encoded Unicode while ignoring arbitrary template filenames", async (t) => {
  const f = await createSeoFixture(t);
  const attack = '</script><script id="injected">alert(1)</script>';
  await f.pool.query(
    "UPDATE products SET slug=?,seo_title=?,seo_description=? WHERE slug='p-000'",
    ["giấy", attack, 'A "quoted" & <description>'],
  );
  const base = await serve(t, createApp(release, appOptions(f)));
  const response = await fetch(
    endpoint(base, "/products/gi%E1%BA%A5y?x=%22%26") + "&template=/etc/passwd",
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  const doc = documentOf(html);
  assert.equal(doc.title, attack);
  assert.equal(doc.querySelector("#injected"), null);
  assert.equal(doc.querySelector('meta[name="description"]').content, 'A "quoted" & <description>');
  assert.equal(
    doc.querySelector('link[rel="canonical"]').href,
    f.site.origin + "/products/gi%E1%BA%A5y",
  );
  assert.equal(bodyOf(html), bodyOf(shell));
});

test("enabled renderer without DB returns the unchanged plain 200 shell for GET and HEAD", async (t) => {
  const f = await createSeoFixture(t);
  const base = await serve(t, createApp(release, appOptions(f, { db: undefined })));
  for (const path of ["/", "/products/p-000", "/unknown"]) {
    const response = await fetch(endpoint(base, path));
    assert.equal(response.status, 200);
    assert.equal(await response.text(), shell);
    const head = await fetch(endpoint(base, path), { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
  }
});

test("SQL failure returns plain shell without noindex or sensitive error details", async (t) => {
  const f = await createSeoFixture(t);
  await f.pool.query("DROP TABLE product_types");
  const warnings = [];
  t.mock.method(console, "warn", (...args) => warnings.push(args));
  const base = await serve(t, createApp(release, appOptions(f)));
  const response = await fetch(endpoint(base, "/products/p-000"));
  assert.equal(response.status, 200);
  assert.equal(await response.text(), shell);
  const head = await fetch(endpoint(base, "/products/p-000"), { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
  assert.equal(head.headers.get("content-length"), response.headers.get("content-length"));
  assert.deepEqual(warnings, [
    ["SEO render unavailable", "db"],
    ["SEO render unavailable", "db"],
  ]);
});

test("resolver queries have a driver deadline and timeout rejection uses the same plain shell fallback", async (t) => {
  const f = await createSeoFixture(t);
  const queries = [];
  const db = {
    async query(options) {
      queries.push(options);
      throw Object.assign(new Error("private SQL token password /private/path"), {
        code: "PROTOCOL_SEQUENCE_TIMEOUT",
      });
    },
  };
  t.mock.method(console, "warn", () => {});
  const base = await serve(t, createApp(release, appOptions(f, { db })));
  const response = await fetch(endpoint(base, "/products"));
  assert.equal(response.status, 200);
  assert.equal(await response.text(), shell);
  assert.equal(queries.length, 1);
  assert.ok(queries[0].timeout > 0 && queries[0].timeout <= 2000);
  assert.match(queries[0].sql, /FROM products/);
});

test(
  "one request deadline returns the plain shell even if query never settles; late results cannot write or start more DB reads",
  { timeout: 10000 },
  async (t) => {
    const f = await createSeoFixture(t);
    const pending = [];
    const warnings = [];
    const db = { query: () => new Promise((resolve) => pending.push(resolve)) };
    t.mock.method(console, "warn", (...args) => warnings.push(args));
    const base = await serve(t, createApp(release, appOptions(f, { db })));
    for (const method of ["GET", "HEAD"]) {
      const started = performance.now();
      const response = await fetch(endpoint(base, "/products/p-000"), {
        method,
        signal: AbortSignal.timeout(3500),
      });
      const html = await response.text();
      assert.equal(response.status, 200);
      assert.equal(html, method === "GET" ? shell : "");
      assert.ok(performance.now() - started < 3000);
    }
    assert.equal(pending.length, 2);
    for (const resolve of pending) resolve([[], []]);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(pending.length, 2);
    assert.deepEqual(warnings, [
      ["SEO render unavailable", "db"],
      ["SEO render unavailable", "db"],
    ]);
    assert.equal((await fetch(base + "/api/version")).status, 200);
  },
);

test("a controlled timeout permanently closes reads before the numeric deadline expires", async (t) => {
  const f = await createSeoFixture(t);
  const pending = [];
  const warnings = [];
  const db = { query: () => new Promise((resolve) => pending.push(resolve)) };
  const app = createApp(release, appOptions(f, { db }));
  let writes = 0;
  const base = await serve(t, (req, res) => {
    const end = res.end;
    res.end = function (...args) {
      writes++;
      return end.apply(this, args);
    };
    app(req, res);
  });
  t.mock.method(console, "warn", (...args) => warnings.push(args));
  t.mock.method(performance, "now", () => 1000);
  const realTimeout = globalThis.setTimeout;
  let ready;
  let expire;
  t.mock.method(globalThis, "setTimeout", (callback, delay, ...args) => {
    if (delay !== 2000) return realTimeout(callback, delay, ...args);
    expire = () => callback(...args);
    ready.resolve();
    return realTimeout(() => {}, 60000).unref();
  });
  for (const method of ["GET", "HEAD"]) {
    ready = Promise.withResolvers();
    const response = fetch(endpoint(base, "/products/p-000"), {
      method,
      signal: AbortSignal.timeout(3500),
    });
    await ready.promise;
    expire();
    const result = await response;
    assert.equal(result.status, 200);
    assert.equal(await result.text(), method === "GET" ? shell : "");
  }
  assert.equal(pending.length, 2);
  assert.equal(writes, 2);
  for (const resolve of pending) resolve([[], []]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(pending.length, 2);
  assert.equal(writes, 2);
  assert.deepEqual(warnings, [
    ["SEO render unavailable", "db"],
    ["SEO render unavailable", "db"],
  ]);
});

test("broken shell fallback has a distinct safe reason; public reads remain query-only", async (t) => {
  const f = await createSeoFixture(t);
  const warnings = [];
  t.mock.method(console, "warn", (...args) => warnings.push(args));
  const base = await serve(
    t,
    createApp(release, appOptions(f, { seo: { site: f.site, shell: "<body>plain</body>" } })),
  );
  const response = await fetch(endpoint(base, "/"));
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "<body>plain</body>");
  assert.deepEqual(warnings, [["SEO render unavailable", "shell"]]);
  const service = await readFile(
    new URL("../src/content/public-service.ts", import.meta.url),
    "utf8",
  );
  assert.match(service, /pool\.query/);
  assert.doesNotMatch(service, /pool\.(?:execute|getConnection)\b/);
});

test("empty DB listings remain 200 and enabled HTML routing does not weaken or replace API JSON", async (t) => {
  const f = await createSeoFixture(t, { productCount: 0, postCount: 0 });
  const base = await serve(t, createApp(release, appOptions(f)));
  const baseline = await serve(t, createApp(release, { db: f.pool, clock: f.clock }));
  for (const path of ["/products", "/blog"]) {
    const response = await fetch(endpoint(base, path));
    assert.equal(response.status, 200);
    const doc = documentOf(await response.text());
    const schemas = [...doc.querySelectorAll('script[type="application/ld+json"]')].map((node) =>
      JSON.parse(node.textContent),
    );
    assert.equal(
      schemas.find((item) => item["@type"] === "CollectionPage").mainEntity.numberOfItems,
      0,
    );
  }
  for (const path of [
    "/api/health",
    "/api/version",
    "/api/not-found",
    "/admin",
    "/assets/missing.js",
  ]) {
    const before = await fetch(baseline + path),
      after = await fetch(base + path);
    assert.equal(after.status, before.status);
    assert.deepEqual(await after.json(), await before.json());
    assert.equal(
      after.headers.get("content-security-policy"),
      before.headers.get("content-security-policy"),
    );
    assert.ok(after.headers.get("content-security-policy"));
  }
  assert.equal((await fetch(endpoint(baseline, "/"))).status, 404);
});
