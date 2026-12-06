import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright";
import { buildRelease } from "../../scripts/build.mjs";
import { createAuthFixture } from "../../backend/test/helpers/auth.mjs";
import { migrateContent } from "../../backend/dist/content/schema.js";
import { seedContent } from "../../backend/dist/content/seed.js";
import { startSeoArtifactServer } from "./helpers/seo-server.mjs";
import { loadSiteConfig } from "../../scripts/site-html.mjs";
import { readSiteLocales } from "../../scripts/site-locales.mjs";
import { materializeSiteMessages } from "../../src/platform/site-contract.ts";
import { createContentService } from "../../backend/dist/content/service.js";
import { JSDOM } from "jsdom";
import { createHash } from "node:crypto";
import { addI18nLiveFixtures } from "./helpers/i18n-live-fixtures.mjs";
import { settleMotion } from "../../scripts/i18n-visual.mjs";

let acceptanceArtifact;
const humanUserAgent = (browser) =>
  `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${browser.version()} Safari/537.36`;

test(
  "live-only EN display stays independent of readiness across cold SSR and client history",
  { timeout: 180000 },
  async (t) => {
    const artifact = process.env.BIBI_I18N_TEST_ARTIFACT ?? (await buildRelease()).bundleDir;
    acceptanceArtifact = artifact;
    const f = await createAuthFixture(t, { visitorControls: true });
    await migrateContent(f.pool, resolve("backend/content-migrations"));
    const fixture = addI18nLiveFixtures(
      JSON.parse(await readFile(join(artifact, "backend/content-seed.json"), "utf8")),
    );
    await seedContent(f.pool, fixture.seed);
    const site = JSON.parse(await readFile(join(artifact, "backend/seo-site.json"), "utf8"));
    assert.deepEqual(site.localePublication.indexableLocales, ["vi", "en"]);
    const server = await startSeoArtifactServer({
      artifactDir: artifact,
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
    t.after(() => server.close());
    const cases = [
      ...fixture.products.map((p) => ({
        path: "/products/" + encodeURIComponent(p.slug),
        heading: p.nameEn.trim() || p.name,
        titleName: p.nameEn.trim() || site.name,
        body: p.descriptionEn.trim() || p.description,
        ready: p.ready,
      })),
      ...fixture.taxonomies.flatMap(({ key, slug, ready }) => [
        {
          path: "/products/" + slug,
          heading: key === "empty" ? "VI live type empty" : "LIVE Types " + key,
          body: ready ? "LIVE English type story." : "VI live type story " + key,
          ready,
        },
        {
          path: "/collections/" + slug,
          heading: key === "empty" ? "VI live collection empty" : "LIVE Collection " + key,
          body: ready ? "LIVE English collection story." : "VI live collection story " + key,
          ready,
        },
      ]),
    ];
    const checkHead = (document, entry, locale) => {
      assert.equal(document.querySelectorAll("title").length, 1);
      assert.equal(document.querySelectorAll('link[rel="canonical"]').length, 1);
      assert.equal(
        document.querySelector('link[rel="canonical"]').href,
        site.origin + (locale === "en" ? "/en" : "") + entry.path,
      );
      assert.equal(
        document.querySelector('meta[name="robots"]')?.content ?? null,
        locale === "en" && !entry.ready ? "noindex, follow" : null,
      );
      assert.equal(
        document.querySelectorAll('meta[name="robots"]').length,
        locale === "en" && !entry.ready ? 1 : 0,
      );
      assert.equal(
        document.querySelectorAll('link[rel="alternate"][hreflang]').length,
        entry.ready ? 3 : 0,
      );
      if (locale === "en")
        assert.ok(
          document.title.includes(entry.titleName ?? entry.heading),
          document.title + " / " + (entry.titleName ?? entry.heading),
        );
      assert.ok(!document.title.includes("collision product must not win"));
    };
    await Promise.all(
      cases.flatMap((entry) =>
        ["vi", "en"].map(async (locale) => {
          const path = (locale === "en" ? "/en" : "") + entry.path;
          for (const transport of [path, "/api/seo/render?path=" + encodeURIComponent(path)]) {
            const response = await fetch(server.baseUrl + transport);
            assert.equal(response.status, 200, path);
            const document = new JSDOM(await response.text()).window.document;
            checkHead(document, entry, locale);
            const head = await fetch(server.baseUrl + transport, { method: "HEAD" });
            assert.equal(head.status, response.status);
            assert.equal(await head.text(), "");
            assert.equal(head.headers.get("x-robots-tag"), response.headers.get("x-robots-tag"));
          }
        }),
      ),
    );
    const xml = await (await fetch(server.baseUrl + "/sitemap.xml")).text();
    const urls = [
      ...new JSDOM(xml, { contentType: "application/xml" }).window.document.querySelectorAll(
        "url > loc",
      ),
    ].map((n) => n.textContent);
    for (const entry of cases)
      assert.equal(
        urls.filter((loc) => loc === site.origin + "/en" + entry.path).length,
        entry.ready ? 1 : 0,
        entry.path,
      );
    for (const path of [
      "/en/products/i18n-live-missing",
      "/en/collections/i18n-live-missing",
      "/en/about/extra",
    ]) {
      for (const transport of [path, "/api/seo/render?path=" + encodeURIComponent(path)]) {
        const response = await fetch(server.baseUrl + transport);
        assert.equal(response.status, 404, path);
        const doc = new JSDOM(await response.text()).window.document;
        assert.equal(doc.querySelector('meta[name="robots"]').content, "noindex, follow");
        assert.equal(doc.querySelectorAll('link[rel="alternate"][hreflang]').length, 0);
      }
    }
    for (const transport of ["/en/products/%ZZ", "/api/seo/render?path=%2Fen%2Fproducts%2F%25ZZ"]) {
      const response = await fetch(server.baseUrl + transport);
      assert.equal(response.status, 400);
      assert.doesNotMatch(await response.text(), /hreflang=/);
    }
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    for (const javaScriptEnabled of [false, true]) {
      const context = await browser.newContext({
        javaScriptEnabled,
        locale: "vi-VN",
        serviceWorkers: "block",
      });
      try {
        await context.route("**/*", (route) =>
          new URL(route.request().url()).origin === server.baseUrl
            ? route.continue()
            : route.abort(),
        );
        const page = await context.newPage();
        const errors = [];
        let phase = "cold";
        page.on("pageerror", (error) => errors.push({ phase, message: error.message }));
        for (const entry of cases) {
          assert.equal(
            (
              await page.goto(server.baseUrl + "/en" + entry.path, {
                waitUntil: "domcontentloaded",
              })
            ).status(),
            200,
          );
          if (javaScriptEnabled) {
            await page
              .getByRole("heading", { level: 1, name: entry.heading, exact: true })
              .waitFor();
            if (entry.body)
              await page.locator("main").getByText(entry.body, { exact: true }).waitFor();
            await page.waitForFunction(() => !document.querySelector('[data-seo="ssr"]'));
          }
          checkHead(new JSDOM(await page.content()).window.document, entry, "en");
        }
        if (javaScriptEnabled) {
          const partial = cases[1],
            complete = cases[0];
          const navigate = (to) =>
            page.evaluate((to) => window.__TSR_ROUTER__.navigate({ to }), to);
          const settled = async (entry) => {
            await page.waitForURL("**/en" + entry.path);
            await page
              .getByRole("heading", { level: 1, name: entry.heading, exact: true })
              .waitFor();
            await page.waitForFunction(() => window.__TSR_ROUTER__?.state.status === "idle");
            await page.evaluate(
              () =>
                new Promise((resolve) =>
                  requestAnimationFrame(() => requestAnimationFrame(resolve)),
                ),
            );
            await settleMotion(page);
            checkHead(new JSDOM(await page.content()).window.document, entry, "en");
          };
          phase = "history";
          await navigate("/en" + partial.path);
          await settled(partial);
          await navigate("/en" + complete.path);
          await settled(complete);
          await page.goBack();
          await settled(partial);
          await page.goForward();
          await settled(complete);
          phase = "list";
          await page.goto(server.baseUrl + "/en/products", { waitUntil: "networkidle" });
          await page.locator("main input").fill(partial.heading);
          await page.getByRole("link").filter({ hasText: partial.heading }).first().waitFor();
          phase = "unavailable";
          await page.route("**/api/public/products/" + fixture.products[0].slug, (route) =>
            route.fulfill({
              status: 503,
              contentType: "application/json",
              body: '{"error":"test-only unavailable"}',
            }),
          );
          await page.goto(server.baseUrl + "/en" + complete.path, { waitUntil: "networkidle" });
          await page.getByRole("heading", { name: "Product not found", exact: true }).waitFor();
          assert.equal(
            await page.locator('meta[name="robots"]').getAttribute("content"),
            "noindex, follow",
          );
          assert.equal(await page.locator('link[rel="alternate"][hreflang]').count(), 0);
        }
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
    console.log(
      "I18N_LIVE_MATRIX_OK 5 real products + 6 taxonomies; complete/partial/empty/whitespace/Unicode/collision; cold concurrent GET/HEAD both transports; no-JS/hydration; visible fallback; history; missing/error",
    );
  },
);

test(
  "isolated i18n artifacts: dictionaries, links, history, races, retry and blank-site boundary",
  { timeout: 300000 },
  async (t) => {
    const cleanup = [];
    let browser;
    const artifact =
      acceptanceArtifact ?? process.env.BIBI_I18N_TEST_ARTIFACT ?? (await buildRelease()).bundleDir;
    acceptanceArtifact = artifact;
    const fixture = await createAuthFixture(
      { after: (fn) => cleanup.push(fn) },
      { visitorControls: true },
    );
    try {
      await migrateContent(fixture.pool, resolve("backend/content-migrations"));
      const seed = JSON.parse(await readFile(join(artifact, "backend/content-seed.json")));
      await seedContent(fixture.pool, seed);
      const mediaDirectory = await mkdtemp(join(tmpdir(), "bibi-i18n-media-"));
      cleanup.push(() => rm(mediaDirectory, { recursive: true, force: true }));
      const dbEnv = {
        NODE_ENV: "test",
        DB_HOST: fixture.dbConfig.host,
        DB_PORT: String(fixture.dbConfig.port),
        DB_NAME: fixture.dbConfig.database,
        DB_USER: fixture.dbConfig.user,
        DB_PASSWORD: fixture.dbConfig.password,
        AUTH_JWT_SECRET: randomBytes(32).toString("hex"),
        ANALYTICS_ID_SECRET: randomBytes(32).toString("hex"),
        AUTH_COOKIE_SECURE: "false",
        AUTH_ALLOWED_ORIGINS: "http://127.0.0.1:1",
        BIBI_MEDIA_DIR: mediaDirectory,
      };
      const server = await startSeoArtifactServer({ artifactDir: artifact, dbEnv });
      cleanup.push(() => server.close());
      const site = await loadSiteConfig();
      const resources = await readSiteLocales(resolve("site"), site);
      const messages = Object.fromEntries(
        Object.entries(resources).map(([locale, value]) => [
          locale,
          materializeSiteMessages(value, site),
        ]),
      );
      const manifest = JSON.parse(await readFile(join(artifact, "frontend/.vite/manifest.json")));
      const resourcePath = (locale) => "/" + manifest[`site/locales/${locale}.json`].file;
      const localeRequests = (requests) =>
        requests
          .filter((url) => [resourcePath("vi"), resourcePath("en")].includes(new URL(url).pathname))
          .map((url) => (new URL(url).pathname === resourcePath("vi") ? "vi" : "en"));
      browser = await chromium.launch({ headless: true });
      async function pageAt(path, { mobile = false, configure, locale = "vi-VN", userAgent } = {}) {
        const context = await browser.newContext({
          viewport: mobile ? { width: 412, height: 823 } : { width: 1440, height: 1000 },
          serviceWorkers: "block",
          locale,
          userAgent: userAgent ?? humanUserAgent(browser),
        });
        cleanup.push(() => context.close());
        await context.route("**/*", (route) =>
          new URL(route.request().url()).origin === server.baseUrl
            ? route.continue()
            : route.abort(),
        );
        const page = await context.newPage();
        await page.addInitScript(() => {
          let seen = false;
          window.__seoHandoffGap = false;
          const observer = new MutationObserver(() => {
            const ssr = document.querySelector(
              'meta[data-seo="ssr"][name="robots"][content*="noindex"]',
            );
            seen ||= Boolean(ssr);
            if (!seen) return;
            const protectedHead = document.querySelector('meta[name="robots"][content*="noindex"]');
            if (!protectedHead) window.__seoHandoffGap = true;
            if (!ssr && protectedHead) observer.disconnect();
          });
          observer.observe(document, { childList: true, subtree: true });
        });
        page.setDefaultTimeout(30000);
        const requests = [];
        page.on("request", (request) => requests.push(request.url()));
        await configure?.(context, page);
        const response = await page.goto(server.baseUrl + path, { waitUntil: "domcontentloaded" });
        return { page, context, requests, response };
      }
      async function committed(page, locale, path, blogReady = false, canonicalPath = path) {
        const blog = locale === "en" && path.startsWith("/en/blog") && !blogReady;
        await page.waitForFunction(
          (locale) =>
            document.documentElement.lang === locale &&
            window.__TSR_ROUTER__?.state.status === "idle",
          locale,
        );
        await page.locator("header nav a").first().waitFor({ state: "attached" });
        assert.equal(
          (await page.locator("header nav a").first().textContent()).trim(),
          messages[locale]["nav.home"],
        );
        assert.equal(new URL(page.url()).pathname, path);
        const links = await page
          .locator("a[href]")
          .evaluateAll((nodes) =>
            nodes.map((a) => ({ href: a.getAttribute("href"), text: a.textContent.trim() })),
          );
        for (const { href } of links) {
          if (!href.startsWith("/") || href.startsWith("//")) continue;
          const pathname = new URL(href, server.baseUrl).pathname;
          const parts = pathname.split("/").filter(Boolean);
          if (parts[0] === "en") parts.shift();
          if (
            !parts.length ||
            ["products", "collections", "blog", "about", "contact"].includes(parts[0])
          )
            assert.equal(pathname === "/en" || pathname.startsWith("/en/"), locale === "en", href);
          if (["admin", "api-test"].includes(parts[0])) assert(!pathname.startsWith("/en/"), href);
        }
        assert(links.some((link) => link.text === messages[locale]["nav.home"]));
        if (locale === "en") {
          const indexable = site.seo.indexableLocales.includes("en") && !blog;
          await page.waitForFunction(
            (count) =>
              document.querySelectorAll('meta[name="robots"][content="noindex, follow"]').length ===
                count && !document.querySelector('[data-seo="ssr"]'),
            indexable ? 0 : 1,
          );
          await page.waitForFunction(
            (expected) =>
              document.querySelector('link[rel="canonical"]')?.getAttribute("href") === expected,
            site.url + (blog ? canonicalPath.slice(3) : canonicalPath),
          );
          assert.equal(
            await page.locator('meta[property="og:locale"]').getAttribute("content"),
            blog ? "vi_VN" : "en_US",
          );
          assert.equal(
            await page.locator('link[rel="alternate"][hreflang]').count(),
            indexable ? 3 : 0,
          );
          assert.equal(
            await page.evaluate(() => window.__seoHandoffGap),
            false,
            "initial managed handoff never drops noindex",
          );
        }
      }
      const navigate = (page, locale, to = "about") =>
        page.evaluate(
          ({ locale, to }) =>
            window.__TSR_ROUTER__.navigate({ to: `/{-$locale}/${to}`, params: { locale } }),
          { locale, to },
        );

      const human = async (_context, page) => {
        await page.addInitScript(() => {
          Object.defineProperty(navigator, "webdriver", { get: () => false });
          new MutationObserver(() => {
            if (
              location.pathname === "/about" &&
              window.__TSR_ROUTER__ &&
              document.getElementById("root")?.childNodes.length
            )
              sessionStorage.setItem("i18n.viMounted", "yes");
          }).observe(document, { childList: true, subtree: true });
        });
      };
      await t.test(
        "blocked preference storage keeps an English-browser VI visit on VI across reload",
        async () => {
          const state = await pageAt("/about", {
            locale: "en-US",
            configure: async (context, page) => {
              await human(context, page);
              await page.addInitScript(() => {
                Storage.prototype.setItem = () => {
                  throw new Error("test-only blocked storage");
                };
              });
            },
          });
          await committed(state.page, "vi", "/about");
          await state.page.reload();
          await committed(state.page, "vi", "/about");
          assert.equal(
            await state.page.evaluate(() => localStorage.getItem("site.locale.preference")),
            null,
          );
          await state.context.close();
        },
      );
      for (const path of [
        "/products/" + seed.products[0].slug,
        "/products/" + seed.productTypes[0].slug,
        "/collections/" + seed.productCategories[0].slug,
      ]) {
        await t.test("ready catalogue browser visit replaces to /en" + path, async () => {
          const state = await pageAt(path, { locale: "en-US", configure: human });
          await committed(state.page, "en", "/en" + path);
          assert.equal(
            await state.page.evaluate(() => localStorage.getItem("site.locale.preference")),
            "en",
          );
          await state.context.close();
        });
      }
      await t.test("Back after automatic replacement returns to the preceding page", async () => {
        const state = await pageAt("/blog", { locale: "en-US", configure: human });
        await state.page.goto(server.baseUrl + "/about");
        await committed(state.page, "en", "/en/about");
        await state.page.goBack();
        await state.page.waitForURL("**/blog");
        assert.equal(new URL(state.page.url()).pathname, "/blog");
        await state.context.close();
      });
      await t.test(
        "en-US first visit replaces to the ready counterpart before VI mounts, preserves query/hash, and remembers explicit VI",
        async () => {
          const state = await pageAt("/about?campaign=%2F#story", {
            locale: "en-US",
            configure: human,
          });
          const { page } = state;
          await committed(page, "en", "/en/about");
          assert.equal(
            new URL(page.url()).search + new URL(page.url()).hash,
            "?campaign=%2F#story",
          );
          assert.equal(await page.evaluate(() => sessionStorage.getItem("i18n.viMounted")), null);
          assert.deepEqual(localeRequests(state.requests), ["en"]);
          await page
            .getByRole("button", { name: messages.en["language.enShort"], exact: true })
            .click();
          await page
            .getByRole("option", { name: new RegExp(messages.en["language.vietnamese"]) })
            .press("Enter");
          await committed(page, "vi", "/about");
          assert.equal(
            new URL(page.url()).search + new URL(page.url()).hash,
            "?campaign=%2F#story",
          );
          assert.equal(
            await page.evaluate(() => localStorage.getItem("site.locale.preference")),
            "vi",
          );
          await page.reload();
          await committed(page, "vi", "/about");
          await page.goto(server.baseUrl + "/contact");
          await committed(page, "vi", "/contact");
          await state.context.close();
        },
      );
      await t.test(
        "vi-VN stays, direct EN arrival records preference, and webdriver skips detection",
        async () => {
          const viState = await pageAt("/about", { configure: human });
          await committed(viState.page, "vi", "/about");
          assert.equal(
            await viState.page.evaluate(() => localStorage.getItem("site.locale.preference")),
            "vi",
          );
          assert.deepEqual(localeRequests(viState.requests), ["vi"]);
          await viState.context.close();
          const direct = await pageAt("/en/about", { locale: "en-US", configure: human });
          await committed(direct.page, "en", "/en/about");
          assert.equal(
            await direct.page.evaluate(() => localStorage.getItem("site.locale.preference")),
            "en",
          );
          await direct.context.close();
          const automated = await pageAt("/about", { locale: "en-US" });
          await committed(automated.page, "vi", "/about");
          assert.equal(
            await automated.page.evaluate(() => localStorage.getItem("site.locale.preference")),
            null,
          );
          await automated.context.close();
        },
      );
      for (const userAgent of [
        "Googlebot",
        "Bingbot",
        "BingPreview",
        "Google-InspectionTool",
        "AdsBot-Google",
        "Storebot",
        "GoogleOther",
        "Applebot",
        "DuckDuckBot",
        "Baiduspider",
        "YandexBot",
        "crawler",
        "spider",
        "Lighthouse",
        "PageSpeed",
        "Chrome-Lighthouse",
        "facebookexternalhit",
        "Facebot",
        "Twitterbot",
        "Slackbot",
        "Discordbot",
        "TelegramBot",
        "LinkedInBot",
        "Pinterestbot",
        "WhatsApp",
        "Zalo",
      ]) {
        await t.test(`${userAgent} never redirects an English-browser visit`, async () => {
          const state = await pageAt("/about", { locale: "en-US", userAgent, configure: human });
          await committed(state.page, "vi", "/about");
          assert.equal(
            await state.page.evaluate(() => localStorage.getItem("site.locale.preference")),
            null,
          );
          await state.context.close();
        });
      }
      for (const path of [
        "/admin/login",
        "/blog",
        "/blog/5-thoi-quen-viet-tay-de-song-cham-hon",
        "/products/does-not-exist",
      ]) {
        await t.test(`${path} is excluded or unready for automatic detection`, async () => {
          const state = await pageAt(path + "?campaign=%2F#story", {
            locale: "en-US",
            configure: human,
          });
          await state.page.waitForFunction(() => window.__TSR_ROUTER__?.state.status === "idle");
          assert.equal(new URL(state.page.url()).pathname, path);
          assert.equal(
            await state.page.evaluate(() => localStorage.getItem("site.locale.preference")),
            null,
          );
          await state.context.close();
        });
      }
      await t.test(
        "ready blog detection, global readiness and fallback article links preserve locale",
        async () => {
          const slug = seed.posts[0].slug;
          const fallback = seed.posts[1].slug;
          const [before] = await fixture.pool.query(
            "SELECT id,title_en,content_en FROM posts WHERE slug=?",
            [slug],
          );
          await fixture.pool.query("UPDATE posts SET title_en=?,content_en=? WHERE id=?", [
            "Ready browser story",
            JSON.stringify({
              format: "html-v1",
              html: `<h2>English story</h2><p><a href="/blog/${fallback}?a=1&amp;a=2#part">Read Vietnamese story</a></p>`,
            }),
            before[0].id,
          ]);
          try {
            const ready = await pageAt(`/blog/${slug}?a=1&a=2#part`, {
              locale: "en-US",
              configure: human,
            });
            await committed(ready.page, "en", `/en/blog/${slug}`, true);
            await ready.page
              .getByRole("heading", { level: 1, name: "Ready browser story", exact: true })
              .waitFor();
            assert.equal(
              new URL(ready.page.url()).search + new URL(ready.page.url()).hash,
              "?a=1&a=2#part",
            );
            assert.equal(
              await ready.page.evaluate(() => localStorage.getItem("site.locale.preference")),
              "en",
            );
            await ready.context.close();
            const root = await pageAt("/blog?a=1&a=2#list", {
              locale: "en-US",
              configure: async (context, page) => {
                await human(context, page);
                await page.addInitScript(() => {
                  if (location.pathname === "/en/blog")
                    sessionStorage.setItem(
                      "i18n.blogArrival",
                      location.pathname + location.search + location.hash,
                    );
                });
              },
            });
            await committed(root.page, "en", "/en/blog", true);
            assert.equal(
              await root.page.evaluate(() => sessionStorage.getItem("i18n.blogArrival")),
              "/en/blog?a=1&a=2#list",
            );
            await root.context.close();
            const direct = await pageAt(`/en/blog/${slug}`, { locale: "en-US", configure: human });
            await committed(direct.page, "en", `/en/blog/${slug}`, true);
            assert.equal(
              await direct.page.evaluate(() => localStorage.getItem("site.locale.preference")),
              null,
            );
            const link = direct.page.getByRole("link", {
              name: "Read Vietnamese story",
              exact: true,
            });
            assert.equal(await link.getAttribute("href"), `/en/blog/${fallback}?a=1&a=2#part`);
            await link.click();
            await committed(direct.page, "en", `/en/blog/${fallback}`);
            assert.equal(await direct.page.locator('[lang="vi"] .article-body').count(), 1);
            await direct.context.close();
            for (const options of [
              { locale: "vi-VN", configure: human, preference: "vi", path: `/blog/${slug}` },
              {
                locale: "en-US",
                configure: async (context, page) => {
                  await human(context, page);
                  await page.addInitScript(() =>
                    localStorage.setItem("site.locale.preference", "vi"),
                  );
                },
                preference: "vi",
                path: `/blog/${slug}`,
              },
              {
                locale: "en-US",
                configure: human,
                userAgent: "Googlebot",
                preference: null,
                path: `/blog/${slug}`,
              },
              { locale: "en-US", configure: human, preference: null, path: `/blog/${fallback}` },
              {
                locale: "en-US",
                configure: async (context, page) => {
                  await human(context, page);
                  await context.route("**/api/public/blog-readiness", (route) =>
                    route.fulfill({ status: 503, body: "{}" }),
                  );
                },
                preference: null,
                path: "/blog",
              },
            ]) {
              const state = await pageAt(options.path, options);
              await committed(state.page, "vi", options.path);
              assert.equal(
                await state.page.evaluate(() => localStorage.getItem("site.locale.preference")),
                options.preference,
              );
              await state.context.close();
            }
            console.log(
              "I18N_BLOG_DETECTION_OK ready article/root; duplicate suffix; direct neutral; explicit VI/browser VI/bot/unready/error stays; EN fallback link",
            );
          } finally {
            await fixture.pool.query("UPDATE posts SET title_en=?,content_en=? WHERE id=?", [
              before[0].title_en,
              before[0].content_en,
              before[0].id,
            ]);
          }
        },
      );
      await t.test(
        "an unready first page stores nothing so a later ready page still redirects",
        async () => {
          const slug = seed.products[0].slug;
          let productRequests = 0;
          const state = await pageAt(`/products/${slug}`, {
            locale: "en-US",
            configure: async (context, page) => {
              await human(context, page);
              await context.route(`**/api/public/products/${slug}`, async (route) => {
                productRequests++;
                const response = await route.fetch();
                const value = await response.json();
                value.description.en = "";
                await route.fulfill({ response, json: value });
              });
            },
          });
          await committed(state.page, "vi", `/products/${slug}`);
          assert.deepEqual(localeRequests(state.requests), ["vi"]);
          assert.equal(
            await state.page.evaluate(() => localStorage.getItem("site.locale.preference")),
            null,
          );
          const beforeReload = productRequests;
          await state.page.reload();
          await committed(state.page, "vi", `/products/${slug}`);
          assert.equal(
            productRequests,
            beforeReload + 1,
            "reload only fetches route data, not detection readiness",
          );
          await state.page.goto(server.baseUrl + "/about?later=ready#story");
          await committed(state.page, "en", "/en/about");
          assert.equal(
            new URL(state.page.url()).search + new URL(state.page.url()).hash,
            "?later=ready#story",
          );
          await state.context.close();
        },
      );
      await t.test(
        "a timed-out lookup mounts VI without storing a preference or following a late answer",
        async () => {
          const slug = seed.products[0].slug;
          let release;
          const held = new Promise((resolve) => {
            release = resolve;
          });
          let requests = 0;
          const state = await pageAt(`/products/${slug}`, {
            locale: "en-US",
            configure: async (context, page) => {
              await human(context, page);
              await context.route(`**/api/public/products/${slug}`, async (route) => {
                if (++requests === 1) await held;
                await route.continue();
              });
            },
          });
          try {
            await committed(state.page, "vi", `/products/${slug}`);
            assert.equal(
              await state.page.evaluate(() => localStorage.getItem("site.locale.preference")),
              null,
            );
            const response = state.page.waitForResponse((response) =>
              response.url().endsWith(`/api/public/products/${slug}`),
            );
            release();
            await (await response).finished();
            assert.equal(new URL(state.page.url()).pathname, `/products/${slug}`);
            assert.equal(
              await state.page.evaluate(() => localStorage.getItem("site.locale.preference")),
              null,
            );
          } finally {
            release();
            await state.context.close();
          }
        },
      );
      await t.test(
        "mobile drawer switches deliberately both ways and closes after activation",
        async () => {
          const path = `/products/${seed.products[0].slug}`;
          const state = await pageAt(path + "?campaign=%2F#photo", { mobile: true });
          const { page } = state;
          await committed(page, "vi", path);
          await page
            .getByRole("button", { name: messages.vi["header.openMenu"], exact: true })
            .click();
          await page
            .getByRole("button", { name: messages.vi["language.english"], exact: true })
            .click();
          await committed(page, "en", "/en" + path);
          assert.equal(
            new URL(page.url()).search + new URL(page.url()).hash,
            "?campaign=%2F#photo",
          );
          assert.equal(
            await page.getByRole("navigation", { name: messages.en["header.mobileNav"] }).count(),
            0,
          );
          await page
            .getByRole("button", { name: messages.en["header.openMenu"], exact: true })
            .click();
          await page
            .getByRole("button", { name: messages.en["language.vietnamese"], exact: true })
            .press("Space");
          await committed(page, "vi", path);
          assert.equal(
            await page.evaluate(() => localStorage.getItem("site.locale.preference")),
            "vi",
          );
          assert.equal(
            new URL(page.url()).search + new URL(page.url()).hash,
            "?campaign=%2F#photo",
          );
          await state.context.close();
        },
      );
      if (process.env.I18N_SCREENSHOT_DIR) {
        await mkdir(process.env.I18N_SCREENSHOT_DIR, { recursive: true });
        for (const locale of ["vi", "en"])
          for (const mobile of [false, true]) {
            await t.test(`open ${locale} home switcher at ${mobile ? 412 : 1440}px`, async () => {
              const state = await pageAt(locale === "vi" ? "/" : "/en", { mobile });
              await committed(state.page, locale, locale === "vi" ? "/" : "/en");
              await state.page.evaluate(() => document.fonts.ready);
              await state.page.waitForFunction(() =>
                [...document.querySelectorAll("h1 .animate-word")].every((word) =>
                  word.getAnimations().every((animation) => animation.playState === "finished"),
                ),
              );
              await state.page
                .getByRole("button", {
                  name: messages[locale][mobile ? "header.openMenu" : `language.${locale}Short`],
                  exact: true,
                })
                .click();
              await state.page
                .getByText(messages[locale]["language.english"], { exact: true })
                .last()
                .waitFor({ state: "visible" });
              await state.page.screenshot({
                path: join(
                  process.env.I18N_SCREENSHOT_DIR,
                  `${locale}-home-open-${mobile ? 412 : 1440}.png`,
                ),
              });
              await state.context.close();
            });
          }
      }

      await t.test(
        "EN blog without translations retains VI metadata inside the EN document after hydration and navigation",
        async () => {
          const state = await pageAt("/en/blog");
          try {
            await committed(state.page, "en", "/en/blog");
            assert.equal(await state.page.title(), messages.vi["blog.metaTitle"]);
            assert.equal(
              await state.page.locator('meta[name="description"]').getAttribute("content"),
              messages.vi["blog.metaDescription"],
            );
            await navigate(state.page, "en", "about");
            await committed(state.page, "en", "/en/about");
          } finally {
            await state.context.close();
          }
        },
      );

      await t.test(
        "EN fallback article body preserves active EN public and blog links without modifying stored content",
        async () => {
          const login = await fixture.auth.login({
            username: "admin",
            password: fixture.secrets.masterPassword,
          });
          const actor = await fixture.auth.authenticate(login.accessToken);
          const service = createContentService(fixture.pool, fixture.clock);
          const content = JSON.stringify({
            format: "html-v1",
            html: '<h2>Nội dung tiếng Việt</h2><p><a href="/about?ref=article#story">Body about</a><a href="/blog?page=2#list">Body journal</a><a href="https://example.test/about?q=1#x" target="_blank">Body external</a></p>',
          });
          const post = await service.createPost(
            {
              slug: "article-link-fixture",
              title: "Bài thử liên kết",
              excerpt: "Nội dung giữ nguyên",
              content,
              status: "published",
              publishAt: "2020-01-01T00:00:00Z",
            },
            actor,
          );
          const path = "/en/blog/article-link-fixture";
          const state = await pageAt(path);
          try {
            const body = state.page.locator(".article-body");
            await body.getByRole("link", { name: "Body about" }).waitFor();
            assert.equal(
              await body.getByRole("link", { name: "Body about" }).getAttribute("href"),
              "/en/about?ref=article#story",
            );
            assert.equal(
              await body.getByRole("link", { name: "Body journal" }).getAttribute("href"),
              "/en/blog?page=2#list",
            );
            assert.equal(
              await body.getByRole("link", { name: "Body external" }).getAttribute("href"),
              "https://example.test/about?q=1#x",
            );
            assert.equal(
              await body.getByRole("link", { name: "Body external" }).getAttribute("rel"),
              "noopener noreferrer",
            );
            assert.equal(await body.locator("h2").textContent(), "Nội dung tiếng Việt");
            await state.page.waitForFunction(() => !document.querySelector('[data-seo="ssr"]'));
            assert.equal(await state.page.locator("html").getAttribute("lang"), "en");
            assert.equal(await state.page.locator("main").getAttribute("lang"), "vi");
            assert.equal(
              await state.page.locator('link[rel="canonical"]').getAttribute("href"),
              site.url + "/blog/article-link-fixture",
            );
            assert.equal(
              await state.page.locator('meta[name="robots"]').getAttribute("content"),
              "noindex, follow",
            );
            assert.equal(await state.page.locator('link[rel="alternate"][hreflang]').count(), 0);
            await Promise.all([
              state.page.waitForURL("**/en/about?ref=article#story"),
              body.getByRole("link", { name: "Body about" }).click(),
            ]);
            await committed(state.page, "en", "/en/about");
            await state.page.goBack();
            await body.getByRole("link", { name: "Body journal" }).waitFor();
            await Promise.all([
              state.page.waitForURL("**/en/blog?page=2#list"),
              body.getByRole("link", { name: "Body journal" }).click(),
            ]);
            await committed(state.page, "en", "/en/blog", false, "/en/blog?page=2");
            assert.equal((await service.getPost(post.id, actor)).content, content);
          } finally {
            await state.context.close();
          }
        },
      );

      await t.test(
        "ready EN article and globally ready list/page 2 retain server/client publication parity",
        async () => {
          const grant = await fixture.auth.login({
            username: "admin",
            password: fixture.secrets.masterPassword,
          });
          const actor = await fixture.auth.authenticate(grant.accessToken);
          const service = createContentService(fixture.pool, fixture.clock);
          const blog = addI18nLiveFixtures(structuredClone(seed)).posts?.[0];
          assert.ok(
            blog,
            "cross-surface blog fixture must include VI and independently editable EN",
          );
          let post = await service.createPost(
            { ...blog.vi, publishAt: fixture.clock.now().toISOString() },
            actor,
          );
          const headers = {
            Origin: server.baseUrl,
            "Content-Type": "application/json",
            "X-Bibi-Request": "1",
          };
          const login = await fetch(server.baseUrl + "/api/auth/login", {
            method: "POST",
            headers,
            body: JSON.stringify({ username: "admin", password: fixture.secrets.masterPassword }),
          });
          assert.equal(login.status, 200);
          headers.Authorization = "Bearer " + (await login.json()).accessToken;
          const save = async (fields) => {
            const response = await fetch(server.baseUrl + "/api/posts/" + post.id, {
              method: "PUT",
              headers,
              body: JSON.stringify({ revision: post.revision, ...fields }),
            });
            assert.equal(response.status, 200);
            post = await response.json();
          };
          await save(blog.en);
          for (const [key, value] of Object.entries(blog.en)) assert.equal(post[key], value);
          const fallback = await service.createPost(
            {
              slug: "unready-english-head",
              title: "Bài chưa dịch",
              content: JSON.stringify({ format: "html-v1", html: "<p>Chỉ tiếng Việt.</p>" }),
              status: "published",
              publishAt: fixture.clock.now().toISOString(),
            },
            actor,
          );
          let state;
          try {
            const path = "/en/blog/" + post.slug;
            const sitemapServer = await startSeoArtifactServer({ artifactDir: artifact, dbEnv });
            cleanup.push(() => sitemapServer.close());
            const sitemapResponse = await fetch(sitemapServer.baseUrl + "/sitemap.xml");
            assert.equal(sitemapResponse.status, 200);
            const publishedXml = await sitemapResponse.text();
            assert.equal(
              publishedXml,
              await (await fetch(sitemapServer.baseUrl + "/api/seo/sitemap.xml")).text(),
            );
            const sitemap = new JSDOM(publishedXml, {
              contentType: "application/xml",
            });
            try {
              const urls = [...sitemap.window.document.querySelectorAll("url")];
              for (const entryPath of ["/blog", path.slice(3), "/en/blog", path]) {
                const entry = urls.find(
                  (url) => url.querySelector("loc").textContent === site.url + entryPath,
                );
                assert.ok(entry, "sitemap includes ready blog path " + entryPath);
                const links = [
                  ...entry.getElementsByTagNameNS("http://www.w3.org/1999/xhtml", "link"),
                ];
                assert.deepEqual(
                  links.map((link) => link.getAttribute("hreflang")),
                  ["vi", "en", "x-default"],
                );
              }
            } finally {
              sitemap.window.close();
            }
            state = await pageAt(path);
            const raw = new JSDOM(await state.response.text());
            try {
              assert.equal(raw.window.document.documentElement.lang, "en");
              assert.equal(
                raw.window.document.querySelector('link[rel="canonical"]').href,
                site.url + path,
              );
              assert.equal(
                raw.window.document.querySelector('meta[property="og:locale"]').content,
                "en_US",
              );
            } finally {
              raw.window.close();
            }
            await committed(state.page, "en", path, true);
            await state.page
              .getByRole("heading", { name: "A translated story", exact: true })
              .waitFor();
            assert.equal(await state.page.locator("main").getAttribute("lang"), null);
            const article = await state.page
              .locator('script[type="application/ld+json"]')
              .evaluateAll((nodes) =>
                nodes
                  .map((node) => JSON.parse(node.textContent))
                  .find((value) => value["@type"] === "Article"),
              );
            assert.equal(article.headline, "A translated story");
            assert.equal(article.inLanguage, "en");
            const seenCards = new Set();
            for (const list of ["/en/blog", "/en/blog?page=2"]) {
              await state.page.goto(server.baseUrl + list, { waitUntil: "networkidle" });
              await state.page.waitForFunction(
                () =>
                  window.__TSR_ROUTER__?.state.status === "idle" &&
                  !document.querySelector('[data-seo="ssr"]'),
              );
              assert.equal(await state.page.locator("html").getAttribute("lang"), "en");
              assert.equal(
                await state.page.locator('link[rel="canonical"]').getAttribute("href"),
                site.url + list,
              );
              assert.equal(
                await state.page.locator('meta[property="og:locale"]').getAttribute("content"),
                "en_US",
              );
              assert.equal(
                await state.page.locator('link[rel="alternate"][hreflang]').count(),
                site.seo.indexableLocales.includes("en") ? 3 : 0,
              );
              for (const target of [post, fallback]) {
                const card = state.page
                  .locator("#blog-listing article")
                  .filter({ has: state.page.locator('a[href="/en/blog/' + target.slug + '"]') });
                if (await card.count()) {
                  seenCards.add(target.id);
                  assert.equal(
                    await card
                      .getByRole("heading", {
                        name: target.id === post.id ? blog.en.titleEn : target.title,
                        exact: true,
                      })
                      .count(),
                    1,
                  );
                  assert.equal(
                    await card.getByText("In Vietnamese", { exact: true }).count(),
                    target.id === post.id ? 0 : 1,
                  );
                }
              }
            }
            assert.equal(seenCards.size, 2);
            for (const target of [fallback, post, fallback, post]) {
              const ready = target.id === post.id;
              const path = "/en/blog/" + target.slug;
              await state.page.evaluate(
                ({ slug }) =>
                  window.__TSR_ROUTER__.navigate({
                    to: "/{-$locale}/blog/$slug",
                    params: { locale: "en", slug },
                  }),
                { slug: target.slug },
              );
              await state.page.waitForFunction(
                (path) =>
                  location.pathname === path &&
                  window.__TSR_ROUTER__?.state.status === "idle" &&
                  !document.querySelector('[data-seo="ssr"]'),
                path,
              );
              const head = await state.page.evaluate(() => ({
                canonical: document.querySelector('link[rel="canonical"]')?.getAttribute("href"),
                robots:
                  document.querySelector('meta[name="robots"]')?.getAttribute("content") ?? "",
                alternates: [...document.querySelectorAll('link[rel="alternate"][hreflang]')].map(
                  (link) => ({
                    hreflang: link.getAttribute("hreflang"),
                    href: link.getAttribute("href"),
                  }),
                ),
              }));
              assert.equal(head.canonical, site.url + (ready ? path : path.slice(3)));
              assert.equal(/noindex/.test(head.robots), !ready);
              assert.deepEqual(
                head.alternates,
                ready
                  ? [
                      { hreflang: "vi", href: site.url + path.slice(3) },
                      { hreflang: "en", href: site.url + path },
                      { hreflang: "x-default", href: site.url + path.slice(3) },
                    ]
                  : [],
              );
              const raw = new JSDOM(await (await fetch(server.baseUrl + path)).text());
              try {
                assert.equal(
                  raw.window.document.querySelector('link[rel="canonical"]').href,
                  head.canonical,
                );
                assert.equal(
                  /noindex/.test(
                    raw.window.document.querySelector('meta[name="robots"]')?.content ?? "",
                  ),
                  !ready,
                );
                assert.deepEqual(
                  [...raw.window.document.querySelectorAll('link[rel="alternate"][hreflang]')].map(
                    (link) => ({ hreflang: link.hreflang, href: link.href }),
                  ),
                  head.alternates,
                );
              } finally {
                raw.window.close();
              }
            }
            for (const target of ["/blog/" + post.slug, "/blog"]) {
              const detected = await pageAt(target, { locale: "en-US", configure: human });
              await committed(detected.page, "en", "/en" + target, true);
              assert.equal(
                await detected.page.evaluate(() => localStorage.getItem("site.locale.preference")),
                "en",
              );
              await detected.context.close();
            }
            const legacy = (row) =>
              Object.fromEntries(
                Object.entries(row).filter(
                  ([key]) => !key.endsWith("_en") && key !== "en_content_available",
                ),
              );
            await state.context.route("**/api/public/posts/" + post.slug, async (route) => {
              const response = await route.fetch();
              await route.fulfill({ response, json: legacy(await response.json()) });
            });
            await state.page.goto(server.baseUrl + path, { waitUntil: "networkidle" });
            await committed(state.page, "en", path);
            await state.page.getByRole("heading", { name: blog.vi.title, exact: true }).waitFor();
            assert.equal(await state.page.locator("main").getAttribute("lang"), "vi");
            await state.context.unroute("**/api/public/posts/" + post.slug);
            await save(Object.fromEntries(Object.keys(blog.en).map((key) => [key, ""])));
            assert.equal(
              (await (await fetch(server.baseUrl + "/api/public/blog-readiness")).json())
                .enContentAvailable,
              false,
            );
            const cleared = await pageAt(path);
            await committed(cleared.page, "en", path);
            await cleared.page.getByRole("heading", { name: blog.vi.title, exact: true }).waitFor();
            await cleared.context.close();
            let clearedCard = false;
            for (const list of ["/en/blog", "/en/blog?page=2"]) {
              await state.page.goto(server.baseUrl + list, { waitUntil: "networkidle" });
              await committed(state.page, "en", "/en/blog", false, list);
              const card = state.page
                .locator("#blog-listing article")
                .filter({ has: state.page.locator('a[href="' + path + '"]') });
              if (await card.count()) {
                clearedCard = true;
                assert.equal(
                  await card.getByRole("heading", { name: blog.vi.title, exact: true }).count(),
                  1,
                );
                assert.equal(await card.getByText("In Vietnamese", { exact: true }).count(), 1);
              }
            }
            assert.equal(clearedCard, true);
            for (const target of ["/blog/" + post.slug, "/blog"]) {
              const visit = await pageAt(target, { locale: "en-US", configure: human });
              await committed(visit.page, "vi", target);
              assert.equal(
                await visit.page.evaluate(() => localStorage.getItem("site.locale.preference")),
                null,
              );
              await visit.context.close();
            }
            for (const target of [path, "/api/seo/render?path=" + encodeURIComponent(path)]) {
              const response = await fetch(server.baseUrl + target);
              const head = await fetch(server.baseUrl + target, { method: "HEAD" });
              assert.equal(response.status, 200);
              assert.equal(head.status, 200);
              assert.equal(await head.text(), "");
              assert.equal(head.headers.get("x-robots-tag"), response.headers.get("x-robots-tag"));
              const document = new JSDOM(await response.text());
              try {
                assert.equal(
                  document.window.document.querySelector('link[rel="canonical"]').href,
                  site.url + path.slice(3),
                );
                assert.match(
                  document.window.document.querySelector('meta[name="robots"]').content,
                  /noindex/,
                );
                assert.equal(
                  document.window.document.querySelectorAll('link[rel="alternate"][hreflang]')
                    .length,
                  0,
                );
              } finally {
                document.window.close();
              }
            }
            const sitemapDeadline = Date.now() + 75_000;
            let clearedXml = publishedXml;
            while (Date.now() < sitemapDeadline) {
              const response = await fetch(sitemapServer.baseUrl + "/sitemap.xml", {
                signal: AbortSignal.timeout(Math.max(1, sitemapDeadline - Date.now())),
              });
              assert.equal(response.status, 200);
              clearedXml = await response.text();
              if (clearedXml !== publishedXml) break;
              await new Promise((resolve) =>
                setTimeout(resolve, Math.min(1_000, Math.max(0, sitemapDeadline - Date.now()))),
              );
            }
            assert.notEqual(clearedXml, publishedXml, "Sitemap did not expire within 75 seconds");
            assert.equal(
              clearedXml,
              await (await fetch(sitemapServer.baseUrl + "/api/seo/sitemap.xml")).text(),
            );
            const map = new JSDOM(clearedXml, { contentType: "application/xml" });
            try {
              const entries = [...map.window.document.querySelectorAll("url")];
              for (const target of [path, "/en/blog"])
                assert(
                  !entries.some(
                    (entry) => entry.querySelector("loc").textContent === site.url + target,
                  ),
                );
              const vi = entries.find(
                (entry) => entry.querySelector("loc").textContent === site.url + path.slice(3),
              );
              assert.ok(vi);
              assert.equal(vi.querySelectorAll('[hreflang="en"]').length, 0);
            } finally {
              map.window.close();
            }
            console.log(
              "I18N_BLOG_LIFECYCLE_OK authenticated EN save; detail/list/head/sitemap/detection; legacy API fallback; clear EN; GET/HEAD both transports; real 60s sitemap expiry",
            );
          } finally {
            await state?.context.close();
            await fixture.pool.query("DELETE FROM posts WHERE id IN (?,?)", [post.id, fallback.id]);
          }
        },
      );

      await t.test(
        "cold VI excludes EN; direct EN home/about/contact/product/type render their dictionary and fallback",
        async () => {
          for (const path of [
            "/",
            "/products",
            "/en",
            "/en/about",
            "/en/contact",
            "/en/products/bun-bo-hue-notebook",
            "/en/products/notebooks",
          ]) {
            const state = await pageAt(path);
            const locale = path.startsWith("/en") ? "en" : "vi";
            assert.equal(state.response.status(), 200, path);
            await committed(state.page, locale, path);
            assert.deepEqual(localeRequests(state.requests), [locale], path);
            if (path === "/en/products/notebooks") {
              const type = seed.productTypes.find((type) => type.slug === "notebooks");
              assert(type, "seed contains notebooks type");
              await state.page
                .getByRole("heading", {
                  level: 1,
                  name: type.translations.en.plural,
                  exact: true,
                })
                .waitFor();
              const products = seed.products.filter((product) => product.productType === type.code);
              assert(products.length > 0, "notebooks listing is nonempty");
              for (const product of products.slice(0, 2))
                await state.page
                  .locator(`a[href="/en/products/${product.slug}"]`)
                  .first()
                  .waitFor();
              await state.page.waitForFunction(() =>
                window.__TSR_ROUTER__.state.matches.some(
                  (match) => match.loaderData?.kind === "type",
                ),
              );
            }
            if (locale === "en")
              assert(
                (await state.page
                  .locator(`a[aria-label=${JSON.stringify(messages.en["header.home"])}]`)
                  .count()) > 0,
              );
            await state.context.close();
          }
        },
      );
      await t.test(
        "a deliberately wrong EN resource is rejected by the rendered-dictionary assertion",
        async () => {
          const state = await pageAt("/en/about", {
            configure: (context) =>
              context.route("**" + resourcePath("en"), async (route) => {
                const response = await route.fetch();
                const body = await response.text();
                const changed = body.replace(
                  /(["']nav\.home["']\s*:\s*)([`"'])Home\2/,
                  '$1"Wrong dictionary"',
                );
                assert.notEqual(changed, body, "fault injection must change actual EN payload");
                await route.fulfill({ response, body: changed });
              }),
          });
          await state.page.waitForFunction(() => document.documentElement.lang === "en");
          await assert.rejects(committed(state.page, "en", "/en/about"), /Wrong dictionary/);
          await state.context.close();
        },
      );
      await t.test(
        "explicit switching and browser Back/Forward restore locale and cached dictionaries",
        async () => {
          const state = await pageAt("/about");
          const { page } = state;
          await committed(page, "vi", "/about");
          await page
            .getByRole("button", { name: messages.vi["language.viShort"], exact: true })
            .click();
          const english = page.getByRole("option", {
            name: new RegExp(messages.vi["language.english"]),
          });
          await english.hover();
          await committed(page, "vi", "/about");
          assert.deepEqual(localeRequests(state.requests), ["vi"]);
          await english.press("Enter");
          await committed(page, "en", "/en/about");
          assert.equal(
            await page.evaluate(() => localStorage.getItem("site.locale.preference")),
            "en",
          );
          await page.locator('header nav a[href="/en/contact"]').first().click();
          await committed(page, "en", "/en/contact");
          await page.goBack();
          await committed(page, "en", "/en/about");
          await page.goBack();
          await committed(page, "vi", "/about");
          await page.goForward();
          await committed(page, "en", "/en/about");
          await page.goForward();
          await committed(page, "en", "/en/contact");
          assert.deepEqual(localeRequests(state.requests), ["vi", "en"]);
          await state.context.close();
        },
      );
      await t.test(
        "hover/preload and a superseded slow EN load never change visible VI or another page's locale",
        async () => {
          let release;
          const hold = new Promise((resolve) => (release = resolve));
          const state = await pageAt("/about", {
            configure: (context) =>
              context.route("**" + resourcePath("en"), async (route) => {
                await hold;
                await route.continue();
              }),
          });
          try {
            await committed(state.page, "vi", "/about");
            const requested = state.page.waitForRequest("**" + resourcePath("en"));
            await state.page.evaluate(() => {
              void window.__TSR_ROUTER__.preloadRoute({
                to: "/{-$locale}/contact",
                params: { locale: "en" },
              });
            });
            await requested;
            await committed(state.page, "vi", "/about");
            await state.page.evaluate(() => {
              void window.__TSR_ROUTER__.navigate({
                to: "/{-$locale}/contact",
                params: { locale: "en" },
              });
            });
            assert.equal(await state.page.locator("html").getAttribute("lang"), "vi");
            const other = await pageAt("/en/about");
            await committed(other.page, "en", "/en/about");
            await navigate(state.page, undefined);
            await committed(state.page, "vi", "/about");
            release();
            await state.page.waitForLoadState("networkidle");
            await committed(state.page, "vi", "/about");
            await committed(other.page, "en", "/en/about");
            assert.deepEqual(localeRequests(state.requests), ["vi", "en"]);
            await other.context.close();
          } finally {
            release();
            await state.context.close();
          }
        },
      );
      await t.test("a failed EN resource keeps its URL and exposes a working retry", async () => {
        let attempts = 0;
        const state = await pageAt("/en/about", {
          configure: (context) =>
            context.route("**" + resourcePath("en"), (route) =>
              ++attempts === 1 ? route.abort() : route.continue(),
            ),
        });
        await state.page.getByRole("alert").waitFor();
        assert.equal(new URL(state.page.url()).pathname, "/en/about");
        assert.deepEqual(localeRequests(state.requests), ["en"]);
        await state.page.getByRole("button", { name: "↻", exact: true }).click();
        await committed(state.page, "en", "/en/about");
        assert.equal(attempts, 2);
        assert.deepEqual(localeRequests(state.requests), ["en", "en"]);
        await state.context.close();
      });
      await t.test(
        "mobile menu, search-result click and gallery retain EN hrefs and resolved labels",
        async () => {
          const state = await pageAt("/en/about", { mobile: true });
          const { page } = state;
          await committed(page, "en", "/en/about");
          await page
            .getByRole("button", { name: messages.en["header.openMenu"], exact: true })
            .click();
          await page
            .getByRole("navigation", { name: messages.en["header.mobileNav"], exact: true })
            .getByRole("link", { name: messages.en["nav.contact"], exact: true })
            .click();
          await committed(page, "en", "/en/contact");
          await page.getByRole("button", { name: messages.en["search.open"], exact: true }).click();
          const search = page.getByRole("dialog", {
            name: messages.en["search.open"],
            exact: true,
          });
          const product = seed.products.find((product) => product.slug === "bun-bo-hue-notebook");
          await search.getByRole("textbox").fill(product.name);
          const result = search.locator('a[href="/en/products/bun-bo-hue-notebook"]');
          await result.click();
          await committed(page, "en", "/en/products/bun-bo-hue-notebook");
          await page
            .getByRole("button", {
              name: messages.en["gallery.fullscreenImage"].replace("{number}", "1"),
              exact: true,
            })
            .click();
          const gallery = page.getByRole("dialog");
          await gallery.waitFor();
          const before = await gallery.locator("img").first().getAttribute("src");
          await page.keyboard.press("ArrowRight");
          await page.waitForFunction(
            (before) =>
              document.querySelector('[role="dialog"] img')?.getAttribute("src") !== before,
            before,
          );
          await page.keyboard.press("Escape");
          await gallery.waitFor({ state: "hidden" });
          await committed(page, "en", "/en/products/bun-bo-hue-notebook");
          assert.deepEqual(localeRequests(state.requests), ["en"]);
          await state.context.close();
        },
      );
      await t.test(
        "unknown/private/unsupported prefixed URLs are real 404s, never admin",
        async () => {
          for (const path of [
            "/en/admin",
            "/en/admin/login",
            "/en/unknown",
            "/fr/about",
            "/vi/about",
          ]) {
            const state = await pageAt(path);
            assert.equal(state.response.status(), 404, path);
            await state.page.getByRole("heading", { name: "404", exact: true }).waitFor();
            assert.equal(await state.page.locator('input[type="password"]').count(), 0);
            assert(!state.requests.some((url) => new URL(url).pathname.startsWith("/api/auth/")));
            await state.context.close();
          }
        },
      );
      await t.test(
        "one-locale blank artifact renders VI and rejects EN without emitting or fetching EN",
        async () => {
          const previous = process.env.SITE_DIR;
          let blank;
          try {
            process.env.SITE_DIR = "tests/fixtures/site-blank";
            blank = (await buildRelease({ outputDir: resolve(".releases/i18n-blank") })).bundleDir;
          } finally {
            if (previous === undefined) delete process.env.SITE_DIR;
            else process.env.SITE_DIR = previous;
          }
          const blankManifest = JSON.parse(
            await readFile(join(blank, "frontend/.vite/manifest.json")),
          );
          assert.deepEqual(
            JSON.parse(await readFile(join(blank, "backend/content-translations.en.json"), "utf8")),
            { schema: 1, products: [], posts: [], categories: [] },
          );
          const empty = await createAuthFixture(
            { after: (close) => cleanup.push(close) },
            { visitorControls: true },
          );
          await migrateContent(empty.pool, resolve("backend/content-migrations"));
          assert.deepEqual(
            Object.keys(blankManifest)
              .filter((key) => /\/locales\//.test(key))
              .map((key) => key.split("/").pop()),
            ["vi.json"],
          );
          const blankServer = await startSeoArtifactServer({
            artifactDir: blank,
            dbEnv: {
              ...dbEnv,
              DB_HOST: empty.dbConfig.host,
              DB_PORT: String(empty.dbConfig.port),
              DB_NAME: empty.dbConfig.database,
              DB_USER: empty.dbConfig.user,
              DB_PASSWORD: empty.dbConfig.password,
            },
          });
          cleanup.push(() => blankServer.close());
          const blankXml = await (await fetch(blankServer.baseUrl + "/sitemap.xml")).text();
          assert.equal(
            blankXml,
            await (await fetch(blankServer.baseUrl + "/api/seo/sitemap.xml")).text(),
          );
          const blankSitemap = new JSDOM(blankXml, { contentType: "application/xml" }).window
            .document;
          assert.ok(blankSitemap.querySelectorAll("url").length > 0);
          assert.ok(
            [...blankSitemap.querySelectorAll("loc")].every(
              (node) => !new URL(node.textContent).pathname.startsWith("/en"),
            ),
          );
          assert.doesNotMatch(blankXml, /xmlns:xhtml|xhtml:link/);
          const context = await browser.newContext({
            locale: "en-US",
            userAgent: humanUserAgent(browser),
            viewport: { width: 412, height: 823 },
          });
          cleanup.push(() => context.close());
          await context.addInitScript(() =>
            Object.defineProperty(navigator, "webdriver", { get: () => false }),
          );
          await context.route("**/*", (route) =>
            new URL(route.request().url()).origin === blankServer.baseUrl
              ? route.continue()
              : route.abort(),
          );
          const page = await context.newPage();
          const requests = [];
          page.on("request", (r) => requests.push(r.url()));
          assert.equal(
            (await page.goto(blankServer.baseUrl + "/", { waitUntil: "networkidle" })).status(),
            200,
          );
          assert.match(await page.locator("body").textContent(), /Northwind/);
          assert.equal(await page.locator("html").getAttribute("lang"), "vi");
          assert.equal(new URL(page.url()).pathname, "/");
          assert.equal(
            await page.evaluate(() => localStorage.getItem("site.locale.preference")),
            null,
          );
          assert.equal(
            await page.locator('link[rel="alternate"][hreflang], a[href^="/en"]').count(),
            0,
          );
          for (const resource of ["posts", "products"])
            assert.deepEqual(
              await (await fetch(blankServer.baseUrl + "/api/public/" + resource)).json(),
              [],
            );
          await page.goto(blankServer.baseUrl + "/blog", { waitUntil: "networkidle" });
          assert.equal(new URL(page.url()).pathname, "/blog");
          assert.equal(
            await page.evaluate(() => localStorage.getItem("site.locale.preference")),
            null,
          );
          assert.equal(
            (await page.locator("body").textContent()).includes(seed.posts[0].title),
            false,
          );
          const blankSite = await loadSiteConfig("tests/fixtures/site-blank");
          assert.equal(blankSite.i18n?.autoDetect?.enabled ?? false, false);
          const blankResources = await readSiteLocales(
            resolve("tests/fixtures/site-blank"),
            blankSite,
          );
          const blankMessages = materializeSiteMessages(blankResources.vi, blankSite);
          assert.equal(
            await page
              .getByRole("button", { name: blankMessages["language.english"], exact: true })
              .count(),
            0,
          );
          assert.equal(
            await page
              .getByRole("option", { name: blankMessages["language.english"], exact: true })
              .count(),
            0,
          );
          assert.equal(
            (
              await page.goto(blankServer.baseUrl + "/en/about", { waitUntil: "networkidle" })
            ).status(),
            404,
          );
          await page.getByRole("heading", { name: "404", exact: true }).waitFor();
          assert(
            !requests.some((url) =>
              /\/en(?:-[\w-]+\.js|\.json)(?:\?|$)/.test(new URL(url).pathname),
            ),
          );
          await context.close();
        },
      );
    } finally {
      await browser?.close();
      for (const close of cleanup.reverse()) await close();
    }
  },
);

test(
  "published and withheld artifacts agree across DB, SSR, HEAD, no-JS, hydration and sitemap",
  { timeout: 300000 },
  async (t) => {
    const published =
      acceptanceArtifact ?? process.env.BIBI_I18N_TEST_ARTIFACT ?? (await buildRelease()).bundleDir;
    const source = resolve(".releases/i18n-withheld-site");
    await mkdir(resolve(".releases"), { recursive: true });
    for (const directory of ["src", "scripts"])
      await symlink(resolve(directory), resolve(".releases", directory), "dir").catch((error) => {
        if (error.code !== "EEXIST") throw error;
      });
    await rm(source, { recursive: true, force: true });
    await cp(resolve("site"), source, { recursive: true });
    const config = await readFile(join(source, "site.config.ts"), "utf8");
    assert.equal(config.match(/indexableLocales: \["vi", "en"\]/g)?.length, 1);
    await writeFile(
      join(source, "site.config.ts"),
      config.replace('indexableLocales: ["vi", "en"]', 'indexableLocales: ["vi"]'),
    );
    const previous = process.env.SITE_DIR;
    let withheld;
    try {
      process.env.SITE_DIR = source;
      withheld = (await buildRelease({ outputDir: resolve(".releases/i18n-withheld") })).bundleDir;
    } finally {
      if (previous === undefined) delete process.env.SITE_DIR;
      else process.env.SITE_DIR = previous;
    }
    const f = await createAuthFixture(t, { visitorControls: true });
    await migrateContent(f.pool, resolve("backend/content-migrations"));
    const seed = JSON.parse(await readFile(join(withheld, "backend/content-seed.json"), "utf8"));
    await seedContent(f.pool, seed);
    const login = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
    const actor = await f.auth.authenticate(login.accessToken);
    const product = await createContentService(f.pool, f.clock).createProduct(
      {
        productCode: "941111",
        slug: "test-english-seo-evidence",
        status: "published",
        name: "Sản phẩm thử nghiệm",
        description: "Nội dung tiếng Việt giữ nguyên.",
        productType: seed.productTypes[0].code,
        collection: seed.productCategories[0].slug,
        nameEn: "TEST ONLY English product",
        descriptionEn: "TEST ONLY complete English product body.",
        seoTitleEn: "TEST ONLY English product SEO",
        seoDescriptionEn: "TEST ONLY English product search description.",
      },
      actor,
    );
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const receipts = [];
    for (const [enabled, artifactDir] of [
      [false, withheld],
      [true, published],
    ]) {
      const server = await startSeoArtifactServer({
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
      t.after(() => server.close());
      const site = JSON.parse(await readFile(join(artifactDir, "backend/seo-site.json"), "utf8"));
      const path = "/en/products/" + product.slug;
      const canonical = site.origin + path;
      const expected = enabled ? ["vi", "en", "x-default"] : [];
      const check = (document) => {
        assert.equal(document.querySelector('link[rel="canonical"]').href, canonical);
        assert.equal(document.querySelector('meta[property="og:locale"]').content, "en_US");
        assert.equal(
          document.querySelector('meta[name="robots"]')?.content ?? null,
          enabled ? null : "noindex, follow",
        );
        assert.deepEqual(
          [...document.querySelectorAll('link[rel="alternate"][hreflang]')].map(
            (node) => node.hreflang,
          ),
          expected,
        );
        assert.equal(document.title, product.seoTitleEn);
      };
      let raw;
      for (const transport of [path, "/api/seo/render?path=" + encodeURIComponent(path)]) {
        const get = await fetch(server.baseUrl + transport);
        assert.equal(get.status, 200);
        raw = await get.text();
        check(new JSDOM(raw).window.document);
        const head = await fetch(server.baseUrl + transport, { method: "HEAD" });
        assert.equal(head.status, 200);
        assert.equal(await head.text(), "");
        for (const header of ["content-type", "content-length", "cache-control", "x-robots-tag"])
          assert.equal(head.headers.get(header), get.headers.get(header));
      }
      for (const javaScriptEnabled of [false, true]) {
        const context = await browser.newContext({ javaScriptEnabled, serviceWorkers: "block" });
        try {
          await context.route("**/*", (route) =>
            new URL(route.request().url()).origin === server.baseUrl
              ? route.continue()
              : route.abort(),
          );
          const page = await context.newPage();
          await page.goto(server.baseUrl + path, { waitUntil: "networkidle" });
          if (javaScriptEnabled)
            await page.waitForFunction(
              () =>
                window.__TSR_ROUTER__?.state.status === "idle" &&
                !document.querySelector('[data-seo="ssr"]'),
            );
          check(new JSDOM(await page.content()).window.document);
        } finally {
          await context.close();
        }
      }
      const xml = await (await fetch(server.baseUrl + "/sitemap.xml")).text();
      assert.equal(xml, await (await fetch(server.baseUrl + "/api/seo/sitemap.xml")).text());
      const sitemap = new JSDOM(xml, { contentType: "application/xml" }).window.document;
      const englishUrls = [...sitemap.querySelectorAll("url > loc")]
        .map((node) => node.textContent)
        .filter((loc) => new URL(loc).pathname.startsWith("/en"));
      assert.equal(englishUrls.includes(site.origin + path), enabled);
      assert.equal(englishUrls.includes(site.origin + "/en/about"), enabled);
      assert.ok(!englishUrls.some((loc) => new URL(loc).pathname.startsWith("/en/blog")));
      if (!enabled) assert.doesNotMatch(xml, /xmlns:xhtml|xhtml:link/);
      receipts.push({
        enabled,
        artifactDir,
        sourceSha: JSON.parse(await readFile(join(artifactDir, "manifest.json"), "utf8")).sourceSha,
        publication: site.localePublication,
        productPath: path,
        headSha256: createHash("sha256").update(raw).digest("hex"),
        sitemapSha256: createHash("sha256").update(xml).digest("hex"),
      });
    }
    await mkdir(resolve(".releases/i18n-acceptance"), { recursive: true });
    await writeFile(
      resolve(".releases/i18n-acceptance/publication-receipt.json"),
      JSON.stringify(receipts, null, 2) + "\n",
    );
    console.log(
      "I18N_PUBLICATION_MATRIX_OK withheld/published; real EN product; both GET/HEAD transports; no-JS/hydration; blank sitemap remains VI-only",
    );
  },
);
