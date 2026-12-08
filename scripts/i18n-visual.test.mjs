import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm, cp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PNG } from "pngjs";
import { chromium } from "playwright";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { SEO_ROUTES } from "./seo-evidence.mjs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const visual = await import("./i18n-visual.mjs").catch((error) => {
  if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
  return {};
});

test("compare CLI forwards homepage declarations and preserves approval guards", async (t) => {
  const f = await fixture(t);
  const args = [
    fileURLToPath(new URL("./i18n-visual.mjs", import.meta.url)),
    "compare",
    "--baseline",
    f.baseline,
    "--candidate",
    f.candidate,
    "--out",
    join(f.baseline, "../cli-result"),
  ];
  const run = (...extra) => spawnSync(process.execPath, [...args, ...extra], { encoding: "utf8" });
  const plain = run();
  assert.equal(plain.status, 0, plain.stderr);
  assert.match(plain.stdout, /I18N_COMPARISON MATCH/);
  const contract = join(f.baseline, "../home.json");
  await writeFile(contract, "{}");
  const guarded = run("--homepage-contract", contract);
  assert.notEqual(guarded.status, 0);
  assert.match(guarded.stderr, /Homepage contract requires frozen PR3 comparison/);
  const missing = run("--homepage-contract", contract + ".missing");
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /ENOENT/);
});

test("transport declarations require exact ordered tags and declared producer files", () => {
  const oldTag = '<link rel="modulepreload" crossorigin href="/assets/i18next-12345678.js">';
  const newTag = '<link rel="modulepreload" crossorigin href="/assets/public-path-87654321.js">';
  const declaration = {
    baseline: { files: { "assets/i18next-12345678.js": "hash" } },
    candidate: { files: { "assets/public-path-87654321.js": "hash" } },
    cases: { case: { head: { baseline: [oldTag], candidate: [newTag] } } },
  };
  assert(visual.matchesTransport(declaration, "case", "head", oldTag, newTag));
  for (const mutated of [
    newTag.replace("public-path", "unrelated"),
    newTag.replace("87654321", "12345678"),
    newTag.replace("crossorigin", 'crossorigin="anonymous"'),
    newTag + newTag,
    newTag + '<link rel="modulepreload" href="/assets/unexpected-12345678.js">',
    "",
  ])
    assert.equal(visual.matchesTransport(declaration, "case", "head", oldTag, mutated), false);
  assert.equal(visual.matchesTransport(declaration, "unknown", "head", oldTag, newTag), false);
  const two = structuredClone(declaration);
  two.cases.case.head.candidate.push(oldTag);
  two.candidate.files["assets/i18next-12345678.js"] = "hash";
  assert.equal(visual.matchesTransport(two, "case", "head", oldTag, oldTag + newTag), false);
  delete declaration.candidate.files["assets/public-path-87654321.js"];
  assert.equal(visual.matchesTransport(declaration, "case", "head", oldTag, newTag), false);
});

test("PR3 rejects arbitrary and empty transport declarations before producer lookup", async (t) => {
  const f = await fixture(t);
  for (const transportDeclaration of [{}, { schema: 1, cases: {} }])
    await assert.rejects(
      f.compare({ approvedPr3: true, transportDeclaration }),
      /Unapproved transport declaration/,
    );
});

