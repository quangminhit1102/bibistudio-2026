import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { eligiblePaths } from "../tests/fixtures/i18n-translations/publication.mjs";

const gate = await import("../tests/fixtures/i18n-translations/delta.mjs").catch((error) => {
  if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
  return {};
});
const hash = (value) => createHash("sha256").update(value).digest("hex");
const origin = "https://example.test";
const head =
  '<head><meta charset="UTF-8"><link rel="canonical" href="https://example.test/about"><title>VI</title></head>';
const cluster = ["vi", "en", "x-default"]
  .map(
    (locale) =>
      `<link rel="alternate" hreflang="${locale}" href="${origin}${locale === "en" ? "/en" : ""}/about">`,
  )
  .join("");
const published = head.replace("<title>", cluster + "<title>");
const frozenText = readFileSync(
  new URL("../tests/fixtures/i18n-translations/vi-baseline.json", import.meta.url),
  "utf8",
);
const frozen = JSON.parse(frozenText);

test("merged-main controls and both exact selector references are immutable", () => {
  assert.equal(
    hash(frozenText),
    "64169bb8e50b1136552e6631222ef4cddb70f8f046475a0cf3aa2b2bc96963d3",
  );
  assert.equal(frozen.sourceSha, "35158f94d09f97bdb15a02829b3c1f1c10dc50a0");
  assert.equal(frozen.cases.length, 31);
  assert.equal(new Set(frozen.cases.map(({ key }) => key.split(":")[0])).size, 10);
  assert.deepEqual(
    [...new Set(frozen.cases.map(({ viewport }) => JSON.stringify(viewport)))].sort(),
    ['{"width":1440,"height":1000}', '{"width":412,"height":823}'],
  );
  assert.equal(frozen.eligiblePaths.length, 8);
  assert.deepEqual(frozen.eligiblePaths, eligiblePaths);
  assert(!frozen.eligiblePaths.some((path) => path.startsWith("/blog")));
  const selectors = frozen.cases.filter(({ enabled }) => enabled);
  assert.deepEqual(
    selectors.map(({ key }) => key),
    ["/:mobile:menu", "/:desktop:language"],
  );
  for (const { selector } of selectors) {
    assert.equal(selector.outsidePixels, 0);
    assert.deepEqual(gate.enabledSelector(selector.before), {
      before: selector.before,
      after: selector.after,
    });
  }
});

test("literal row contracts reject unrelated, moved, attributed and shared odd-shape mutations", () => {
  for (const { selector } of frozen.cases.filter(({ enabled }) => enabled)) {
    const frame = (row) => `<div id="root"><header>${row}</header><main>VI</main></div>`;
    const before = { dom: frame(selector.before), geometry: "before", pixels: "before" };
    const after = { dom: frame(selector.after), geometry: "after", pixels: "after" };
    const pin = Object.fromEntries(
      [
        ["original", before],
        ["enabled", after],
      ].map(([name, fields]) => [
        name,
        Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, hash(value)])),
      ]),
    );
    assert.equal(gate.caseVariant(pin, before, after), "enabled");
    for (const mutate of [
      (html) => html.replace('id="root"', 'id="other"'),
      (html) => html.replace("<header>", '<header class="changed">'),
      (html) => html.replace("</header>", "<span>Unrelated</span></header>"),
      (html) => html.replace("<main>VI</main>", "<main>Changed</main>"),
      (html) => html.replace("English", "Changed label"),
      (html) => html.replace("</svg>", "<title>Changed flag</title></svg>"),
      (html) => html.replace("</header><main>", "</header>\n<main>"),
    ]) {
      assert.throws(() => gate.caseVariant(pin, before, { ...after, dom: mutate(after.dom) }));
      assert.throws(() =>
        gate.caseVariant(
          pin,
          { ...before, dom: mutate(before.dom) },
          { ...after, dom: mutate(after.dom) },
        ),
      );
    }
    assert.throws(() =>
      gate.caseVariant(pin, before, {
        ...after,
        dom: after.dom.replace('type="button"', 'type="button" title="extra"'),
      }),
    );
  }
});

test("reference generation changes only the inactive English row", () => {
  assert.equal(typeof gate.enabledSelector, "function");
  for (const label of ["Soon", "Sắp ra mắt"]) {
    const row = `<div role="option" aria-selected="false" class="row text-muted-foreground opacity-60"><div><svg></svg><span>English</span></div><span>${label}</span></div>`;
    const html = '<div id="root"><main>VI</main>' + row + "</div>";
    const reference = gate.enabledSelector(html);
    assert.equal(reference.before, row);
    assert.equal(
      reference.after,
      '<button type="button" role="option" aria-selected="false" class="row text-muted-foreground w-full text-left"><div><svg></svg><span>English</span></div></button>',
    );
    assert.equal(
      html.replace(reference.before, reference.after).replace(reference.after, reference.before),
      html,
    );
    assert.throws(() => gate.enabledSelector(html.replace(row, row + row)));
    assert.throws(() => gate.enabledSelector(html.replace("opacity-60", "opacity-40")));
    assert.throws(() => gate.enabledSelector(html.replace(label, "Unexpected badge")));
  }
  assert.equal(gate.enabledSelector('<div id="root"><main>VI</main></div>'), null);
});

