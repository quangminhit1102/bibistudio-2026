import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { makeSeoSite, writeSeoSite, renderRobots, validateShareImages } from "./seo-site.mjs";
import { loadSiteConfig, loadSiteMessages, renderSiteHtml, siteHtmlPlugin } from "./site-html.mjs";
import { buildContentImageOverrides, readCatalogueAssets } from "./generate-content-seed.mjs";
import seoRouting from "../ops/seo-routing.cjs";
import ts from "typescript";

test("snapshot variants separate localized display from raw SEO eligibility and preserve legacy shape", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "seo-variants-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const snapshot = await writeSeoSite({ siteDir: "site", outputFile: join(dir, "site.json") });
  assert.deepEqual(snapshot.localePublication.indexableLocales, ["vi", "en"]);
  assert.deepEqual(Object.keys(snapshot.localeVariants), ["vi", "en"]);
  assert.equal(snapshot.localeVariants.vi.ogLocale, "vi_VN");
  assert.equal(snapshot.localeVariants.en.ogLocale, "en_US");
  assert.equal(
    snapshot.localeVariants.en.staticPages["/about"].title,
    `About ${snapshot.name} — Touch your heart`,
  );
  assert.deepEqual([...snapshot.localePublication.readyStaticPaths.en].sort(), [
    "/",
    "/about",
    "/blog",
    "/collections",
    "/contact",
    "/products",
  ]);
  assert.equal(Object.hasOwn(snapshot.localeVariants.en.messages, "homePage.hero.line1"), false);
  const config = await loadSiteConfig("site");
  const messages = await loadSiteMessages("site");
  const en = Object.fromEntries(Object.keys(messages).map((key) => [key, ""]));
  en["about.title"] = "English title";
  en["about.description"] = "English description";
  const variant = makeSeoSite(
    config,
    messages,
    {},
    {
      raw: { vi: messages, en },
      effective: {
        vi: messages,
        en: {
          ...messages,
          "about.title": en["about.title"],
          "about.description": en["about.description"],
        },
      },
    },
  );
  assert.deepEqual(variant.localePublication.readyStaticPaths.en, ["/about"]);
  for (const key of ["about.title", "about.description"]) {
    const raw = { vi: messages, en: { ...en, [key]: "  " } };
    assert.deepEqual(
      makeSeoSite(config, messages, {}, { raw, effective: { vi: messages, en: messages } })
        .localePublication.readyStaticPaths.en,
      [],
    );
  }
  const blank = await writeSeoSite({
    siteDir: "tests/fixtures/site-blank",
    outputFile: join(dir, "blank.json"),
  });
  assert.deepEqual(Object.keys(blank.localeVariants), ["vi"]);
  assert.deepEqual(Object.keys(blank.localePublication.readyStaticPaths), ["vi"]);
});

test("only foundation and locale descriptors extend the unchanged main f629bf6 snapshot", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "seo-main-parity-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { foundationLocales, localeVariants, localePublication, ...snapshot } = await writeSeoSite({
    siteDir: "site",
    outputFile: join(dir, "site.json"),
  });
  const config = await loadSiteConfig("site");
  assert.deepEqual(foundationLocales, {
    defaultLocale: config.defaultLocale,
    locales: config.locales,
  });
  assert.deepEqual(localeVariants.vi.staticPages, snapshot.staticPages);
  assert.deepEqual(localePublication.indexableLocales, ["vi", "en"]);
  const {
    "blog.inVietnamese": fallbackLabel,
    "header.comingSoon": comingSoon,
    "discovery.label": discoveryLabel,
    "discovery.open": discoveryOpen,
    ...originalMessages
  } = snapshot.messages;
  assert.equal(fallbackLabel, "Bằng tiếng Việt");
  assert.equal(comingSoon, "Sắp ra mắt");
  assert.equal(discoveryLabel, "Khám phá Việt Nam");
  assert.equal(discoveryOpen, "Khám phá Việt Nam, mở trong tab mới");
  assert.equal(
    JSON.stringify({ ...snapshot, messages: originalMessages }, null, 2) + "\n",
    await readFile("site/tests/fixtures/seo-main.json", "utf8"),
  );
  const legacy = JSON.parse(await readFile("site/tests/fixtures/seo-main.json", "utf8"));
  const load = async (file) =>
    import(
      "data:text/javascript;base64," +
        Buffer.from(
          ts.transpileModule(await readFile(file, "utf8"), {
            compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
          }).outputText,
        ).toString("base64")
    );
  const { buildSeoHead } = await load("backend/src/seo/model.ts");
  const { renderSeoShell } = await load("backend/src/seo/render.ts");
  const shell =
    '<!doctype html><html lang="vi"><head><title>Old</title><meta charset="utf-8"><link rel="stylesheet" href="/assets/main.css"></head><body><div id="root"></div></body></html>';
  for (const [path, kind] of [
    ["/", "home"],
    ["/products", "products"],
    ["/collections", "collections"],
    ["/blog", "blog"],
    ["/about", "about"],
    ["/contact", "contact"],
  ]) {
    const page = { kind, path, ...legacy.staticPages[path], breadcrumbs: [] };
    assert.equal(
      renderSeoShell(shell, buildSeoHead({ ...snapshot, foundationLocales }, page)),
      renderSeoShell(shell, buildSeoHead(legacy, page)),
      path,
    );
  }
});