test("transport producer pins release, Vite inventory and exact file bytes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "transport-producer-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "frontend/.vite"), { recursive: true });
  await mkdir(join(root, "frontend/assets"));
  const digest = (value) => createHash("sha256").update(value).digest("hex");
  const release = JSON.stringify({ sourceSha: "a".repeat(40) });
  const vite = JSON.stringify({ entry: { file: "assets/entry-12345678.js" } });
  await writeFile(join(root, "manifest.json"), release);
  await writeFile(join(root, "frontend/.vite/manifest.json"), vite);
  await writeFile(join(root, "frontend/assets/entry-12345678.js"), "chunk");
  const producer = {
    sourceSha: "a".repeat(40),
    releaseSha256: digest(release),
    viteSha256: digest(vite),
    files: { "assets/entry-12345678.js": digest("chunk") },
  };
  await visual.verifyTransportProducer(producer, root, producer.sourceSha);
  for (const field of ["sourceSha", "releaseSha256", "viteSha256"])
    await assert.rejects(
      visual.verifyTransportProducer({ ...producer, [field]: "bad" }, root, producer.sourceSha),
      /Transport/,
    );
  await assert.rejects(
    visual.verifyTransportProducer({ ...producer, files: {} }, root, producer.sourceSha),
    /Empty/,
  );
  await assert.rejects(
    visual.verifyTransportProducer(
      { ...producer, files: { "assets/unknown.js": digest("chunk") } },
      root,
      producer.sourceSha,
    ),
    /absent/,
  );
  await writeFile(join(root, "frontend/assets/entry-12345678.js"), "changed");
  await assert.rejects(
    visual.verifyTransportProducer(producer, root, producer.sourceSha),
    /file differs/,
  );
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

test("PR3 real comparison accepts only its independently pinned original/enabled variants", async (t) => {
  const f = await pr3Fixture(t);
  assert.equal((await f.comparePr3()).status, "MATCH");
  await f.enable();
  const result = await f.comparePr3();
  assert.equal(result.status, "MATCH");
  assert.equal(result.cases[0].selectorVariant, "enabled");
  assert.equal(result.cases[0].changedPixels, 1);
  assert.equal(result.cases[0].approvedChangedPixels, 1);
  assert.equal(result.cases[0].geometryEquality, true);
});

for (const [name, mutate] of [
  ["active VI row", (html) => html.replace('aria-selected="true"', 'aria-selected="false"')],
  ["English label", (html) => html.replace("English", "Other")],
  ["English attributes", (html) => html.replace('type="button"', 'type="button" title="extra"')],
  ["English flag", (html) => html.replace("<svg></svg>", "<svg><title>Other flag</title></svg>")],
  ["link target", (html) => html.replace('href="/products"', 'href="/contact"')],
  ["extra menu content", (html) => html.replace("</header>", "<span>Extra</span></header>")],
  ["unrelated VI content", (html) => html.replace("VI body", "Changed body")],
  ["unrelated class", (html) => html.replace('class="page"', 'class="changed"')],
  ["image", (html) => html.replace("/a.webp", "/b.webp")],
  ["timer", (html) => html.replace("5500", "5501")],
  ["inline schema", (html) => html.replace('"inLanguage":"vi"', '"inLanguage":"en"')],
  [
    "moved inline script",
    (html) =>
      html.replace(
        /(<script type="application\/ld\+json">.*?<\/script>)(<header>.*?<\/header>)/,
        "$2$1",
      ),
  ],
]) {
  test(`PR3 real comparison rejects enabled-reference mutation: ${name}`, async (t) => {
    const f = await pr3Fixture(t);
    await f.enable();
    const file = join(f.candidate, "dom.html");
    const before = await readFile(file, "utf8");
    const after = mutate(before);
    assert.notEqual(after, before, "Mutation must reach its target");
    await writeFile(file, after);
    await assert.rejects(f.comparePr3(), /Unapproved selector\/geometry\/pixel delta/);
  });
}

for (const field of ["dom", "geometry", "pixels"]) {
  test(`PR3 real comparison rejects changed and shared odd-shape ${field}`, async (t) => {
    const f = await pr3Fixture(t);
    await f.enable();
    const mutate = async (dir) => {
      if (field === "dom") {
        const file = join(dir, "dom.html");
        await writeFile(file, (await readFile(file, "utf8")).replace('id="root"', 'id="other"'));
      } else if (field === "pixels") {
        const file = join(dir, "view.png");
        const png = PNG.sync.read(await readFile(file));
        png.data[4] = 25;
        await writeFile(file, PNG.sync.write(png));
      } else {
        const file = join(dir, "manifest.json");
        const manifest = JSON.parse(await readFile(file));
        manifest.cases[0].geometry[0][3]++;
        await writeFile(file, JSON.stringify(manifest));
      }
    };
    await mutate(f.candidate);
    await assert.rejects(f.comparePr3(), /Unapproved selector\/geometry\/pixel delta/);
    await mutate(f.baseline);
    await assert.rejects(f.comparePr3(), /Frozen baseline (?:bytes )?changed/);
  });
}

