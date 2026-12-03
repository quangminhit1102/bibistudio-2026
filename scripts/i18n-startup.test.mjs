import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { chromium } from "playwright";
import { createServer } from "vite";
import { join, resolve } from "node:path";
import { siteLocalesPlugin } from "./site-locales-plugin.mjs";

async function isolatedCache(t) {
  const directory = await mkdtemp(join(tmpdir(), "bibi-i18n-startup-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test("SEO imports do not read dictionaries or expose an active translator", async (t) => {
  const server = await createServer({
    cacheDir: await isolatedCache(t),
    configFile: false,
    plugins: [siteLocalesPlugin()],
    resolve: { alias: { "@": resolve("src"), "@site": resolve(process.env.SITE_DIR ?? "site") } },
    server: { middlewareMode: true, watch: null },
  });
  try {
    assert.notEqual(
      resolve(server.config.cacheDir),
      resolve("node_modules/.vite"),
      "Startup optimizer cache must not be shared with parallel Vite tests",
    );
    await server.ssrLoadModule("/src/lib/seo.ts");
    const messages = await server.ssrLoadModule("/src/lib/messages.ts");
    assert.deepEqual(Object.keys(messages), ["fill"]);
    assert.equal(
      [...server.moduleGraph.idToModuleMap].some(
        ([id, module]) => /\/locales\/(vi|en)\.json/.test(id) && module.ssrModule !== null,
      ),
      false,
    );
    console.log("IMPORT_TIME_LOCALE_MODULES", 0);
  } finally {
    await server.close();
  }
});

test(
  "Vietnamese browser startup requests VI but no English resource",
  {
    skip: !existsSync(chromium.executablePath()),
    timeout: 180000,
  },
  async (t) => {
    const server = await createServer({
      cacheDir: await isolatedCache(t),
      configFile: "vite.cpanel.config.ts",
      plugins: [
        {
          name: "startup-test-entry",
          configureServer(server) {
            server.middlewares.use((request, _response, next) => {
              if (request.url === "/") request.url = "/cpanel.html";
              next();
            });
          },
        },
      ],
      server: { host: "127.0.0.1", port: 0, watch: null },
    });
    let browser;
    let page;
    const startupErrors = [];
    try {
      await server.listen();
      await server.warmupRequest("/src/main.tsx");
      await server.waitForRequestsIdle();
      assert.equal(
        Object.keys(server.watcher.getWatched()).length,
        0,
        "Startup must not watch concurrent fixture/config writes",
      );
      console.log("STARTUP_REPOSITORY_WATCHES", 0);
      assert.notEqual(
        resolve(server.config.cacheDir),
        resolve("node_modules/.vite"),
        "Startup optimizer cache must not be shared with parallel Vite tests",
      );
      browser = await chromium.launch({ headless: true });
      page = await browser.newPage();
      page.on("pageerror", (error) => startupErrors.push(error.message));
      page.on("requestfailed", (request) =>
        startupErrors.push([request.url(), request.failure()?.errorText]),
      );
      page.on("response", (response) => {
        if (response.status() >= 400 && !new URL(response.url()).pathname.startsWith("/api/"))
          startupErrors.push([response.status(), response.url()]);
      });
      page.setDefaultTimeout(60000);
      page.setDefaultNavigationTimeout(60000);
      const resources = [];
      page.on("request", (request) => {
        if (/\/locales\/.*\.json/.test(request.url()))
          resources.push(new URL(request.url()).pathname);
      });
      await page.route("**/api/**", (route) => route.fulfill({ status: 503, body: "offline" }));
      let releaseLocale;
      const localeGate = new Promise((resolve) => {
        releaseLocale = resolve;
      });
      await page.route("**/locales/vi.json*", async (route) => {
        await localeGate;
        return route.continue();
      });
      const appRequest = page.waitForRequest(
        (request) => new URL(request.url()).pathname === "/src/router.tsx",
        { timeout: 60000 },
      );
      try {
        await page.goto(server.resolvedUrls.local[0], { waitUntil: "domcontentloaded" });
        await appRequest;
        console.log("APP_CHUNK_BEFORE_VI_RELEASE", true);
      } finally {
        releaseLocale();
      }
      await page.getByRole("navigation").first().waitFor();
      assert.ok(
        resources.some((path) => path.endsWith("/locales/vi.json")),
        JSON.stringify(resources),
      );
      assert.equal(
        resources.some((path) => path.endsWith("/locales/en.json")),
        false,
        JSON.stringify(resources),
      );
      console.log("VI_STARTUP_RESOURCE_REQUESTS", JSON.stringify(resources));
      const retryPage = await browser.newPage();
      retryPage.setDefaultTimeout(60000);
      retryPage.setDefaultNavigationTimeout(60000);
      let failed = false;
      await retryPage.route("**/locales/vi.json*", (route) => {
        if (!failed) {
          failed = true;
          return route.abort("failed");
        }
        return route.continue();
      });
      await retryPage.route("**/api/**", (route) =>
        route.fulfill({ status: 503, body: "offline" }),
      );
      await retryPage.goto(server.resolvedUrls.local[0]);
      await retryPage.getByRole("alert").waitFor();
      await retryPage.getByRole("button", { name: "↻" }).click();
      await retryPage.getByRole("navigation").first().waitFor();
      console.log("VI_RESOURCE_FAILURE_RETRY", "recovered");
    } catch (error) {
      console.error("STARTUP_FAILURE_ERRORS", startupErrors);
      console.error(
        "STARTUP_FAILURE_BODY",
        await page
          ?.locator("body")
          .innerText()
          .catch(() => "unavailable"),
      );
      throw error;
    } finally {
      await browser?.close();
      await server.close();
    }
  },
);
