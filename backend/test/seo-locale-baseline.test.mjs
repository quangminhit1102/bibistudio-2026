import test, { before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { writeSeoSite } from "../../scripts/seo-site.mjs";
import { createApp } from "../dist/app.js";
import { migrateContent } from "../dist/content/schema.js";
import { seedContent } from "../dist/content/seed.js";
import { createAuthFixture } from "./helpers/auth.mjs";
import { serve } from "./helpers/http.mjs";
import { assertViIdentity } from "../../tests/fixtures/i18n-seo/head-delta.mjs";
import { withoutPublication } from "../../tests/fixtures/i18n-translations/delta.mjs";
import {
  eligiblePaths,
  ineligiblePaths,
  readyStaticPaths,
} from "../../tests/fixtures/i18n-translations/publication.mjs";

const baselineBytes = readFileSync(
  new URL("../../tests/fixtures/i18n-seo/vi-baseline.json", import.meta.url),
);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
assert.equal(
  digest(baselineBytes),
  "e420e1cb3113967d5b8e7acb2aad67248c1f5ef3184a0999d73750244342b76c",
);
const baseline = JSON.parse(baselineBytes);
const headersBytes = readFileSync(
  new URL("../../tests/fixtures/i18n-seo/vi-headers.json", import.meta.url),
);
const headerControl = JSON.parse(headersBytes);
assert.equal(
  digest(headersBytes),
  "22c32278755d5f5aba18e7d8b0b8319ece2af94500a604591e9758bf13adc4ef",
);
assert.equal(headerControl.sourceSha, baseline.sourceSha);
assert.equal(headerControl.baselineSha256, digest(baselineBytes));
let current;
before(async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pr2-current-seo-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await promisify(execFile)(
    process.execPath,
    [
      "node_modules/vite/bin/vite.js",
      "build",
      "--config",
      "vite.cpanel.config.ts",
      "--outDir",
      dir,
      "--emptyOutDir",
    ],
    { env: { ...process.env, SITE_DIR: "site" }, maxBuffer: 20 * 1024 * 1024 },
  );
  const site = await writeSeoSite({ siteDir: "site", outputFile: join(dir, "seo-site.json") });
  const shell = await readFile(join(dir, "index.html"), "utf8");
  const manifest = JSON.parse(await readFile(join(dir, ".vite/manifest.json"), "utf8"));
  const entryImports = new Set();
  const visit = (key) => {
    if (entryImports.has(key)) return;
    entryImports.add(key);
    for (const dependency of manifest[key].imports ?? []) visit(dependency);
  };
  visit("cpanel.html");
  for (const key of entryImports) {
    assert(
      !["rich-content-readiness", "content-readiness", "blog-content-adapter"].includes(
        manifest[key].name,
      ),
      "Rich body readiness entered the shell: " + key,
    );
  }
  const provider = [
    ...shell.matchAll(
      /href="(\/assets\/(?:i18next|public-path|locale-path)-[A-Za-z0-9_-]{8}\.js)"/g,
    ),
  ];
  assert.equal(provider.length, 1, "Expected exactly one provider chunk");
  assert.match(
    await readFile(join(dir, provider[0][1]), "utf8"),
    /i18next v\d/,
    "Provider chunk must contain i18next",
  );
  const { localeVariants, localePublication, ...legacy } = site;
  const expectedMessages = {
    ...baseline.site.messages,
    "blog.inVietnamese": "Bằng tiếng Việt",
    "header.comingSoon": "Sắp ra mắt",
    "discovery.label": "Khám phá Việt Nam",
    "discovery.open": "Khám phá Việt Nam, mở trong tab mới",
  };
  assert.deepEqual(
    legacy,
    {
      ...baseline.site,
      messages: expectedMessages,
    },
    "Current built VI SEO snapshot changed beyond the blog, header and discovery labels",
  );
  assert.deepEqual(localeVariants.vi.staticPages, baseline.site.staticPages);
  assert.deepEqual(localeVariants.vi.notFound, baseline.site.notFound);
  for (const [key, value] of Object.entries(localeVariants.vi.messages))
    assert.equal(value, expectedMessages[key], key);
  assert.deepEqual(localePublication.indexableLocales, ["vi", "en"]);
  assertViIdentity(baseline.shell, shell, {
    assetNames: headerControl.assetNames,
    providerPreloads: true,
  });
  current = { site, shell };
  console.log(
    "PR2_CURRENT_SNAPSHOT_SHELL_OK generated from current site/config/locales and fresh Vite build",
  );
});