for (const field of ["head", "response", "clientHead"]) {
  test(`PR3 real comparison checks publication stripping and other metadata in ${field}`, async (t) => {
    const f = await pr3Fixture(t);
    await f.enable();
    await f.publish();
    assert.equal((await f.comparePr3({ pr3Published: true })).status, "MATCH");
    await assert.rejects(f.comparePr3(), /Wrong publication cluster count/);
    const file = join(f.candidate, f.manifest.cases[0].files[field]);
    const published = await readFile(file, "utf8");
    await writeFile(file, f.original[field]);
    await assert.rejects(f.comparePr3({ pr3Published: true }), /Wrong publication cluster count/);
    await writeFile(file, published.replace('"inLanguage":"vi"', '"inLanguage":"vi","extra":true'));
    const result = await f.comparePr3({ pr3Published: true });
    assert.equal(result.status, "DIFFERENT");
    assert(result.cases[0].differences.includes(field));
  });
}

test("PR3 real comparison rejects added assets and reordered head nodes even with an enabled selector", async (t) => {
  const f = await pr3Fixture(t);
  await f.enable();
  for (const field of ["head", "clientHead"]) {
    const file = join(f.candidate, f.manifest.cases[0].files[field]);
    await writeFile(
      file,
      f.original[field].replace(
        "</head>",
        '<script type="module" src="/assets/extra-12345678.js"></script></head>',
      ),
    );
    let result = await f.comparePr3();
    assert.equal(result.status, "DIFFERENT");
    assert.equal(result.cases[0].assetChanges[field].added.length, 1);
    await writeFile(
      file,
      f.original[field].replace(/(<title[^>]*>VI<\/title>)(<link[^>]+>)/, "$2$1"),
    );
    result = await f.comparePr3();
    assert.equal(result.status, "DIFFERENT");
    assert(result.cases[0].differences.includes(field));
    await writeFile(file, f.original[field]);
  }
});

test("PR3 real comparison rejects a published cluster on an independently ineligible path", async (t) => {
  const f = await pr3Fixture(t, { eligible: false });
  assert.equal((await f.comparePr3({ pr3Published: true })).status, "MATCH");
  await f.publish();
  await assert.rejects(f.comparePr3({ pr3Published: true }), /Wrong publication cluster count/);
});

for (const [name, mutate] of [
  [
    "duplicate",
    (html) =>
      html
        .replace('hreflang="en"', 'hreflang="en"')
        .replace(
          "</head>",
          '<link rel="alternate" hreflang="en" href="https://example.test/en"></head>',
        ),
  ],
  [
    "foreign origin",
    (html) => html.replace('href="https://example.test/en"', 'href="https://other.test/en"'),
  ],
  ["extra attributes", (html) => html.replace('hreflang="en"', 'hreflang="en" title="extra"')],
  [
    "wrong order",
    (html) =>
      html.replace(
        /(<link[^>]*rel="alternate"[^>]*>)(\n?)(<link[^>]*rel="alternate"[^>]*>)/,
        "$3$2$1",
      ),
  ],
  [
    "wrong placement",
    (html) => {
      const links = html.match(/\n?<link[^>]*rel="alternate"[^>]*>/g).join("");
      return html
        .replace(/\n?<link[^>]*rel="alternate"[^>]*>/g, "")
        .replace("</head>", links + "</head>");
    },
  ],
  ["serialization whitespace", (html) => html.replace(/(<link[^>]*rel="alternate"[^>]*>)/, "$1 ")],
]) {
  test(`PR3 real comparison rejects publication ${name} in both serializers`, async (t) => {
    for (const field of ["head", "clientHead"]) {
      const f = await pr3Fixture(t);
      await f.publish();
      const file = join(f.candidate, f.manifest.cases[0].files[field]);
      const before = await readFile(file, "utf8");
      const changed = mutate(before);
      assert.notEqual(changed, before);
      await writeFile(file, changed);
      await assert.rejects(
        f.comparePr3({ pr3Published: true }),
        /Wrong publication cluster count|Alternate placement\/bytes changed/,
      );
    }
  });
}