test("every configured share image matches the release static-file rewrite and exists in public", async () => {
  const template = await readFile("ops/frontend.htaccess.template", "utf8");
  for (const siteDir of ["site", "tests/fixtures/site-blank"]) {
    const config = await loadSiteConfig(siteDir);
    const rules = seoRouting.renderSeoRouting(template, { site: { origin: config.url } });
    const filesRule = rules.match(/^\s*RewriteRule (\S+) _bibi\/\$1 \[L\]$/m);
    assert.ok(filesRule, "release routing must contain a static-file rewrite");
    const pattern = new RegExp(filesRule[1]);
    assert.equal(pattern.test("unregistered-directory/cover.jpg"), false);
    for (const image of [config.seo.ogImage, ...Object.values(config.seo.pageImages ?? {})]) {
      if (!image) continue;
      const url = new URL(typeof image === "string" ? image : image.url, config.url);
      assert.equal(
        pattern.test(url.pathname.slice(1)),
        true,
        `${url.href} must use the static-file rewrite`,
      );
      assert.equal((await stat(join("public", decodeURIComponent(url.pathname)))).isFile(), true);
    }
  }
});

test("robots retains Allow policy and emits exactly one canonical SITE_DIR sitemap in both builds", async () => {
  const source = await readFile("public/robots.txt", "utf8");
  for (const siteDir of ["site", "tests/fixtures/site-blank"]) {
    const config = await loadSiteConfig(siteDir);
    const rendered = renderRobots(
      source + "\nSitemap: https://stale.invalid/sitemap.xml\nsitemap: https://other.invalid/\n",
      config.url,
    );
    assert.equal(rendered.match(/^Sitemap:/gm).length, 1);
    assert.ok(rendered.includes(`Sitemap: ${new URL("/sitemap.xml", config.url).href}`));
    assert.doesNotMatch(rendered, /stale.invalid|other.invalid/);
    for (const line of source.split("\n").filter((line) => /^(Allow:|User-agent:)/.test(line)))
      assert.ok(rendered.includes(line));
    const plugin = siteHtmlPlugin(siteDir);
    await plugin.configResolved();
    const emitted = [];
    await plugin.generateBundle.call({ emitFile: (file) => emitted.push(file) });
    assert.deepEqual(emitted, [
      { type: "asset", fileName: "robots.txt", source: renderRobots(source, config.url) },
    ]);
  }
  assert.throws(() => renderRobots(source, "https://user:pass@example.test"), /origin/i);
  assert.throws(() => renderRobots(source, "http://example.test"), /origin/i);
  assert.throws(() => renderRobots(source, "https://example.test/base"), /origin/i);
});