function assertHeaders(response, transport, method) {
  const expected = headerControl.cases.find(
    (entry) => entry.transport === transport && entry.method === method,
  );
  assert(expected, `Missing pinned headers: ${method} ${transport}`);
  assert.deepEqual(
    Object.fromEntries(
      Object.keys(expected.headers).map((name) => [name, response.headers.get(name)]),
    ),
    expected.headers,
    `${method} ${transport} headers`,
  );
  return expected;
}

function assertLocalizedMissing(before, after, path) {
  const original = new JSDOM(before);
  const actual = new JSDOM(after);
  try {
    const doc = actual.window.document;
    const canonical = baseline.site.origin + "/en" + path;
    const previous = original.window.document.querySelector('link[rel="canonical"]').href;
    assert.equal(doc.documentElement.lang, "en");
    assert.equal(doc.querySelectorAll('link[rel="canonical"]').length, 1);
    assert.equal(doc.querySelector('link[rel="canonical"]').href, canonical);
    assert.equal(doc.querySelector('meta[property="og:url"]').content, canonical);
    assert.equal(doc.querySelector('meta[property="og:locale"]').content, "en_US");
    assert.equal(doc.querySelector('meta[name="robots"]').content, "noindex, follow");
    assert.equal(doc.querySelectorAll("link[hreflang]").length, 0);
    const englishTitle = `${path === "/blog/missing" ? "Article not found" : "Page not found"}${baseline.site.titleSuffix}`;
    const originalTitle = original.window.document.title;
    assert.equal(doc.title, englishTitle);
    assert.equal(doc.querySelector('meta[property="og:title"]').content, englishTitle);
    assert.equal(doc.querySelector('meta[name="twitter:title"]').content, englishTitle);
    const englishDescription = current.site.localeVariants.en.notFound.description;
    const escape = (value) =>
      value
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#39;");
    let normalized = after;
    for (const attribute of [
      'name="description"',
      'property="og:description"',
      'name="twitter:description"',
    ]) {
      const selector = `meta[${attribute}]`;
      assert.equal(doc.querySelectorAll(selector).length, 1);
      assert.equal(doc.querySelector(selector).content, englishDescription);
      const originalDescription = original.window.document.querySelector(selector).content;
      normalized = normalized.replace(
        `${attribute} content="${escape(englishDescription)}"`,
        `${attribute} content="${escape(originalDescription)}"`,
      );
    }
    normalized = normalized
      .replace(
        `<title data-seo="ssr">${englishTitle}</title>`,
        `<title data-seo="ssr">${originalTitle}</title>`,
      )
      .replace(
        `property="og:title" content="${englishTitle}"`,
        `property="og:title" content="${originalTitle}"`,
      )
      .replace(
        `name="twitter:title" content="${englishTitle}"`,
        `name="twitter:title" content="${originalTitle}"`,
      )
      .replace('<html lang="en">', '<html lang="vi">')
      .replace(
        `<link data-seo="ssr" rel="canonical" href="${canonical}">`,
        `<link data-seo="ssr" rel="canonical" href="${previous}">`,
      )
      .replace(
        `property="og:url" content="${canonical}"`,
        `property="og:url" content="${previous}"`,
      )
      .replace('property="og:locale" content="en_US"', 'property="og:locale" content="vi_VN"');
    assertViIdentity(before, normalized, {
      assetNames: headerControl.assetNames,
      providerPreloads: true,
    });
  } finally {
    original.window.close();
    actual.window.close();
  }
}

async function assertHttpIdentity(base, site) {
  let responses = 0;
  for (const entry of baseline.cases) {
    for (const path of [entry.path, "/api/seo/render?path=" + encodeURIComponent(entry.path)]) {
      for (const method of ["GET", "HEAD"]) {
        const response = await fetch(base + path, { method, redirect: "manual" });
        assert.equal(response.status, entry.status, `${method} ${path}`);
        assertHeaders(response, path, method);
        const body = await response.text();
        if (method === "HEAD") assert.equal(body, "");
        else
          assertViIdentity(
            entry.response,
            withoutPublication(body, {
              origin: baseline.site.origin,
              path: entry.path,
              published: site.localePublication.indexableLocales.includes("en"),
              eligible: eligiblePaths.includes(entry.path),
            }),
            {
              alternates: entry.approvedAlternates,
              assetNames: headerControl.assetNames,
              providerPreloads: true,
            },
          );
        responses++;
      }
    }
  }
  return responses;
}