for (const path of ["/blog", "/blog?page=2", "/blog#x"]) {
  test(`PR3 real comparison forbids blog discovery even with a bad eligibility declaration: ${path}`, async (t) => {
    const f = await pr3Fixture(t, { path });
    assert.equal((await f.comparePr3({ pr3Published: true })).status, "MATCH");
    await f.publish();
    await assert.rejects(f.comparePr3({ pr3Published: true }), /Wrong publication cluster count/);
  });
}

test("PR3 real comparison identifies missing, unequal and wrong-mode pause margins", async (t) => {
  const f = await pr3Fixture(t);
  for (const margin of [undefined, 100]) {
    const changed = { ...f.manifest, pauseMarginMs: margin };
    await writeFile(join(f.candidate, "manifest.json"), JSON.stringify(changed));
    await assert.rejects(f.comparePr3(), /pause margin/i);
  }
  for (const dir of [f.baseline, f.candidate])
    await writeFile(
      join(dir, "manifest.json"),
      JSON.stringify({ ...f.manifest, pauseMarginMs: 100 }),
    );
  await assert.rejects(f.comparePr3(), /pause margin/i);
});

test("PR3 real comparison requires the error-control capture to use the same pause margin", async (t) => {
  const f = await pr3Fixture(t);
  const control = join(f.baseline, "../control");
  await cp(f.baseline, control, { recursive: true });
  await writeFile(
    join(control, "manifest.json"),
    JSON.stringify({ ...f.manifest, pauseMarginMs: 100 }),
  );
  await assert.rejects(f.comparePr3({ baselineErrorsDir: control }), /pause margin/i);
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

async function pr3Fixture(t, { eligible = true, path = "/" } = {}) {
  const f = await fixture(t);
  const sha = (value) => createHash("sha256").update(value).digest("hex");
  const origin = "https://example.test";
  const canonical = `<link data-seo="ssr" rel="canonical" href="${origin}${path}">`;
  const clientCanonical = canonical.replace(' data-seo="ssr"', "");
  const row =
    '<div role="option" aria-selected="false" class="row text-muted-foreground opacity-60"><div><svg></svg><span>English</span></div><span>Soon</span></div>';
  const enabledRow =
    '<button type="button" role="option" aria-selected="false" class="row text-muted-foreground w-full text-left"><div><svg></svg><span>English</span></div></button>';
  const head = `<head><title data-seo="ssr">VI</title>${canonical}\n<meta name="description" content="VI"><script type="application/ld+json">{"@type":"WebPage","inLanguage":"vi"}</script><script type="module" src="/assets/main-12345678.js"></script></head>`;
  const dom = `<div id="root"><script type="application/ld+json">{"@type":"WebPage","inLanguage":"vi"}</script><header><div role="option" aria-selected="true">Vietnamese</div>${row}</header><main class="page"><a href="/products">VI body</a><img src="/a.webp" alt="A"><script>setTimeout(()=>{},5500)</script></main></div>`;
  const original = {
    head,
    clientHead: head.replaceAll(' data-seo="ssr"', "").replaceAll("\n", ""),
    response: `<!doctype html><html lang="vi">${head}<body><div id="root"></div></body></html>`,
    dom,
  };
  const geometry = [
    ["DIV#root", 0, 0, 412, 823],
    ["English", 0, 600, 380, 40],
  ];
  const enabledGeometry = [
    ["DIV#root", 0, 0, 412, 823],
    ["English", 0, 600, 380, 44],
  ];
  const enabledPng = new PNG({ width: 2, height: 2 });
  enabledPng.data.fill(255);
  enabledPng.data[0] = 0;
  const enabledPixels = PNG.sync.write(enabledPng);
  const enabledDom = dom.replace(row, enabledRow);
  f.manifest.sourceSha = "35158f94d09f97bdb15a02829b3c1f1c10dc50a0";
  f.manifest.pauseMarginMs = 1000;
  const entry = f.manifest.cases[0];
  entry.path = path;
  entry.key = `${path}:mobile:initial`;
  entry.geometry = geometry;
  entry.files.clientHead = "client-head.html";
  const pin = {
    sourceSha: f.manifest.sourceSha,
    origin,
    environment: structuredClone(f.manifest.environment),
    eligiblePaths: eligible ? [path] : [],
    cases: [
      {
        key: entry.key,
        viewport: structuredClone(entry.viewport),
        files: Object.fromEntries(
          Object.entries(original).map(([key, value]) => [key, sha(value)]),
        ),
        original: {
          dom: sha(dom),
          geometry: sha(JSON.stringify(geometry)),
          pixels: sha(PNG.sync.write(f.pixel)),
        },
        enabled: {
          dom: sha(enabledDom),
          geometry: sha(JSON.stringify(enabledGeometry)),
          pixels: sha(enabledPixels),
        },
      },
    ],
  };
  for (const dir of [f.baseline, f.candidate]) {
    await writeFile(join(dir, "manifest.json"), JSON.stringify(f.manifest));
    for (const [field, text] of Object.entries(original))
      await writeFile(join(dir, entry.files[field]), text);
  }
  return {
    ...f,
    original,
    comparePr3: (options = {}) => f.compare({ approvedPr3: true, pr3Baseline: pin, ...options }),
    async enable() {
      const manifest = structuredClone(f.manifest);
      manifest.cases[0].geometry = enabledGeometry;
      await writeFile(join(f.candidate, "manifest.json"), JSON.stringify(manifest));
      await writeFile(join(f.candidate, "dom.html"), enabledDom);
      await writeFile(join(f.candidate, "view.png"), enabledPixels);
    },
    async publish() {
      for (const field of ["response", "head", "clientHead"]) {
        const server = field !== "clientHead";
        const separator = server ? "\n" : "";
        const cluster = ["vi", "en", "x-default"]
          .map(
            (locale) =>
              `<link${server ? ' data-seo="ssr"' : ""} rel="alternate" hreflang="${locale}" href="${origin}${locale === "en" ? "/en" + (path === "/" ? "" : path) : path}">`,
          )
          .join(separator);
        const boundary = server ? canonical : clientCanonical;
        await writeFile(
          join(f.candidate, entry.files[field]),
          original[field].replace(boundary, boundary + separator + cluster),
        );
      }
    },
  };
}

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

test("PR3 shared seed accepts EN-only edits but pins both non-EN projections to the frozen seed", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "i18n-pr3-seed-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "backend"));
  await mkdir(join(root, "frontend"));
  await writeFile(join(root, "manifest.json"), JSON.stringify({ sourceSha: "a".repeat(40) }));
  const source = JSON.parse(
    await readFile(new URL("../backend/content-seed.json", import.meta.url), "utf8"),
  );
  const packaged = structuredClone(source);
  packaged.products[0].nameEn = "A different English name";
  packaged.products[0].descriptionEn = "";
  packaged.products[0].materialEn = "English material wording";
  packaged.products[0].formatEn = "English format wording";
  packaged.productCategories[0].translations.en.intro = "A different English introduction";
  const shared = join(root, "shared.json"),
    artifactSeed = join(root, "backend/content-seed.json");
  const prepare = async (left, right) => {
    await writeFile(shared, JSON.stringify(left));
    await writeFile(artifactSeed, JSON.stringify(right));
  };
  const options = { artifactDir: root, sourceRoot: root, seedInput: shared, approvedPr3: true };
  await prepare(source, packaged);
  const result = await visual.createFixtureManifest(options);
  assert.equal(result.seedCompatibility, "pr3-en-only");
  assert.equal(
    result.nonEnSeedSha256,
    "a43c9820bd0f17a0ed45983b74d48020573a1ca958c7f9486141d9f8d496ea7a",
  );
  assert.equal(result.artifactNonEnSeedSha256, result.nonEnSeedSha256);
  assert.notEqual(result.seedSha256, result.artifactSeedSha256);
  await assert.rejects(visual.createFixtureManifest({ ...options, approvedPr3: false }), /seed/i);
  const mutations = [
    (seed) => {
      seed.products[0].name += " changed";
    },
    (seed) => {
      seed.products[0].productCode += "0";
    },
    (seed) => {
      seed.products[0].imageIds = ["/changed.webp"];
    },
    (seed) => {
      seed.products[0].materialVi = "Changed Vietnamese material";
    },
    (seed) => {
      seed.products[0].dimensions = "Changed dimensions";
    },
    (seed) => {
      seed.products[0].unknownFactEn = "Not a declared English field";
    },
    (seed) => {
      seed.productTypes[0].code += "-changed";
    },
    (seed) => {
      seed.productCategories[0].slug += "-changed";
    },
    (seed) => {
      seed.productCategories[0].translations.fr = { name: "changed" };
    },
    (seed) => {
      seed.posts[0].content += "changed";
    },
  ];
  for (const mutate of mutations)
    for (const side of ["shared", "packaged", "both"]) {
      const left = structuredClone(source),
        right = structuredClone(packaged);
      if (side !== "packaged") mutate(left);
      if (side !== "shared") mutate(right);
      await prepare(left, right);
      await assert.rejects(visual.createFixtureManifest(options), /non-EN seed/i, side);
    }
});

test("locale provenance stays outside the strict frozen capture environment", async (t) => {
  const f = await fixture(t);
  const localeProvenance = {
    browserLocale: "vi-VN",
    storedPreference: null,
    preferenceSource: "fresh-browser-context",
  };
  await writeFile(
    join(f.candidate, "manifest.json"),
    JSON.stringify({ ...f.manifest, localeProvenance }),
  );
  assert.equal((await f.compare()).status, "MATCH");
  await writeFile(
    join(f.candidate, "manifest.json"),
    JSON.stringify({
      ...f.manifest,
      localeProvenance: { ...localeProvenance, browserLocale: "en-US" },
    }),
  );
  await assert.rejects(f.compare(), /locale provenance/i);
  await writeFile(
    join(f.candidate, "manifest.json"),
    JSON.stringify({
      ...f.manifest,
      environment: { ...f.manifest.environment, browserLocale: "vi-VN" },
    }),
  );
  await assert.rejects(f.compare(), /environment/i);
});

test("explicit capture locales retain the default route matrix and reject unconfigured locales", () => {
  const foundation = { defaultLocale: "fr", locales: ["fr", "de"] };
  const original = [...SEO_ROUTES];
  assert.deepEqual(visual.captureRoutePaths(foundation), original);
  assert.deepEqual(visual.captureRoutePaths(foundation, "fr"), original);
  assert.deepEqual(
    visual.captureRoutePaths(foundation, "de"),
    original.map((path) => "/de" + (path === "/" ? "" : path)),
  );
  for (const locale of ["", "en", "de/../admin"])
    assert.throws(() => visual.captureRoutePaths(foundation, locale), /locale/i);
  assert.throws(() => visual.captureRoutePaths({ defaultLocale: "fr", locales: [] }), /locale/i);
  assert.deepEqual(SEO_ROUTES, original);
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
test("non-homepage pixels remain exact outside the homepage controls contract", async (t) => {
  const f = await fixture(t);
  f.manifest.cases[0].path = "/about";
  f.manifest.cases[0].key = "/about:mobile:initial";
  for (const dir of [f.baseline, f.candidate])
    await writeFile(join(dir, "manifest.json"), JSON.stringify(f.manifest));
  f.pixel.data[0] = 0;
  await writeFile(join(f.candidate, "view.png"), PNG.sync.write(f.pixel));
  const result = await f.compare();
  assert.equal(result.status, "DIFFERENT");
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
