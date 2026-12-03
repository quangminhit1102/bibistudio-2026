import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm, cp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PNG } from "pngjs";
import { chromium } from "playwright";
import { existsSync } from "node:fs";

const visual = await import("./i18n-visual.mjs").catch((error) => {
  if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
  return {};
});

test("PR3 preserves metadata order without changing the PR2 default", () => {
  const before = '<head><title>VI</title><meta name="description" content="VI"></head>';
  const after = '<head><meta name="description" content="VI"><title>VI</title></head>';
  assert.deepEqual(visual.headParts(before, {}), visual.headParts(after, {}));
  assert.notDeepEqual(visual.headParts(before, {}, true), visual.headParts(after, {}, true));
});

test("PR3 requires its own merged-main baseline and cannot widen PR2 mode", async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.compare({ approvedPr3: true }), /pinned merged main/);
  await assert.rejects(
    f.compare({ approvedPr3: true, approvedViHead: true }),
    /cannot be combined/,
  );
});

test("paired geometry is an exact identity gate and remains visible in evidence", async (t) => {
  const f = await fixture(t);
  const geometry = [["MAIN", 0, 0, 412, 823]];
  for (const dir of [f.baseline, f.candidate])
    await writeFile(
      join(dir, "manifest.json"),
      JSON.stringify({
        ...f.manifest,
        cases: f.manifest.cases.map((entry) => ({ ...entry, geometry })),
      }),
    );
  assert.equal((await f.compare()).cases[0].geometryEquality, true);
  await writeFile(
    join(f.candidate, "manifest.json"),
    JSON.stringify({
      ...f.manifest,
      cases: f.manifest.cases.map((entry) => ({ ...entry, geometry: [["MAIN", 0, 0, 413, 823]] })),
    }),
  );
  const result = await f.compare();
  assert.equal(result.status, "DIFFERENT");
  assert(result.cases[0].differences.includes("geometry"));
});

test("non-head content cannot disappear through HTML parser repair", async (t) => {
  const f = await fixture(t);
  for (const field of ["head", "response"]) {
    const old = "<head><title>VN</title></head>";
    const changed = "<head><title>VN</title><p>EVIL</p><script>alert(1)</script></head>";
    await writeFile(join(f.baseline, field + ".html"), old);
    await writeFile(join(f.candidate, field + ".html"), changed);
    await assert.rejects(f.compare(), /outside head/);
    await writeFile(join(f.candidate, field + ".html"), old);
  }
});

test("ambiguous hyphenated basenames never collapse into a different bundle", async (t) => {
  const f = await fixture(t);
  const tag = (path) => `<script type="module" src="${path}"></script>`;
  await writeFile(join(f.baseline, "head.html"), tag("/assets/x-y-123456.js"));
  await writeFile(join(f.candidate, "head.html"), tag("/assets/x-12345678.js"));
  expectDifferent(await f.compare());
});

test("loopback asset ports require exact declared full-URL identities", async (t) => {
  const f = await fixture(t);
  const oldUrl = "http://127.0.0.1:45679/assets/lazy-12345678.js";
  const newUrl = "http://127.0.0.1:46675/assets/lazy-12345678.js";
  const tag = (url) => `<link rel="modulepreload" as="script" crossorigin="" href="${url}">`;
  await writeFile(
    join(f.baseline, "manifest.json"),
    JSON.stringify({ ...f.manifest, baseUrl: "http://127.0.0.1:45679" }),
  );
  await writeFile(
    join(f.candidate, "manifest.json"),
    JSON.stringify({ ...f.manifest, baseUrl: "http://127.0.0.1:46675" }),
  );
  await writeFile(join(f.baseline, "head.html"), tag(oldUrl));
  await writeFile(join(f.candidate, "head.html"), tag(newUrl));
  expectDifferent(await f.compare());
  await assert.rejects(f.compare({ replacements: { [oldUrl]: newUrl } }), /identities/);
  const identities = {
    replacements: { [oldUrl]: "/assets/lazy-12345678.js" },
    candidateReplacements: { [newUrl]: "/assets/lazy-12345678.js" },
  };
  assert.equal((await f.compare(identities)).status, "MATCH");
  await writeFile(join(f.candidate, "head.html"), tag(newUrl).replace('as="script"', 'as="style"'));
  expectDifferent(await f.compare(identities));
});

