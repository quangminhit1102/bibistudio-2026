import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { chromium } from "playwright";
import { createServer } from "vite";
import { resolve } from "node:path";
import { siteLocalesPlugin } from "./site-locales-plugin.mjs";

test("SEO imports do not read dictionaries or permit uninitialized compatibility reads", async () => {
  const server = await createServer({
    configFile: false,
    plugins: [siteLocalesPlugin()],
    resolve: { alias: { "@": resolve("src"), "@site": resolve(process.env.SITE_DIR ?? "site") } },
    server: { middlewareMode: true, watch: null },
  });
  try {
    const seo = await server.ssrLoadModule("/src/lib/seo.ts");
    assert.throws(() => seo.getSeoSite(), /not initialized/);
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
    timeout: 60000,
  },
  async () => {
    const server = await createServer({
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
      server: { host: "127.0.0.1", port: 0 },
    });
    let browser;
    try {
      await server.listen();
      browser = await chromium.launch({ headless: true });
      const page = await browser.newPage();
      const resources = [];
      page.on("request", (request) => {
        if (/\/locales\/.*\.json/.test(request.url()))
          resources.push(new URL(request.url()).pathname);
      });
      await page.route("**/api/**", (route) => route.fulfill({ status: 503, body: "offline" }));
      await page.goto(server.resolvedUrls.local[0], {
        waitUntil: "networkidle",
      });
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
      await retryPage.getByRole("navigation").first().waitFor({ timeout: 10000 });
      console.log("VI_RESOURCE_FAILURE_RETRY", "recovered");
    } finally {
      await browser?.close();
      await server.close();
    }
  },
);
