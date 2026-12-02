import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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

test(
  "isolated i18n artifacts: dictionaries, links, history, races, retry and blank-site boundary",
  { timeout: 300000 },
  async (t) => {
    const cleanup = [];
    let browser;
    const artifact = process.env.BIBI_I18N_TEST_ARTIFACT ?? (await buildRelease()).bundleDir;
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
      async function pageAt(path, { mobile = false, configure } = {}) {
        const context = await browser.newContext({
          viewport: mobile ? { width: 412, height: 823 } : { width: 1440, height: 1000 },
          serviceWorkers: "block",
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
      async function committed(page, locale, path) {
        const blog = locale === "en" && path.startsWith("/en/blog");
        await page.waitForFunction(
          (locale) =>
            document.documentElement.lang === locale &&
            window.__TSR_ROUTER__?.state.status === "idle",
          blog ? "vi" : locale,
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
          await page.waitForFunction(
            () =>
              document.querySelectorAll('meta[name="robots"][content="noindex, follow"]').length ===
                1 && !document.querySelector('[data-seo="ssr"]'),
          );
          await page.waitForFunction(
            (expected) =>
              document.querySelector('link[rel="canonical"]')?.getAttribute("href") === expected,
            site.url + (blog ? path.slice(3) : path),
          );
          assert.equal(
            await page.locator('meta[property="og:locale"]').getAttribute("content"),
            blog ? "vi_VN" : "en_US",
          );
          assert.equal(await page.locator('link[rel="alternate"][hreflang]').count(), 0);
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

      await t.test(
        "EN blog retains VI metadata and document language after hydration and navigation",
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
                  name: type.translations?.vi?.plural || type.name,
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
        "real link clicks and browser Back/Forward restore locale and cached dictionaries; English stays inert",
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
          assert.equal(await english.locator("a,button").count(), 0);
          await english.hover();
          await english.click();
          await page.waitForTimeout(150);
          await committed(page, "vi", "/about");
          assert.deepEqual(localeRequests(state.requests), ["vi"]);
          await page.mouse.click(10, 500);
          await navigate(page, "en");
          await committed(page, "en", "/en/about");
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
            Object.keys(blankManifest)
              .filter((key) => /\/locales\//.test(key))
              .map((key) => key.split("/").pop()),
            ["vi.json"],
          );
          const blankServer = await startSeoArtifactServer({ artifactDir: blank, dbEnv });
          cleanup.push(() => blankServer.close());
          const context = await browser.newContext();
          cleanup.push(() => context.close());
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