test("dynamic preloads need separate exact URL identities on both capture sides", async (t) => {
  const f = await fixture(t);
  const oldUrl = "http://127.0.0.1:45679/assets/lazy-12345678.js";
  const newUrl = "http://127.0.0.1:46675/assets/lazy-abcdef12.js";
  const addedUrl = "http://127.0.0.1:46675/assets/locale-12345678.js";
  const tag = (url) => `<link rel="modulepreload" as="script" crossorigin="" href="${url}">`;
  await writeFile(
    join(f.baseline, "manifest.json"),
    JSON.stringify({ ...f.manifest, baseUrl: "http://127.0.0.1:45679" }),
  );
  await writeFile(
    join(f.candidate, "manifest.json"),
    JSON.stringify({ ...f.manifest, baseUrl: "http://127.0.0.1:46675" }),
  );
  await writeFile(join(f.baseline, "head.html"), tag(oldUrl));
  await writeFile(join(f.candidate, "head.html"), tag(newUrl) + tag(addedUrl));
  const replacements = { [oldUrl]: "/assets/lazy-12345678.js" };
  const candidateReplacements = {
    [newUrl]: "/assets/lazy-abcdef12.js",
    [addedUrl]: "/assets/locale-12345678.js",
  };
  expectDifferent(await f.compare());
  expectDifferent(await f.compare({ replacements }));
  const result = await f.compare({ replacements, candidateReplacements });
  assert.equal(result.status, "MATCH");
  assert.deepEqual(result.candidateReplacements, candidateReplacements);
  assert.deepEqual(result.cases[0].assetChanges.head.added, [tag("/assets/locale-BUILDHASH.js")]);
  await writeFile(
    join(f.candidate, "head.html"),
    tag(newUrl) + tag(addedUrl).replace('as="script"', 'as="style"'),
  );
  expectDifferent(await f.compare({ replacements, candidateReplacements }));
  await assert.rejects(f.compare({ candidateReplacements: { VN: "EN" } }), /identities/);
  await assert.rejects(
    f.compare({
      candidateReplacements: {
        "https://other.test/assets/locale-12345678.js": "/assets/locale-12345678.js",
      },
    }),
    /capture-origin/,
  );
  await assert.rejects(
    f.compare({
      candidateReplacements: {
        "http://127.0.0.1:46675/foo/assets/locale-12345678.js": "/assets/locale-12345678.js",
      },
    }),
  );
  await assert.rejects(
    f.compare({
      candidateReplacements: {
        [newUrl]: "/assets/changed-abcdef12.js",
      },
    }),
    /exact asset path/,
  );
});

for (const [name, before, after, candidateMap] of [
  [
    "foreign script",
    '<script src="a.js"></script>',
    '<script src="https://cdn.test/b.js"></script>',
    { "https://cdn.test/b.js": "a.js" },
  ],
  [
    "favicon",
    '<link rel="icon" href="/old.svg">',
    '<link rel="icon" href="/new.svg">',
    { "/new.svg": "/old.svg" },
  ],
]) {
  for (const side of ["replacements", "candidateReplacements"]) {
    test(`${side} rejects the changed ${name} masking probe`, async (t) => {
      const f = await fixture(t);
      await writeFile(join(f.baseline, "head.html"), before);
      await writeFile(join(f.candidate, "head.html"), after);
      const mappings =
        side === "candidateReplacements"
          ? candidateMap
          : Object.fromEntries(Object.entries(candidateMap).map(([from, to]) => [to, from]));
      await assert.rejects(f.compare({ [side]: mappings }), /identities/);
    });
  }
}

for (const side of ["replacements", "candidateReplacements"]) {
  for (const field of ["head", "response"]) {
    test(`${side} cannot rewrite non-asset ${field} nodes even with valid identities`, async (t) => {
      const f = await fixture(t);
      const absolute = "http://127.0.0.1:45679/assets/app-12345678.js";
      const relative = "/assets/app-12345678.js";
      await Promise.all(
        [f.baseline, f.candidate].map((dir) =>
          writeFile(
            join(dir, "manifest.json"),
            JSON.stringify({ ...f.manifest, baseUrl: "http://127.0.0.1:45679" }),
          ),
        ),
      );
      const wrap = (path) => `<head><title>${path}</title><link rel="icon" href="${path}"></head>`;
      await writeFile(
        join(f.baseline, field + ".html"),
        wrap(side === "replacements" ? absolute : relative),
      );
      await writeFile(
        join(f.candidate, field + ".html"),
        wrap(side === "replacements" ? relative : absolute),
      );
      const result = await f.compare({ [side]: { [absolute]: relative } });
      assert.equal(result.status, "DIFFERENT");
      assert.ok(result.cases[0].differences.includes(field));
    });
  }
}

test("valid asset identities cannot rewrite body strings or other asset attributes", async (t) => {
  const f = await fixture(t);
  const absolute = "http://127.0.0.1:45679/assets/app-12345678.js";
  const relative = "/assets/app-12345678.js";
  await writeFile(
    join(f.candidate, "manifest.json"),
    JSON.stringify({ ...f.manifest, baseUrl: "http://127.0.0.1:45679" }),
  );
  await writeFile(
    join(f.baseline, "response.html"),
    `<head><title>VN</title></head><body>${relative}</body>`,
  );
  await writeFile(
    join(f.candidate, "response.html"),
    `<head><title>VN</title></head><body>${absolute}</body>`,
  );
  const options = { candidateReplacements: { [absolute]: relative } };
  let result = await f.compare(options);
  assert.equal(result.status, "DIFFERENT");
  assert.deepEqual(result.cases[0].differences, ["response"]);
  const tag = (path) => `<script type="module" crossorigin="${path}" src="${path}"></script>`;
  await writeFile(join(f.baseline, "head.html"), tag(relative));
  await writeFile(join(f.candidate, "head.html"), tag(absolute));
  result = await f.compare(options);
  assert.ok(result.cases[0].differences.includes("head"));
});

