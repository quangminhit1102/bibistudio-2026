import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { request } from "node:http";
import { JSDOM } from "jsdom";
import { renderSeoShell } from "../dist/seo/render.js";
import { buildSeoHead } from "../dist/seo/model.js";
import { createApp } from "../dist/app.js";
import { startServer } from "../dist/server.js";
import { createSeoFixture } from "./helpers/seo.mjs";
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
