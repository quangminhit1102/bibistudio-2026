import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "vite";
import { siteLocalesPlugin } from "./site-locales-plugin.mjs";
import { loadSiteMessages, siteHtmlPlugin } from "./site-html.mjs";

test("virtual publication metadata exposes readiness without inactive English text", async () => {
  const plugin = siteLocalesPlugin({ siteDir: "site" });
  await plugin.configResolved({ root: process.cwd() });
  const code = await plugin.load(plugin.resolveId("virtual:site-locales"));
  assert.match(code, /export const localePublication/);
  assert.match(code, /readyStaticPaths/);
  assert.doesNotMatch(code, /\"nav\.home\"|\"about\.title\"/);
});

test("pre-JSON transform materializes EN fallback/constants, watches VI, and never changes source", async () => {
  const plugin = siteLocalesPlugin({ siteDir: "site" });
  assert.equal(plugin.enforce, "pre");
  await plugin.configResolved({ root: process.cwd() });
  const id = resolve("site/locales/en.json");
  const original = await readFile(id, "utf8");
  const watched = [];
  const transformed = await plugin.transform.call(
    { addWatchFile: (path) => watched.push(path) },
    original,
    id,
  );
  const actual = JSON.parse(transformed.code);
  assert.equal(actual["nav.home"], "Home");
  assert.equal(actual["header.home"], "BiBi Studio — Trang chủ");
  assert.equal(actual["gallery.image"], (await loadSiteMessages())["gallery.image"]);
  assert.ok(watched.includes(resolve("site/locales/vi.json")));
  assert.equal(await readFile(id, "utf8"), original);
  assert.equal(await plugin.transform.call({}, "invalid", resolve("unrelated.json")), null);
});

test("loader imports only configured active-site files and rejects unknown before import", async () => {
  for (const siteDir of ["site", "tests/fixtures/site-blank"]) {
    const server = await createServer({
      configFile: false,
      plugins: [siteLocalesPlugin({ siteDir })],
      resolve: { alias: { "@site": resolve(siteDir), "@": resolve("src") } },
      server: { middlewareMode: true, watch: null },
    });
    try {
      const module = await server.ssrLoadModule("/src/platform/site.ts");
      assert.deepEqual([...module.availableLocales], siteDir === "site" ? ["vi", "en"] : ["vi"]);
      assert.deepEqual(await module.loadLocaleResources("vi"), await loadSiteMessages(siteDir));
      if (siteDir === "site")
        assert.equal((await module.loadLocaleResources("en"))["nav.home"], "Home");
      for (const locale of ["../en", "fr", "constructor", ...(siteDir === "site" ? [] : ["en"])])
        await assert.rejects(module.loadLocaleResources(locale), /locale/i);
    } finally {
      await server.close();
    }
  }
});

test("compiler ignores an unconfigured malformed file and reloads changed resources", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "locale-plugin-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "locales"));
  await mkdir(join(dir, "pages"));
  await writeFile(
    join(dir, "site.config.ts"),
    'export default {name:"Example",shortName:"Ex", defaultLocale:"vi",locales:["vi"],contact:{phoneDisplay:"123"},seo:{titleSuffix:" — Ex"}};',
  );
  await writeFile(join(dir, "catalogue.config.ts"), "export default {};");
  for (const page of ["home", "about", "contact"])
    await writeFile(join(dir, `pages/${page}.tsx`), "export default () => null;");
  const messages = await loadSiteMessages();
  await writeFile(join(dir, "locales/vi.json"), JSON.stringify(messages));
  await writeFile(join(dir, "locales/fr.json"), "invalid");
  const plugin = siteLocalesPlugin({ siteDir: dir });
  const vite = { root: process.cwd() };
  await plugin.configResolved(vite);
  const loader = await plugin.load(plugin.resolveId("virtual:site-locales"));
  assert.doesNotMatch(loader, /fr.json|@site/);
  assert.match(loader, /vi.json/);
  const id = join(dir, "locales/vi.json");
  await writeFile(id, "invalid during the same operation");
  await siteHtmlPlugin(dir).configResolved(vite);
  const cached = await plugin.transform.call({ addWatchFile() {} }, "", id);
  assert.equal(JSON.parse(cached.code)["nav.home"], messages["nav.home"]);
  await writeFile(id, JSON.stringify({ ...messages, "nav.home": "Changed" }));
  await plugin.handleHotUpdate({
    file: id,
    server: { moduleGraph: { invalidateAll() {} }, ws: { send() {} } },
  });
  const result = await plugin.transform.call({ addWatchFile() {} }, "", id);
  assert.equal(JSON.parse(result.code)["nav.home"], "Changed");
  await writeFile(id, JSON.stringify({ ...messages, "nav.home": "{siteName}" }));
  await writeFile(
    join(dir, "site.config.ts"),
    'export default {name:"Updated",shortName:"Ex", defaultLocale:"vi",locales:["vi"],contact:{phoneDisplay:"123"},seo:{titleSuffix:" — Ex"}};',
  );
  const notifications = [];
  await plugin.handleHotUpdate({
    file: join(dir, "site.config.ts"),
    server: {
      moduleGraph: { invalidateAll() {} },
      ws: { send: (message) => notifications.push(message) },
    },
  });
  const changed = await plugin.transform.call({ addWatchFile() {} }, "", id);
  assert.equal(JSON.parse(changed.code)["nav.home"], "Updated");
  assert.deepEqual(notifications, [{ type: "full-reload" }]);
  const en = Object.fromEntries(Object.keys(messages).map((key) => [key, ""]));
  await writeFile(join(dir, "locales/en.json"), JSON.stringify(en));
  await writeFile(
    join(dir, "site.config.ts"),
    'export default {name:"Updated",shortName:"Ex", defaultLocale:"vi",locales:["vi","en"],contact:{phoneDisplay:"123"},seo:{titleSuffix:" — Ex"}};',
  );
  const notify = (file) =>
    plugin.handleHotUpdate({
      file,
      server: { moduleGraph: { invalidateAll() {} }, ws: { send() {} } },
    });
  await notify(join(dir, "site.config.ts"));
  const publication = async () =>
    JSON.parse(
      (await plugin.load(plugin.resolveId("virtual:site-locales"))).match(
        /localePublication = Object.freeze\((.*)\);/,
      )[1],
    );
  assert.deepEqual((await publication()).readyStaticPaths.en, []);
  en["about.title"] = "English SEO";
  en["about.description"] = "English description";
  await writeFile(join(dir, "locales/en.json"), JSON.stringify(en));
  await notify(join(dir, "locales/en.json"));
  assert.deepEqual((await publication()).readyStaticPaths.en, ["/about"]);
  const english = JSON.parse(
    (await plugin.transform.call({ addWatchFile() {} }, "", join(dir, "locales/en.json"))).code,
  );
  assert.equal(english["nav.home"], "Updated");
});