test("font fixture pins archived remote stylesheets and fonts with byte validation", async (t) => {
  const f = await fixture(t);
  assert.equal(typeof visual.loadFontFixture, "function");
  const { createHash } = await import("node:crypto");
  const bytes = Buffer.from("pinned-font-bytes");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await mkdir(join(f.baseline, "resources"));
  await writeFile(join(f.baseline, "resources", sha256), bytes);
  f.manifest.baseUrl = "http://127.0.0.1:45679";
  f.manifest.resources = [
    {
      type: "font",
      url: "https://fonts.example/font.woff2",
      status: 200,
      contentType: "font/woff2",
      sha256,
    },
    {
      type: "stylesheet",
      url: "https://fonts.example/css",
      status: 200,
      contentType: "text/css",
      sha256,
    },
    {
      type: "stylesheet",
      url: f.manifest.baseUrl + "/assets/app.css",
      status: 200,
      sha256: "not-an-external-font",
    },
  ];
  const file = join(f.baseline, "manifest.json");
  await writeFile(file, JSON.stringify(f.manifest));
  const fontFixture = await visual.loadFontFixture(file);
  assert.equal(fontFixture.resources.size, 2);
  assert.deepEqual(fontFixture.resources.get("https://fonts.example/font.woff2").body, bytes);
  assert.match(fontFixture.sha256, /^[a-f0-9]{64}$/);
  assert.equal((await visual.loadFontFixture(file)).sha256, fontFixture.sha256);
  await writeFile(join(f.baseline, "resources", sha256), "changed");
  await assert.rejects(visual.loadFontFixture(file), /hash mismatch/);
  await rm(join(f.baseline, "resources", sha256));
  await assert.rejects(visual.loadFontFixture(file), /ENOENT/);
  f.manifest.resources = [];
  await writeFile(file, JSON.stringify(f.manifest));
  assert.equal((await visual.loadFontFixture(file)).resources.size, 0);
  await assert.rejects(visual.loadFontFixture(join(f.baseline, "missing.json")), /ENOENT/);
});

test("screenshots exclude the native blinking caret without disabling application animations", async () => {
  const calls = [];
  assert.equal(typeof visual.captureScreenshot, "function");
  const page = { screenshot: async (options) => calls.push(options) };
  await visual.captureScreenshot(page, "search.png");
  assert.deepEqual(calls, [
    {
      path: "search.png",
      animations: "allow",
      caret: "initial",
      style: "input, textarea, [contenteditable] { caret-color: transparent !important; }",
    },
  ]);
});

for (const [name, tag] of [
  [
    "foreign origin",
    '<script type="module" src="https://other.test/assets/app-12345678.js"></script>',
  ],
  ["nested assets path", '<script type="module" src="/foo/assets/app-12345678.js"></script>'],
  ["stylesheet media", '<link rel="stylesheet" href="/assets/app-12345678.css" media="print">'],
  ["inline asset script", '<script type="module" src="/assets/app-12345678.js">alert(1)</script>'],
  ["removed stylesheet", ""],
]) {
  test(`head assets reject ${name}`, async (t) => {
    const f = await fixture(t);
    const base = name.includes("stylesheet")
      ? '<link rel="stylesheet" href="/assets/app-12345678.css">'
      : '<script type="module" src="/assets/app-12345678.js"></script>';
    await writeFile(join(f.baseline, "head.html"), "<title>VN</title>" + base);
    await writeFile(join(f.candidate, "head.html"), "<title>VN</title>" + tag);
    expectDifferent(await f.compare());
  });
}

function expectDifferent(result) {
  assert.equal(result.status, "DIFFERENT");
  assert.ok(result.cases[0].differences.includes("head"));
}