test("merged-main VI raw HTTP baseline: both transports, GET/HEAD, healthy isolated DB", async (t) => {
  assert.deepEqual(
    baseline.cases.map(({ path }) => path).sort(),
    [...eligiblePaths, ...ineligiblePaths].sort(),
    "Independently declared publication paths must cover every HTTP control",
  );
  const f = await createAuthFixture(t, { visitorHistory: false });
  await migrateContent(f.pool, new URL("../content-migrations/", import.meta.url).pathname);
  await seedContent(f.pool, baseline.seed);
  for (const table of ["products", "posts"]) {
    await f.pool.query(`UPDATE ${table} SET created_at=?,updated_at=?`, [
      baseline.provenance.sqlTime,
      baseline.provenance.sqlTime,
    ]);
  }
  f.clock.set(new Date(baseline.provenance.clock));
  const start = (site) =>
    serve(
      t,
      createApp(
        { releaseId: "baseline-probe", sourceSha: baseline.sourceSha },
        { db: f.pool, clock: f.clock, seo: { ...current, site } },
      ),
    );
  const withheldSite = {
    ...current.site,
    localePublication: { ...current.site.localePublication, indexableLocales: ["vi"] },
  };
  const base = await start(withheldSite);
  const responses = await assertHttpIdentity(base, withheldSite);
  console.log(
    `PR2_VI_BASELINE_OK ${baseline.cases.length} paths; ${responses} GET/HEAD responses; both transports`,
  );
  const publishedSite = current.site;
  assert.deepEqual(publishedSite.localePublication.readyStaticPaths.en, [
    ...readyStaticPaths.slice(0, 3),
    "/blog",
    ...readyStaticPaths.slice(3),
  ]);
  const publishedBase = await start(publishedSite);
  const publishedResponses = await assertHttpIdentity(publishedBase, publishedSite);
  console.log(
    `PR3_PUBLISHED_VI_BASELINE_OK ${baseline.cases.length} paths; ${publishedResponses} GET/HEAD responses; ${eligiblePaths.length} eligible, ${ineligiblePaths.length} excluded; both transports`,
  );
  let prefixedMisses = 0;
  for (const path of [
    "/unknown",
    "/products/missing",
    "/collections/missing",
    "/blog/missing",
    "/admin",
    "/about/x",
  ]) {
    for (const transport of [
      "/en" + path,
      "/api/seo/render?path=" + encodeURIComponent("/en" + path),
    ]) {
      for (const method of ["GET", "HEAD"]) {
        const response = await fetch(base + transport, { method, redirect: "manual" });
        assert.equal(response.status, 404, `${method} ${transport}`);
        const expected = assertHeaders(response, transport, method);
        const body = await response.text();
        if (method === "HEAD") assert.equal(body, "");
        else {
          assertLocalizedMissing(expected.body, body, path);
          if (transport === "/en/unknown") {
            for (const changed of [
              body.replace(
                '<title data-seo="ssr">Page not found',
                '<title data-seo="ssr">Wrong title',
              ),
              body.replace(
                'property="og:title" content="Page not found',
                'property="og:title" content="Wrong title',
              ),
              body.replace(
                'name="twitter:title" content="Page not found',
                'name="twitter:title" content="Wrong title',
              ),
              ...[
                'name="description"',
                'property="og:description"',
                'name="twitter:description"',
              ].map((attribute) =>
                body.replace(`${attribute} content="`, `${attribute} content="Wrong description `),
              ),
              body.replace('name="description"', 'name="description" data-extra="unexpected"'),
              body.replace('<html lang="en">', '<html lang="vi">'),
              body.replace('id="root"', 'id="changed"'),
              body.replace(
                'property="og:locale" content="en_US"',
                'property="og:locale" content="vi"',
              ),
            ])
              assert.throws(() => assertLocalizedMissing(expected.body, changed, path));
          }
        }
        prefixedMisses++;
      }
    }
  }
  console.log(
    `PR2_PREFIXED_MISS_OK ${prefixedMisses} real GET/HEAD 404 responses; both transports`,
  );
});