test("site-snapshot-follows-SITE_DIR and packages only public normalized data", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "seo-site-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const original = process.env.SITE_DIR;
  try {
    for (const siteDir of ["site", "tests/fixtures/site-blank"]) {
      process.env.SITE_DIR = siteDir;
      const config = await loadSiteConfig();
      const messages = await loadSiteMessages();
      const outputFile = join(dir, siteDir === "site" ? "default.json" : "blank.json");
      const snapshot = await writeSeoSite({ outputFile });
      assert.deepEqual(JSON.parse(await readFile(outputFile, "utf8")), snapshot);
      assert.equal(snapshot.name, config.name);
      assert.equal(snapshot.origin, config.url);
      assert.equal(snapshot.titleSuffix, config.seo.titleSuffix);
      const imageWithoutTranslations = (image) => {
        if (!image || typeof image === "string") return image;
        const { altTranslations, ...original } = image;
        return original;
      };
      assert.deepEqual(snapshot.ogImage, imageWithoutTranslations(config.seo.ogImage));
      for (const [path, page] of Object.entries(snapshot.staticPages))
        assert.deepEqual(page.image, imageWithoutTranslations(config.seo.pageImages?.[path]));
      assert.equal(snapshot.staticPages["/about"].title, messages["about.title"]);
      assert.equal(snapshot.staticPages["/contact"].description, messages["contact.description"]);
      assert.equal(snapshot.staticPages["/products"].title, messages["products.metaTitle"]);
      assert.equal(snapshot.staticPages["/collections"].title, messages["collections.metaTitle"]);
      assert.equal(snapshot.staticPages["/blog"].title, messages["blog.metaTitle"]);
      assert.equal(snapshot.staticPages["/"].title, messages["home.title"]);
      assert.equal(snapshot.notFound.title, messages["notFound.metaTitle"]);
      assert.equal(snapshot.notFound.description, config.seo.description);
      for (const [key, value] of Object.entries(snapshot.messages))
        assert.equal(value, messages[key]);
      assert.equal(snapshot.messages["homePage.hero.label"], undefined);
      assert.deepEqual(snapshot.foundationLocales, {
        defaultLocale: config.defaultLocale,
        locales: config.locales,
      });
      assert.equal(snapshot.locale, config.defaultLocale);
      assert.equal(snapshot.admin, undefined);
      assert.equal(snapshot.fonts, undefined);
      assert.equal(JSON.stringify(snapshot).includes(resolve(".")), false);
      assert.equal(
        snapshot.imageOverrides["product:bun-bo-hue-notebook"],
        "/catalogue/notebook-bun-bo-hue.webp",
      );
      assert.equal(
        snapshot.imageOverrides["article:5-thoi-quen-viet-tay-de-song-cham-hon"],
        "/journal/slow-writing.jpg",
      );
      assert.equal(
        snapshot.imageOverrides["collection:explore-vietnam"],
        "/catalogue/collection-explore-vietnam.webp",
      );
    }
  } finally {
    if (original === undefined) delete process.env.SITE_DIR;
    else process.env.SITE_DIR = original;
  }
});

test("share image validation requires local public files and allows an unconfigured blank site", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "share-images-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "public"));
  await writeFile(join(dir, "public/share.jpg"), "image");
  const site = { origin: "https://example.test", staticPages: {}, ogImage: "/share.jpg" };
  await validateShareImages(site, dir);
  await validateShareImages({ ...site, ogImage: undefined }, dir);
  await assert.rejects(validateShareImages({ ...site, ogImage: "/missing.jpg" }, dir), /ENOENT/);
  for (const ogImage of [
    "https://other.test/share.jpg",
    "http://example.test/share.jpg",
    { url: "/share.jpg", width: 0 },
  ])
    await assert.rejects(validateShareImages({ ...site, ogImage }, dir), /Invalid share image/);
  await assert.rejects(
    validateShareImages({ ...site, staticPages: { "/": { image: "/missing.jpg" } } }, dir),
    /ENOENT/,
  );
});