test("only hashed filenames normalize; removals require exact declared tags", async (t) => {
  const f = await fixture(t);
  const tag = '<link rel="stylesheet" href="/assets/entry-12345678.css">';
  await writeFile(join(f.baseline, "head.html"), tag);
  await writeFile(join(f.candidate, "head.html"), tag.replace("12345678", "abcdef12"));
  assert.equal((await f.compare()).status, "MATCH");
  await writeFile(join(f.candidate, "head.html"), "");
  expectDifferent(await f.compare());
  assert.equal(
    (await f.compare({ declaredAssetRemovals: [tag.replace("12345678", "BUILDHASH")] })).status,
    "MATCH",
  );
});

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "i18n-comparator-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const baseline = join(root, "baseline"),
    candidate = join(root, "candidate");
  const pixel = new PNG({ width: 2, height: 2 });
  pixel.data.fill(255);
  const markup =
    '<main class="page"><h1>Hello <em>VN</em></h1><a href="/products">Go</a><img src="/a.webp" alt="A" loading="lazy"></main>';
  const manifest = {
    schema: 1,
    sourceSha: "a".repeat(40),
    environment: {
      chromeSha256: "chrome",
      fixtureIdentity: "seed",
      mediaIdentity: "media",
      fontsSha256: "fonts",
    },
    cases: [
      {
        key: "/:mobile:initial",
        path: "/",
        device: "mobile",
        state: "initial",
        viewport: { width: 412, height: 823 },
        files: {
          response: "response.html",
          head: "head.html",
          dom: "dom.html",
          screenshot: "view.png",
        },
        readiness: { fonts: "loaded", images: [] },
        errors: [],
      },
    ],
  };
  for (const dir of [baseline, candidate]) {
    await mkdir(dir);
    await Promise.all([
      writeFile(join(dir, "manifest.json"), JSON.stringify(manifest)),
      writeFile(join(dir, "response.html"), '<script src="/assets/a.js"></script>'),
      writeFile(join(dir, "head.html"), "<title>VN</title>"),
      writeFile(join(dir, "dom.html"), markup),
      writeFile(join(dir, "view.png"), PNG.sync.write(pixel)),
    ]);
  }
  const compare = (options) =>
    visual.compareCaptures(baseline, candidate, join(root, "result"), options);
  return { baseline, candidate, compare, markup, manifest, pixel };
}

test("approved VI head comparison is pinned to main and cannot hide mixed or unrelated changes", async (t) => {
  const f = await fixture(t);
  const frozen = JSON.parse(
    await readFile(new URL("../tests/fixtures/i18n-seo/vi-baseline.json", import.meta.url), "utf8"),
  );
  const before =
    '<head><title>VN</title><meta property="og:locale" content="vi"><script type="application/ld+json">{"@type":"WebPage","name":"VN"}</script><script type="application/ld+json">{"@type":"Organization","name":"VN"}</script></head>';
  const after = before
    .replace('content="vi"', 'content="vi_VN"')
    .replace('"@type":"WebPage","name":"VN"}', '"@type":"WebPage","name":"VN","inLanguage":"vi"}');
  for (const [dir, head] of [
    [f.baseline, before],
    [f.candidate, after],
  ]) {
    const manifest = {
      ...f.manifest,
      sourceSha: dir === f.baseline ? frozen.sourceSha : "b".repeat(40),
    };
    manifest.cases = manifest.cases.map((entry) => ({
      ...entry,
      files: { ...entry.files, clientHead: "client-head.html" },
    }));
    await writeFile(join(dir, "manifest.json"), JSON.stringify(manifest));
    await writeFile(join(dir, "head.html"), head);
    await writeFile(join(dir, "client-head.html"), head);
    await writeFile(
      join(dir, "response.html"),
      '<html lang="vi">' + head + "<body>Untouched</body></html>",
    );
  }
  expectDifferent(await f.compare());
  assert.equal((await f.compare({ approvedViHead: true })).status, "MATCH");
  for (const changed of [
    after.replace("<title>VN", "<title>Changed"),
    after.replace('content="vi_VN"', 'content="vi"'),
    after.replace('"inLanguage":"vi"', '"inLanguage":"en"'),
    after.replace(
      '"@type":"Organization","name":"VN"',
      '"@type":"Organization","name":"VN","inLanguage":"vi"',
    ),
    after.replace("</head>", '<meta name="robots" content="noindex"></head>'),
    after.replace("</head>", '<link rel="canonical" href="https://example.test/changed"></head>'),
    after.replace(
      "</head>",
      '<link rel="alternate" hreflang="en" href="https://example.test/en"></head>',
    ),
  ]) {
    for (const field of ["head.html", "client-head.html", "response.html"]) {
      const original = await readFile(join(f.candidate, field), "utf8");
      await writeFile(
        join(f.candidate, field),
        field === "response.html"
          ? '<html lang="vi">' + changed + "<body>Untouched</body></html>"
          : changed,
      );
      const rejected = await f.compare({ approvedViHead: true });
      assert.equal(rejected.status, "DIFFERENT");
      assert.ok(
        rejected.cases[0].differences.includes(
          field === "client-head.html" ? "clientHead" : field.split(".")[0],
        ),
      );
      await writeFile(join(f.candidate, field), original);
    }
  }
  const response = await readFile(join(f.candidate, "response.html"), "utf8");
  await writeFile(join(f.candidate, "response.html"), response.replace('lang="vi"', 'lang="en"'));
  assert.equal((await f.compare({ approvedViHead: true })).status, "DIFFERENT");
  await writeFile(join(f.candidate, "response.html"), response);
  await writeFile(join(f.candidate, "dom.html"), f.markup.replace("Hello", "Changed"));
  assert.equal((await f.compare({ approvedViHead: true })).status, "DIFFERENT");
  await writeFile(join(f.candidate, "dom.html"), f.markup);
  const changedPixel = PNG.sync.read(PNG.sync.write(f.pixel));
  changedPixel.data[0] = 0;
  await writeFile(join(f.candidate, "view.png"), PNG.sync.write(changedPixel));
  assert.equal((await f.compare({ approvedViHead: true })).cases[0].changedPixels, 1);
  await writeFile(join(f.baseline, "manifest.json"), JSON.stringify(f.manifest));
  await assert.rejects(f.compare({ approvedViHead: true }), /main|baseline/i);
});