test("publication adds exactly the declared reciprocal cluster at the canonical boundary", () => {
  assert.equal(typeof gate.withoutPublication, "function");
  assert.equal(
    gate.withoutPublication(published, { origin, path: "/about", published: true, eligible: true }),
    head,
  );
  assert.equal(
    gate.withoutPublication(head, { origin, path: "/about", published: false, eligible: true }),
    head,
  );
});

test("missing, withheld, unready, blog and foreign discovery fail closed", () => {
  assert.equal(typeof gate.withoutPublication, "function");
  assert.throws(() =>
    gate.withoutPublication(head, { origin, path: "/about", published: true, eligible: true }),
  );
  for (const options of [
    { published: false, eligible: true },
    { published: true, eligible: false },
    { published: true, eligible: true, path: "/blog" },
  ]) {
    assert.throws(() => gate.withoutPublication(published, { origin, path: "/about", ...options }));
  }
  for (const mutate of [
    (html) => html.replace('hreflang="en"', 'hreflang="fr"'),
    (html) => html.replace("https://example.test/en", "https://evil.test/en"),
    (html) => html.replace(cluster, cluster + cluster),
    (html) => html.replace(cluster, cluster.split("><").reverse().join("><")),
    (html) => html.replace('hreflang="en"', 'hreflang="en" title="extra"'),
    (html) => html.replace(cluster, "").replace("</head>", cluster + "</head>"),
    (html) => html.replace(cluster, "\n" + cluster),
    (html) => html.replace('rel="alternate"', 'rel="alternate" rel="alternate"'),
  ])
    assert.throws(() =>
      gate.withoutPublication(mutate(published), {
        origin,
        path: "/about",
        published: true,
        eligible: true,
      }),
    );
});

for (const path of [
  "/blog?page=2",
  "/blog#x",
  "/blog/?page=2#x",
  "/blog/story?ref=x",
  "/blog/story#x",
]) {
  test(`query/hash blog paths never acquire a publication cluster: ${path}`, () => {
    const before = head.replaceAll("/about", path);
    const after = published.replaceAll("/about", path);
    assert.equal(
      gate.withoutPublication(before, { origin, path, published: true, eligible: true }),
      before,
    );
    assert.throws(
      () => gate.withoutPublication(after, { origin, path, published: true, eligible: true }),
      /Wrong publication cluster count/,
    );
  });
}

test("server marker and newline serialization are pinned independently", () => {
  assert.equal(typeof gate.withoutPublication, "function");
  const before = head.replace('rel="canonical"', 'data-seo="ssr" rel="canonical"');
  const links = cluster
    .replaceAll('<link rel="alternate"', '<link data-seo="ssr" rel="alternate"')
    .replaceAll("><link", ">\n<link");
  const after = before.replace("<title>", "\n" + links + "<title>");
  assert.equal(
    gate.withoutPublication(after, { origin, path: "/about", published: true, eligible: true }),
    before,
  );
});

test("a frozen case accepts only its original or pre-rendered exact English-item reference", () => {
  assert.equal(typeof gate.caseVariant, "function");
  const before = {
    dom: '<div id="root"><div>English Soon</div><main>VI</main></div>',
    geometry: "old",
    pixels: Buffer.from("before"),
  };
  const enabled = {
    dom: '<div id="root"><button type="button">English</button><main>VI</main></div>',
    geometry: "enabled",
    pixels: Buffer.from("reference"),
  };
  const pin = {
    original: Object.fromEntries(Object.entries(before).map(([key, value]) => [key, hash(value)])),
    enabled: Object.fromEntries(Object.entries(enabled).map(([key, value]) => [key, hash(value)])),
  };
  assert.equal(gate.caseVariant(pin, before, before), "original");
  assert.equal(gate.caseVariant(pin, before, enabled), "enabled");
  for (const [key, value] of Object.entries(enabled)) {
    assert.throws(() =>
      gate.caseVariant(pin, before, { ...enabled, [key]: String(value) + "changed" }),
    );
    assert.throws(() =>
      gate.caseVariant(
        pin,
        { ...before, [key]: "shared odd shape" },
        { ...enabled, [key]: "shared odd shape" },
      ),
    );
  }
  assert.throws(() => gate.caseVariant(pin, before, { ...before, pixels: enabled.pixels }));
  assert.throws(() => gate.caseVariant({ original: pin.original }, before, enabled));
});