test("makeSeoSite preserves optional configured contact, verification and image overrides without mutation", async () => {
  const config = await loadSiteConfig("tests/fixtures/site-blank");
  const messages = await loadSiteMessages("tests/fixtures/site-blank");
  const custom = { ...config, seo: { ...config.seo, googleSiteVerification: "owner-token" } };
  const overrides = {
    "product:same": "/a.webp",
    "article:same": "/b.jpg",
    "collection:same": "/c.webp",
  };
  const before = structuredClone({ custom, messages, overrides });
  const snapshot = makeSeoSite(custom, messages, overrides);
  assert.equal(snapshot.googleSiteVerification, "owner-token");
  assert.equal(snapshot.logo, custom.seo.logo);
  assert.equal(snapshot.contactPoint["@type"], "ContactPoint");
  assert.equal(
    snapshot.contactPoint.telephone,
    config.contact.phoneInternational ?? config.contact.phone,
  );
  assert.deepEqual(snapshot.contactPoint.availableLanguage, config.locales);
  assert.deepEqual(
    snapshot.sameAs,
    config.contact.social.map((item) => item.href),
  );
  assert.deepEqual(snapshot.imageOverrides, overrides);
  snapshot.imageOverrides["product:same"] = "/changed.webp";
  snapshot.messages["home.title"] = "Changed";
  snapshot.contactPoint.availableLanguage.push("fr");
  assert.deepEqual({ custom, messages, overrides }, before);
});

test("snapshot rejects missing messages and write errors, and never alters the rendered shell", async () => {
  const config = await loadSiteConfig("site");
  const messages = await loadSiteMessages("site");
  const broken = { ...messages };
  delete broken["about.title"];
  assert.throws(() => makeSeoSite(config, broken, {}), /about.title/);
  const shell = await readFile("cpanel.html", "utf8");
  const before = renderSiteHtml(shell, config);
  makeSeoSite(config, messages, {});
  assert.equal(renderSiteHtml(shell, config), before);
  await assert.rejects(
    writeSeoSite({ siteDir: "tests/missing-site", outputFile: "/unused" }),
    /Site config not found/,
  );
  await assert.rejects(
    writeSeoSite({ siteDir: "site", outputFile: "tests/nonexistent-parent/seo-site.json" }),
    /ENOENT/,
  );
});

test("JSON migration preserves every default SEO message and compiled site constant", async () => {
  const original = JSON.parse(
    await readFile("site/tests/fixtures/vn-output.json", "utf8"),
  ).messages;
  const config = await loadSiteConfig("site");
  const messages = makeSeoSite(config, await loadSiteMessages("site"), {}).messages;
  assert.deepEqual(
    Object.fromEntries(Object.keys(original).map((key) => [key, messages[key]])),
    original,
  );
  const raw = JSON.parse(await readFile("site/locales/vi.json", "utf8"));
  assert.equal(raw["home.title"].includes("{siteName}"), true);
});

test("image overrides reuse static source extraction, resolve asset helpers and preserve explicit empty legacy images", async () => {
  const catalogue =
    'throw new Error("never execute"); const products=[p("same","A","A","type","collection","D","D",[assetUrl(main.url)]) ,p("empty","E","E","type","collection","D","D",[])]; const collections=[{slug:"same",image:assetUrl(main.url)}];';
  const blog =
    'throw new Error("never execute"); const cover=journalImage("a.jpg");const blogPosts=[{slug:"same",coverImage:cover}];';
  const imports = 'import main from "@/assets/main.asset.json";';
  assert.deepEqual(
    buildContentImageOverrides(imports + catalogue, blog, {
      "@/assets/main.asset.json": "/catalogue/a.webp",
    }),
    {
      "product:same": "/catalogue/a.webp",
      "product:empty": "",
      "article:same": "/journal/a.jpg",
      "collection:same": "/catalogue/a.webp",
    },
  );
  assert.deepEqual(
    buildContentImageOverrides("const products=[]; const collections=[];", "const blogPosts=[];"),
    {},
  );
  assert.throws(
    () =>
      buildContentImageOverrides(
        'const products=[p("a","A","A","t","c","D","D",[runtime()])];const collections=[];',
        "const blogPosts=[];",
      ),
    /image source/,
  );
  const source = await readFile("src/data/catalogue.ts", "utf8");
  const articles = await readFile("src/data/blog.ts", "utf8");
  const real = buildContentImageOverrides(source, articles, await readCatalogueAssets(source));
  assert.match(real["collection:motivation"], /^\/catalogue\//);
  assert.equal(real["product:canh-hoa-be-be-card"], "");
});