test("approved inline route-head language pins the entire root DOM and upgrades every page script", async (t) => {
  const f = await fixture(t);
  const frozen = JSON.parse(
    await readFile(new URL("../tests/fixtures/i18n-seo/vi-baseline.json", import.meta.url)),
  );
  await writeFile(
    join(f.baseline, "manifest.json"),
    JSON.stringify({ ...f.manifest, sourceSha: frozen.sourceSha }),
  );
  const script = (text) => `<script type="application/ld+json">${text}</script>`;
  const breadcrumb = script('{"@type":"BreadcrumbList","itemListElement":[]}');
  const product = script('{"@type":"Product","name":"VN"}');
  const organization = script('{"@type":"Organization","name":"VN"}');
  const website = script('{"@type":"WebSite","inLanguage":"vi"}');
  const page = script('{"@type":"CollectionPage","name":"VN"}');
  const article = script('{"@type":"Article","headline":"VN"}');
  const pageVi = script('{"@type":"CollectionPage","name":"VN","inLanguage":"vi"}');
  const articleVi = script('{"@type":"Article","headline":"VN","inLanguage":"vi"}');
  const body = '<main class="same"><p>Visible VN</p></main></div>';
  const prefix = '<div id="root">' + breadcrumb + product + organization + website;
  const before = prefix + page + article + body;
  const after = prefix + pageVi + articleVi + body;
  await writeFile(join(f.baseline, "dom.html"), before);
  await writeFile(join(f.candidate, "dom.html"), after);
  assert.equal((await f.compare()).status, "DIFFERENT");
  assert.equal((await f.compare({ approvedViHead: true })).status, "MATCH");
  for (const changed of [
    after.replace("Visible VN", "Visible EN"),
    after.replace('class="same"', 'class="changed"'),
    after.replace('id="root"', 'id="other"'),
    after.replace(
      pageVi,
      pageVi.replace('type="application/ld+json"', 'type="application/ld+json" id="new"'),
    ),
    after.replace(pageVi, ""),
    after.replace(pageVi, pageVi + pageVi),
    prefix + articleVi + pageVi + body,
    prefix + pageVi + body.replace("</main>", articleVi + "</main>"),
    prefix + "<div>" + pageVi + articleVi + "</div>" + body,
    after.replace(pageVi, page),
    after.replace(articleVi, article),
    after.replace('"inLanguage":"vi"', '"inLanguage":"en"'),
    after.replace('"name":"VN","inLanguage"', '"name":"EN","inLanguage"'),
    after.replace(product, script('{"@type":"Product","name":"VN","inLanguage":"vi"}')),
    after.replace(organization, script('{"@type":"Organization","name":"VN","inLanguage":"vi"}')),
    after.replace(
      breadcrumb,
      script('{"@type":"BreadcrumbList","itemListElement":[],"inLanguage":"vi"}'),
    ),
    after.replace(pageVi, pageVi.replace('{"@type"', '{ "@type"')),
    after.replace(pageVi, pageVi + "\n"),
  ]) {
    await writeFile(join(f.candidate, "dom.html"), changed);
    const rejected = await f.compare({ approvedViHead: true });
    assert.equal(rejected.status, "DIFFERENT", changed);
    assert.ok(rejected.cases[0].differences.includes("dom"));
  }
  for (const unchanged of [before, '<div id="root"><main>Empty head</main></div>']) {
    await writeFile(join(f.baseline, "dom.html"), unchanged);
    await writeFile(join(f.candidate, "dom.html"), unchanged);
    assert.equal((await f.compare({ approvedViHead: true })).status, "MATCH");
  }
  for (const [left, right] of [
    [
      '<div id="root"><main>' + page + "</main></div>",
      '<div id="root"><main>' + pageVi + "</main></div>",
    ],
    [
      '<div id="root"><p>Before</p>' + page + "</div>",
      '<div id="root"><p>Before</p>' + pageVi + "</div>",
    ],
    [
      '<div id="root">' + page.replace("<script ", '<script id="other" ') + "</div>",
      '<div id="root">' + pageVi.replace("<script ", '<script id="other" ') + "</div>",
    ],
  ]) {
    await writeFile(join(f.baseline, "dom.html"), left);
    await writeFile(join(f.candidate, "dom.html"), right);
    const rejected = await f.compare({ approvedViHead: true });
    assert.equal(rejected.status, "DIFFERENT");
    assert.ok(rejected.cases[0].differences.includes("dom"));
  }
});

