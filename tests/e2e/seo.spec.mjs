import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { JSDOM } from "jsdom";
import { build } from "vite";
import { buildRelease } from "../../scripts/build.mjs";
import { createAuthFixture } from "../../backend/test/helpers/auth.mjs";
import { seedContent, SYSTEM_AUTHOR_ID } from "../../backend/dist/content/seed.js";
import { migrateContent } from "../../backend/dist/content/schema.js";
import { startSeoArtifactServer } from "./helpers/seo-server.mjs";
import { unoccludedMapPixels } from "../../scripts/seo-evidence.mjs";

test("occlusion probe handles non-interactive painted maps/overlays and restores exact inline styles", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) =>
      route.fulfill({ body: "<html></html>", contentType: "text/html" }),
    );
    await page.setContent(
      '<iframe src="https://www.google.com/maps?q=fixture" style="pointer-events:none;position:fixed;left:0;top:0;width:100px;height:100px;border:0"></iframe><div style="pointer-events:none;position:fixed;left:0;top:0;width:20px;height:20px;z-index:999;background:red"></div>',
    );
    const before = await page
      .locator("iframe,div")
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("style")));
    assert.deepEqual(
      await page.evaluate(unoccludedMapPixels, [
        [5, 5],
        [40, 40],
      ]),
      ["40:40"],
    );
    assert.deepEqual(await page.evaluate(unoccludedMapPixels, []), []);
    assert.deepEqual(
      await page
        .locator("iframe,div")
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("style"))),
      before,
    );
  } finally {
    await browser.close();
  }
});

const baselineConsole = {
  phase: "/",
  message: "Unexpected duplicate view-transition-name: product-sai-gon-map-notebook",
};
const baselinePageError = {
  phase: "/",
  message: "Transition was aborted because of invalid state. Animation start failed",
  stack: "",
};

const sanitizerCases = JSON.parse(
  await readFile(resolve("tests/fixtures/article-sanitizer.json"), "utf8"),
);

async function sanitizerProbe(entry) {
  const result = await build({
    configFile: false,
    envDir: false,
    publicDir: false,
    logLevel: "silent",
    resolve: { alias: { "@": resolve("src") } },
    build: {
      write: false,
      minify: false,
      lib: { entry: resolve(entry), formats: ["es"] },
    },
  });
  return (Array.isArray(result) ? result : [result])
    .flatMap((output) => output.output)
    .find((output) => output.type === "chunk" && output.isEntry).code;
}

function assertBrowserErrors(pageErrors, consoleErrors) {
  if (pageErrors.length || consoleErrors.length) {
    assert.deepEqual(consoleErrors, [baselineConsole]);
    assert.deepEqual(pageErrors, [baselinePageError]);
    return 1;
  }
  return 0;
}

test("baseline transition exception permits only the exact single paired home failure", () => {
  assert.equal(assertBrowserErrors([], []), 0);
  assert.equal(assertBrowserErrors([baselinePageError], [baselineConsole]), 1);
  for (const [pageErrors, consoleErrors] of [
    [[baselinePageError], []],
    [[], [baselineConsole]],
    [[{ ...baselinePageError, message: "Unexpected application failure" }], [baselineConsole]],
    [[baselinePageError], [{ ...baselineConsole, message: baselineConsole.message + "-other" }]],
    [[{ ...baselinePageError, phase: "/products" }], [baselineConsole]],
    [[baselinePageError], [{ ...baselineConsole, phase: "/products" }]],
    [[{ ...baselinePageError, stack: "application.js:1" }], [baselineConsole]],
    [
      [baselinePageError, baselinePageError],
      [baselineConsole, baselineConsole],
    ],
  ])
    assert.throws(() => assertBrowserErrors(pageErrors, consoleErrors));
});