for (const boundary of [
  {
    name: "start anchor",
    open: '\n<div id="root">',
    first:
      '<script type="application/ld+json">[{"@type":"Thing","name":"Body-owned graph"}]</script>',
    gap: "",
    attribute: "",
  },
  {
    name: "attributes after type",
    open: '<div id="root">',
    first: "",
    gap: "",
    attribute: ' data-owner="body"',
  },
  {
    name: "non-greedy script body",
    open: '<div id="root">',
    first:
      '<script type="application/ld+json">{"@type":"BreadcrumbList","itemListElement":[]}</script>',
    gap: '<script type="text/plain">Body-owned boundary</script>',
    attribute: "",
  },
  {
    name: "root identity",
    open: "<div>",
    first:
      '<script type="application/ld+json">[{"@type":"Thing","name":"Body-owned graph"}]</script>',
    gap: "",
    attribute: "",
  },
  {
    name: "whitespace between scripts",
    open: '<div id="root">',
    first:
      '<script type="application/ld+json">{"@type":"BreadcrumbList","itemListElement":[]}</script>',
    gap: "\n",
    attribute: "",
  },
]) {
  test(`shared odd-shape inline route-head boundary: ${boundary.name}`, async (t) => {
    const f = await fixture(t);
    const frozen = JSON.parse(
      await readFile(
        new URL("../tests/fixtures/i18n-seo/vi-baseline.json", import.meta.url),
        "utf8",
      ),
    );
    await writeFile(
      join(f.baseline, "manifest.json"),
      JSON.stringify({ ...f.manifest, sourceSha: frozen.sourceSha }),
    );
    const openScript = '<script type="application/ld+json"' + boundary.attribute + ">";
    const prefix = boundary.open + boundary.first + boundary.gap + openScript;
    const suffix = '</script><main class="same">Visible VN</main></div>';
    const before = prefix + '{"@type":"CollectionPage","name":"VN"}' + suffix;
    const after = prefix + '{"@type":"CollectionPage","name":"VN","inLanguage":"vi"}' + suffix;
    await writeFile(join(f.baseline, "dom.html"), before);
    await writeFile(join(f.candidate, "dom.html"), before);
    assert.equal((await f.compare({ approvedViHead: true })).status, "MATCH");
    await writeFile(join(f.candidate, "dom.html"), after);
    const rejected = await f.compare({ approvedViHead: true });
    assert.equal(rejected.status, "DIFFERENT");
    assert.ok(rejected.cases[0].differences.includes("dom"));
  });
}

test("shared capture seed preserves artifact provenance and permits only empty EN SEO defaults", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "i18n-shared-seed-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "backend"));
  await mkdir(join(root, "frontend"));
  await writeFile(join(root, "manifest.json"), JSON.stringify({ sourceSha: "a".repeat(40) }));
  const source = { products: [{ name: "VN", seoTitle: "VI" }], posts: [] };
  const packaged = {
    products: [{ ...source.products[0], seoTitleEn: "", seoDescriptionEn: "" }],
    posts: [],
  };
  const shared = join(root, "shared.json");
  await writeFile(shared, JSON.stringify(source));
  await writeFile(join(root, "backend/content-seed.json"), JSON.stringify(packaged));
  const result = await visual.createFixtureManifest({
    artifactDir: root,
    sourceRoot: root,
    seedInput: shared,
  });
  assert.equal(result.seedInput, shared);
  assert.equal(result.seedCompatibility, "empty-product-en-seo-defaults");
  assert.notEqual(result.seedSha256, result.artifactSeedSha256);
  for (const mutation of [
    { name: "Changed", seoTitle: "VI" },
    { ...source.products[0], seoTitleEn: "Nonempty" },
  ]) {
    await writeFile(shared, JSON.stringify({ ...source, products: [mutation] }));
    await assert.rejects(
      visual.createFixtureManifest({ artifactDir: root, sourceRoot: root, seedInput: shared }),
      /seed/i,
    );
  }
});

test("self comparison records exact zero differences and writes evidence", async (t) => {
  assert.equal(typeof visual.compareCaptures, "function");
  const f = await fixture(t);
  const result = await f.compare();
  assert.equal(result.status, "MATCH");
  assert.equal(result.cases[0].changedPixels, 0);
  assert.deepEqual(result.cases[0].differences, []);
});

for (const [name, mutate] of [
  ["one space", (s) => s.replace("Hello ", "Hello  ")],
  ["class", (s) => s.replace('class="page"', 'class="other"')],
  ["href", (s) => s.replace('href="/products"', 'href="/en/products"')],
  ["image attribute", (s) => s.replace('loading="lazy"', 'loading="eager"')],
  [
    "heading node boundary",
    (s) => s.replace("Hello <em>VN</em>", "<span>Hello </span><em>VN</em>"),
  ],
]) {
  test(`comparison rejects changed ${name}`, async (t) => {
    assert.equal(typeof visual.compareCaptures, "function");
    const f = await fixture(t);
    await writeFile(join(f.candidate, "dom.html"), mutate(f.markup));
    const result = await f.compare();
    assert.equal(result.status, "DIFFERENT");
    assert.deepEqual(result.cases[0].differences, ["dom"]);
  });
}

test("one changed pixel fails even when DOM matches", async (t) => {
  assert.equal(typeof visual.compareCaptures, "function");
  const f = await fixture(t);
  f.pixel.data[0] = 0;
  await writeFile(join(f.candidate, "view.png"), PNG.sync.write(f.pixel));
  const result = await f.compare();
  assert.equal(result.status, "DIFFERENT");
  assert.equal(result.cases[0].changedPixels, 1);
  assert.deepEqual(result.cases[0].differences, ["pixels"]);
});

test("hashed bundle assets are recorded; non-asset head nodes and response bodies stay exact", async (t) => {
  assert.equal(typeof visual.compareCaptures, "function");
  const f = await fixture(t);
  await writeFile(join(f.candidate, "response.html"), '<script src="/assets/b.js"></script>');
  assert.equal((await f.compare()).status, "DIFFERENT");
  await assert.rejects(
    f.compare({ replacements: { "/assets/a.js": "/assets/b.js" } }),
    /identities/,
  );
  const baselineHead =
    '<head><title>VN</title><link rel="stylesheet" href="/assets/a-12345678.css"><script type="module" src="/assets/a-12345678.js"></script></head>';
  const candidateHead =
    '<head><title>VN</title><link rel="stylesheet" href="/assets/a-abcdef12.css"><script type="module" src="/assets/a-abcdef12.js"></script><link rel="modulepreload" href="/assets/i18next.js"></head>';
  await writeFile(join(f.baseline, "head.html"), baselineHead);
  await writeFile(join(f.candidate, "head.html"), candidateHead);
  await writeFile(
    join(f.baseline, "response.html"),
    "<html>" + baselineHead + "<body></body></html>",
  );
  await writeFile(
    join(f.candidate, "response.html"),
    "<html>" + candidateHead + "<body></body></html>",
  );
  const options = {};
  const result = await f.compare(options);
  assert.equal(result.status, "MATCH");
  assert.equal(result.cases[0].assetChanges.head.added.length, 1);
  assert.equal(result.cases[0].assetChanges.head.removed.length, 0);
  assert.match(
    await readFile(join(f.baseline, "../result/head-assets.json"), "utf8"),
    /i18next.js/,
  );
  await writeFile(join(f.candidate, "head.html"), "<title>EN</title>");
  assert.deepEqual((await f.compare(options)).cases[0].differences, ["head"]);
});

for (const [name, tag] of [
  ["plain module", '<script type="module" src="/assets/new.js"></script>'],
  ["plain preload", '<link rel="modulepreload" href="/assets/new.js">'],
  ["plain stylesheet", '<link rel="stylesheet" href="/assets/new.css">'],
]) {
  test(`new ${name} asset is retained and accepted`, async (t) => {
    const f = await fixture(t);
    await writeFile(join(f.candidate, "head.html"), "<title>VN</title>" + tag);
    const result = await f.compare();
    assert.equal(result.status, "MATCH");
    assert.deepEqual(result.cases[0].assetChanges.head.added, [tag]);
  });
}

for (const [name, tag] of [
  ["stylesheet media", '<link rel="stylesheet" href="/assets/new.css" media="print">'],
  ["preload media", '<link rel="modulepreload" href="/assets/new.js" media="print">'],
  ["inline script", '<script type="module" src="/assets/new.js">alert(1)</script>'],
  ["event handler", '<script type="module" src="/assets/new.js" onload="alert(1)"></script>'],
  ["unclosed script", '<script type="module" src="/assets/new.js">'],
  ["non-module script", '<script src="/assets/new.js"></script>'],
]) {
  test(`new asset with ${name} is rejected`, async (t) => {
    const f = await fixture(t);
    await writeFile(join(f.candidate, "head.html"), "<title>VN</title>" + tag);
    expectDifferent(await f.compare());
  });
}

test("empty, mismatched, unsafe or incomplete captures fail closed", async (t) => {
  assert.equal(typeof visual.compareCaptures, "function");
  const f = await fixture(t);
  for (const manifest of [
    { ...f.manifest, cases: [] },
    { ...f.manifest, environment: { ...f.manifest.environment, fixtureIdentity: "other" } },
    { ...f.manifest, cases: [{ ...f.manifest.cases[0], key: "missing-state" }] },
    {
      ...f.manifest,
      cases: [
        { ...f.manifest.cases[0], files: { ...f.manifest.cases[0].files, dom: "../escape" } },
      ],
    },
  ]) {
    await writeFile(join(f.candidate, "manifest.json"), JSON.stringify(manifest));
    await assert.rejects(f.compare());
  }
  await writeFile(join(f.candidate, "manifest.json"), JSON.stringify(f.manifest));
  await rm(join(f.candidate, "dom.html"));
  await assert.rejects(f.compare());
});