test(
  "built cPanel artifact: SSR/no-JS head, ten public page types, navigation/history and superseded initial loader",
  { timeout: 240000 },
  async () => {
    const cleanup = [];
    let browser, server;
    const artifactDir = process.env.BIBI_SEO_TEST_ARTIFACT ?? (await buildRelease()).bundleDir;
    const f = await createAuthFixture(
      { after: (fn) => cleanup.push(fn) },
      { visitorControls: true },
    );
    try {
      await migrateContent(f.pool, resolve("backend/content-migrations"));
      const seed = JSON.parse(
        await readFile(resolve(artifactDir, "backend/content-seed.json"), "utf8"),
      );
      await seedContent(f.pool, {
        ...seed,
        posts: [
          ...seed.posts,
          ...Array.from({ length: 12 }, (_, index) => ({
            slug: "seo-fixture-" + index,
            title: "Browser post " + index,
            excerpt: "Browser excerpt",
            content: "<p>Browser article</p>",
            publishAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)),
            imageId: "/favicon.svg",
          })),
        ],
      });
      await f.pool.query("UPDATE users SET display_name=? WHERE id=?", [
        "SEO Staff Writer",
        SYSTEM_AUTHOR_ID,
      ]);
      server = await startSeoArtifactServer({
        artifactDir,
        dbEnv: {
          NODE_ENV: "test",
          DB_HOST: f.dbConfig.host,
          DB_PORT: String(f.dbConfig.port),
          DB_NAME: f.dbConfig.database,
          DB_USER: f.dbConfig.user,
          DB_PASSWORD: f.dbConfig.password,
          AUTH_JWT_SECRET: randomBytes(32).toString("hex"),
          ANALYTICS_ID_SECRET: randomBytes(32).toString("hex"),
          AUTH_COOKIE_SECURE: "false",
          AUTH_ALLOWED_ORIGINS: "http://127.0.0.1:1",
        },
      });
      const json = async (path) => (await fetch(server.baseUrl + path)).json();
      const [products, types, collections] = await Promise.all([
        json("/api/public/products"),
        json("/api/public/product-types"),
        json("/api/public/collections"),
      ]);
      const site = JSON.parse(
        await readFile(resolve(artifactDir, "backend/seo-site.json"), "utf8"),
      );
      const sitemap = await fetch(server.baseUrl + "/api/seo/sitemap.xml");
      assert.equal(sitemap.status, 200);
      const sitemapBody = await sitemap.text();
      const publicSitemap = await fetch(server.baseUrl + "/sitemap.xml");
      assert.equal(publicSitemap.status, 200);
      assert.equal(await publicSitemap.text(), sitemapBody);
      const sitemapDocument = new JSDOM(sitemapBody, { contentType: "application/xml" }).window
        .document;
      const advertised = [...sitemapDocument.querySelectorAll("url > loc")].map(
        (node) => node.textContent,
      );
      assert.ok(advertised.length > 6);
      assert.equal(new Set(advertised).size, advertised.length);
      const enPublished = site.localePublication.indexableLocales.includes("en");
      assert.equal(
        advertised.some((loc) => new URL(loc).pathname.startsWith("/en")),
        enPublished,
      );
      assert.equal(/xmlns:xhtml|xhtml:link/.test(sitemapBody), enPublished);
      assert.ok(advertised.every((loc) => !new URL(loc).pathname.startsWith("/en/blog")));
      for (const path of [
        "/about",
        "/products/" + products[0].slug,
        "/products/" + types[0].slug,
        "/collections/" + collections[0].slug,
      ]) {
        assert.ok(advertised.includes(site.origin + path));
        if (enPublished) assert.ok(advertised.includes(site.origin + "/en" + path));
        for (const transport of [path, "/api/seo/render?path=" + encodeURIComponent(path)]) {
          const response = await fetch(server.baseUrl + transport);
          assert.equal(response.status, 200);
          const doc = new JSDOM(await response.text()).window.document;
          assert.equal(doc.querySelector('link[rel="canonical"]').href, site.origin + path);
          assert.doesNotMatch(doc.querySelector('meta[name="robots"]')?.content ?? "", /noindex/);
          assert.deepEqual(
            [...doc.querySelectorAll('link[rel="alternate"][hreflang]')].map(
              (link) => link.hreflang,
            ),
            enPublished ? ["vi", "en", "x-default"] : [],
          );
        }
      }
      const paths = [
        "/",
        "/products",
        "/products/" + types[0].slug,
        "/products/" + products[0].slug,
        "/collections",
        "/collections/" + collections[0].slug,
        "/blog",
        "/blog/seo-fixture-0",
        "/about",
        "/contact",
        "/blog?page=2",
      ];
      const richPost = seed.posts.find((post) => post.content.includes("data-media-id"));
      assert.ok(richPost, "seed must contain a real rich post with inline media");
      paths.push("/blog/" + richPost.slug);
      browser = await chromium.launch({ headless: true });
      const errors = [];
      const consoleErrors = [];
      const unsupportedSchemeRequests = [];
      const disallowedImageRequests = [];
      let phase = "startup";
      const page = await browser.newPage();
      for (const event of ["request", "requestfailed"])
        page.on(event, (request) => {
          const url = request.url();
          if (!/^(https?|data|blob|about):/i.test(url))
            unsupportedSchemeRequests.push({
              event,
              phase,
              url,
              error: request.failure()?.errorText,
            });
          if (
            url.startsWith("https://example.test/remote.png") ||
            url.startsWith("https://evil.test/")
          )
            disallowedImageRequests.push(url);
        });
      page.on("pageerror", (error) =>
        errors.push({ phase, message: error.message, stack: error.stack }),
      );
      page.on("console", (message) => {
        if (message.type() === "error") consoleErrors.push({ phase, message: message.text() });
      });
      const check = async (path) => {
        await page.waitForFunction(
          (url) =>
            document.querySelector('link[rel="canonical"]')?.href === url &&
            !document.querySelector('[data-seo="ssr"]'),
          new URL(path, site.origin).href,
        );
        const result = await page.evaluate(() => ({
          titles: document.querySelectorAll("title").length,
          descriptions: document.querySelectorAll('meta[name="description"]').length,
          canonicals: document.querySelectorAll('link[rel="canonical"]').length,
          schemas: [...document.querySelectorAll('script[type="application/ld+json"]')].map(
            (node) => JSON.parse(node.textContent)["@type"],
          ),
        }));
        assert.equal(result.titles, 1);
        assert.equal(result.descriptions, 1);
        assert.equal(result.canonicals, 1);
        assert.equal(result.schemas.filter((type) => type === "Organization").length, 1);
        assert.equal(new Set(result.schemas).size, result.schemas.length);
        await page.evaluate(async () => {
          await document.activeViewTransition?.finished;
        });
      };
      for (const path of paths) {
        phase = path;
        const raw = await fetch(server.baseUrl + path);
        assert.equal(raw.status, 200, path);
        const rawHtml = await raw.text();
        assert.match(rawHtml, /data-seo="ssr"/);
        if (path.startsWith("/blog/")) {
          assert.match(rawHtml, /name="author" content="SEO Staff Writer"/);
          assert.equal(rawHtml.match(/name="author"/g)?.length, 1);
        }
        await page.goto(server.baseUrl + path, { waitUntil: "domcontentloaded" });
        await check(path);
        if (path.startsWith("/blog/")) {
          assert.equal(await page.locator('head meta[name="author"]').count(), 1);
          assert.equal(
            await page.locator('head meta[name="author"]').getAttribute("content"),
            "SEO Staff Writer",
          );
        }
        if (path === "/blog/" + richPost.slug) {
          const captions = await page.locator("article figcaption").count();
          assert.ok(captions > 0, "the seeded rich article body must render its captions");
          console.log("SANITIZER_RICH_POST_CAPTIONS:", captions);
        }
      }
      phase = "sanitizer fixtures";
      const probeUrl = server.baseUrl + "/__seo-sanitizer-probe.js";
      const probe = await sanitizerProbe("src/lib/content-html.ts");
      await page.route(probeUrl, (route) =>
        route.fulfill({ contentType: "text/javascript", body: probe }),
      );
      const richProbeUrl = server.baseUrl + "/__seo-rich-content-probe.js";
      const richProbe = await sanitizerProbe("src/features/admin/content/rich-content.ts");
      await page.route(richProbeUrl, (route) =>
        route.fulfill({ contentType: "text/javascript", body: richProbe }),
      );
      await page.route("**/api/media/e7c0da17-9dc1-486f-b706-f1e84fb2a67a", (route) =>
        route.fulfill({
          contentType: "image/svg+xml",
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>',
        }),
      );
      const rendered = await page.evaluate(
        async ({ url, richUrl, cases }) => {
          const { renderArticle } = await import(url);
          const { readRichContent, writeRichContent, richContentText, sanitizeRichHtml } =
            await import(richUrl);
          return cases.map((fixture) => {
            const raw =
              typeof fixture.input === "string" ? fixture.input : JSON.stringify(fixture.input);
            const rich = readRichContent(raw);
            return {
              article: renderArticle(raw),
              rich,
              text: richContentText(raw),
              sanitized: sanitizeRichHtml(rich),
              stored: writeRichContent(rich),
              roundTrip: readRichContent(writeRichContent(rich)),
            };
          });
        },
        { url: probeUrl, richUrl: richProbeUrl, cases: sanitizerCases },
      );
      for (const [index, result] of rendered.entries()) {
        const fixture = sanitizerCases[index];
        const { html: expectedHtml, toc: expectedToc } = fixture.article;
        const actual = result.article;
        assert.equal(actual.html, expectedHtml, fixture.name);
        assert.deepEqual(actual.toc, expectedToc, fixture.name);
        assert.equal(result.rich, fixture.rich, fixture.name);
        assert.equal(result.sanitized, fixture.rich, fixture.name);
        assert.equal(result.roundTrip, fixture.rich, fixture.name);
        assert.equal(
          result.stored,
          JSON.stringify({ format: "html-v1", html: fixture.rich }),
          fixture.name,
        );
        assert.equal(result.text, fixture.text, fixture.name);
      }
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      phase = "SPA products";
      await page.locator('a[href="/products"]').first().click();
      await check("/products");
      phase = "SPA about";
      await page.locator('a[href="/about"]').first().click();
      await check("/about");
      phase = "SPA back";
      await page.goBack();
      await check("/products");
      phase = "SPA forward";
      await page.goForward();
      await check("/about");
      let release;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      let started;
      const loading = new Promise((resolve) => {
        started = resolve;
      });
      await page.route("**/api/public/posts", async (route) => {
        started();
        await gate;
        await route.continue().catch(() => {});
      });
      phase = "rapid startup";
      await page.goto(server.baseUrl + "/blog", { waitUntil: "domcontentloaded" });
      await loading;
      await page.goBack({ waitUntil: "domcontentloaded" });
      release();
      await check("/about");
      await page.unroute("**/api/public/posts");
      const positiveConsoleCount = consoleErrors.length;
      phase = "JS 404";
      const jsMissing = await page.goto(server.baseUrl + "/unknown", {
        waitUntil: "domcontentloaded",
      });
      assert.equal(jsMissing.status(), 404);
      await check("/unknown");
      assert.match(await page.locator('meta[name="robots"]').getAttribute("content"), /noindex/);
      const noJs = await browser.newContext({ javaScriptEnabled: false });
      const rawPage = await noJs.newPage();
      await rawPage.goto(server.baseUrl + "/products/" + products[0].slug, {
        waitUntil: "domcontentloaded",
      });
      assert.ok(await rawPage.locator('head [data-seo="ssr"]').count());
      assert.equal(
        await rawPage.locator('link[rel="canonical"]').getAttribute("href"),
        site.origin + "/products/" + products[0].slug,
      );
      await rawPage.goto(server.baseUrl + "/blog/seo-fixture-0", { waitUntil: "domcontentloaded" });
      assert.equal(await rawPage.locator('head meta[name="author"]').count(), 1);
      assert.equal(
        await rawPage.locator('head meta[name="author"]').getAttribute("content"),
        "SEO Staff Writer",
      );
      const missing = await rawPage.goto(server.baseUrl + "/unknown", {
        waitUntil: "domcontentloaded",
      });
      assert.equal(missing.status(), 404);
      assert.match(await rawPage.locator('meta[name="robots"]').getAttribute("content"), /noindex/);
      await noJs.close();
      console.log("SANITIZER_UNSUPPORTED_REQUESTS:", JSON.stringify(unsupportedSchemeRequests));
      assert.equal(unsupportedSchemeRequests.length, 0);
      assert.deepEqual(disallowedImageRequests, []);
      assert.deepEqual(consoleErrors.splice(positiveConsoleCount), [
        {
          phase: "JS 404",
          message: "Failed to load resource: the server responded with a status of 404 (Not Found)",
        },
      ]);
      const baselineExceptions = assertBrowserErrors(errors, consoleErrors);
      console.log("SEO_BROWSER_BASELINE_EXCEPTIONS:", baselineExceptions);
      console.log(
        "SANITIZER_BROWSER_OK: exact baseline HTML/TOC for " +
          sanitizerCases.length +
          " fixtures; zero unsupported-scheme or rejected-image requests; real seeded rich post rendered",
      );
      console.log(
        "SEO_BROWSER_OK: ten public types + blog page 2; one managed head; history/rapid startup; raw/no-JS metadata; zero unexpected browser errors",
      );
    } finally {
      await browser?.close();
      await server?.close();
      for (const fn of cleanup.reverse()) await fn();
    }
  },
);