test("browser errors and image/font readiness failures cannot produce MATCH", async (t) => {
  assert.equal(typeof visual.compareCaptures, "function");
  const f = await fixture(t);
  f.manifest.cases[0].errors.push({ type: "pageerror", message: "broken" });
  await writeFile(join(f.candidate, "manifest.json"), JSON.stringify(f.manifest));
  assert.equal((await f.compare()).status, "DIFFERENT");
  assert.equal(
    JSON.parse(await readFile(join(f.candidate, "manifest.json"))).cases[0].errors.length,
    1,
  );
  f.manifest.cases[0].errors = [];
  for (const readiness of [
    { fonts: "loading", images: [] },
    { fonts: "loaded", images: [{ complete: false, naturalWidth: 0 }] },
    { fonts: "loaded", images: [{ complete: true, naturalWidth: 0 }] },
  ]) {
    f.manifest.cases[0].readiness = readiness;
    await writeFile(join(f.candidate, "manifest.json"), JSON.stringify(f.manifest));
    const result = await f.compare();
    assert.equal(result.status, "DIFFERENT");
    assert.deepEqual(result.cases[0].differences, ["readiness"]);
  }
});

test("redirect archival records headers without trying to read a nonexistent body", async () => {
  assert.equal(typeof visual.responseResource, "function");
  const result = await visual.responseResource({
    status: () => 302,
    url: () => "https://example.test/redirect",
    headers: () => ({ location: "/final" }),
    request: () => ({ resourceType: () => "document" }),
    body: () => {
      throw new Error("Redirect has no body");
    },
  });
  assert.equal(result.status, 302);
  assert.equal(result.location, "/final");
  assert.equal(result.body, null);
});

test("fixture command derives persistent provenance from the packaged artifact", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "i18n-fixture-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "frontend/assets"), { recursive: true });
  await mkdir(join(dir, "backend"));
  await writeFile(join(dir, "manifest.json"), JSON.stringify({ sourceSha: "a".repeat(40) }));
  await writeFile(join(dir, "backend/content-seed.json"), "{}");
  await writeFile(join(dir, "frontend/assets/font.woff2"), "font");
  await writeFile(join(dir, "frontend/assets/unused.jpeg"), "legacy-unindexed");
  const fixture = await visual.createFixtureManifest({ artifactDir: dir, sourceRoot: dir });
  assert.equal(fixture.sourceSha, "a".repeat(40));
  assert.equal(fixture.mediaFiles, 1);
  assert.match(fixture.fixtureIdentity, /^[a-f0-9]{64}$/);
  assert.match(fixture.mediaIdentity, /^[a-f0-9]{64}$/);
  await rm(join(dir, "backend/content-seed.json"));
  await assert.rejects(
    visual.createFixtureManifest({ artifactDir: dir, sourceRoot: dir }),
    /ENOENT/,
  );
});

test(
  "capture waits for finite CSS effects without disabling infinite motion",
  { timeout: 10000, skip: !existsSync(chromium.executablePath()) },
  async () => {
    assert.equal(typeof visual.settleMotion, "function");
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent(
        '<style>@keyframes fade{from{opacity:0}to{opacity:1}}#finite{animation:fade 150ms forwards}#infinite{animation:fade 1s infinite}</style><div id="finite">Finite</div><div id="infinite">Infinite</div>',
      );
      await visual.settleMotion(page);
      assert.equal(
        await page.locator("#finite").evaluate((node) => getComputedStyle(node).opacity),
        "1",
      );
      assert.equal(
        await page.locator("#infinite").evaluate((node) => node.getAnimations()[0].playState),
        "running",
      );
      await page.setContent(
        '<input type="checkbox"><input id="search" value="BiBi"><textarea>Text</textarea><div contenteditable="true">Text</div>',
      );
      await page.locator("#search").focus();
      const before = await page.locator("body").innerHTML();
      await visual.captureScreenshot(page);
      assert.equal(await page.locator("body").innerHTML(), before);
    } finally {
      await browser.close();
    }
  },
);

test("only the exact paired home exception reproduced by independent pinned main is accepted", async (t) => {
  const f = await fixture(t);
  const errors = [
    {
      type: "console",
      message: "Unexpected duplicate view-transition-name: product-sai-gon-map-notebook",
    },
    {
      type: "pageerror",
      message: "Transition was aborted because of invalid state. Animation start failed",
    },
  ];
  f.manifest.cases[0].errors = errors;
  for (const dir of [f.baseline, f.candidate])
    await writeFile(join(dir, "manifest.json"), JSON.stringify(f.manifest));
  const control = join(f.baseline, "../control");
  await cp(f.baseline, control, { recursive: true });
  assert.equal((await f.compare()).status, "DIFFERENT");
  assert.equal((await f.compare({ baselineErrorsDir: control })).status, "MATCH");
  for (const altered of [
    errors.slice(0, 1),
    [...errors, ...errors],
    [...errors, { type: "pageerror", message: "new failure" }],
  ]) {
    f.manifest.cases[0].errors = altered;
    await writeFile(join(f.candidate, "manifest.json"), JSON.stringify(f.manifest));
    assert.equal((await f.compare({ baselineErrorsDir: control })).status, "DIFFERENT");
  }
  f.manifest.sourceSha = "b".repeat(40);
  await writeFile(join(control, "manifest.json"), JSON.stringify(f.manifest));
  await assert.rejects(f.compare({ baselineErrorsDir: control }));
});
