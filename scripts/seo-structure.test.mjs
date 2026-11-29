import test from "node:test";
import assert from "node:assert/strict";
import {
  compareHtml,
  compareChunkMembership,
  assertCleanAppTree,
  routeRuntime,
  compareMainHandoff,
} from "./seo-structure.mjs";
const shell = (head = "", body = '<div id="root"></div>') =>
  `<!doctype html><html><head><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/a.css"><script type="module" src="/a.js"></script>${head}</head><body>${body}</body></html>`;
test("all document bytes outside head/body content are preserved, including trailing stylesheets", () => {
  const base = shell();
  for (const next of [
    base.replace("<html>", '<html class="changed">'),
    base.replace("</head><body>", "</head> <body>"),
    base.replace("</body>", '</body><link rel="stylesheet" href="/late.css">'),
    base + "<style>body{display:none}</style>",
    base.replace("<head>", '<head data-changed="yes">'),
  ])
    assert.equal(compareHtml(base, next).status, "FAIL");
  assert.equal(compareHtml(base, base).status, "PASS");
  assert.throws(() => compareHtml("<html><body></body></html>", base), /Explicit head/);
});
test("canonical and SEO meta exemptions require exact values and no http-equiv", () => {
  for (const tag of [
    '<link rel="canonical stylesheet" href="/extra.css">',
    '<link rel="canonical preload" as="style" href="/extra.css">',
    '<link rel="Canonical" href="/changed">',
    '<meta name="description" http-equiv="refresh" content="0;url=/other">',
    '<meta property="og:title" http-equiv="Content-Security-Policy" content="default-src none">',
    '<meta name="DESCRIPTION" content="changed">',
    '<meta name="og:title viewport" content="changed">',
  ])
    assert.equal(compareHtml(shell(), shell(tag)).status, "FAIL");
});
test("main entry permits exactly the imported handoff immediately before createRoot", () => {
  const before =
    'import ReactDOM from "react-dom/client"; const rootElement=document.getElementById("root");ReactDOM.createRoot(rootElement).render(App);';
  const after =
    'import {removeServerSeoTags} from "./lib/seo-handoff";' +
    before.replace("ReactDOM.createRoot", "removeServerSeoTags(document);ReactDOM.createRoot");
  assert.equal(compareMainHandoff(before, after).status, "PASS");
  for (const next of [
    before,
    after.replace("(document);", "(window);"),
    after.replace("render(App)", "render(Other)"),
    after.replace("removeServerSeoTags(document);", "") + "removeServerSeoTags(document);",
    after.replace("{removeServerSeoTags}", "{removeServerSeoTags, other}"),
    after.replace(
      "removeServerSeoTags(document);",
      "removeServerSeoTags(document);removeServerSeoTags(document);",
    ),
  ])
    assert.equal(compareMainHandoff(before, next).status, "FAIL");
  assert.equal(compareMainHandoff("", "").status, "FAIL");
});
test("approved metadata and SSR markers alone preserve structure", () => {
  assert.equal(
    compareHtml(
      shell("<title>A</title>"),
      shell(
        '<title data-seo="ssr">B</title><meta name="description" content="B"><link rel="canonical" href="https://example.test"><script type="application/ld+json">{}</script><meta name="robots" content="index">',
      ),
    ).status,
    "PASS",
  );
});

test("article author is inert SEO metadata, never a refresh or viewport exemption", () => {
  assert.equal(
    compareHtml(shell(), shell('<meta name="author" content="Staff Writer">')).status,
    "PASS",
  );
  for (const tag of [
    '<meta name="author" http-equiv="refresh" content="0;url=/other">',
    '<meta name="author viewport" content="width=500">',
  ])
    assert.equal(compareHtml(shell(), shell(tag)).status, "FAIL");
});
test("body bytes, viewport, theme and CSS content/order cannot be normalized away", () => {
  const base = shell(
    '<style>@font-face{font-family:x}</style><meta name="theme-color" content="red">',
  );
  for (const next of [
    base.replace('id="root"', 'id="other"'),
    base.replace("width=device-width", "width=500"),
    base.replace('content="red"', 'content="blue"'),
    base.replace("font-family:x", "font-family:y"),
    base.replace('<link rel="stylesheet" href="/a.css">', '<link rel="preload" href="/a.css">'),
  ])
    assert.equal(compareHtml(base, next).status, "FAIL");
  assert.throws(() => compareHtml("", base), /Explicit body/);
});
test("only nonblocking scripts and JS preloads are excluded from the critical gate", () => {
  const base = shell('<link rel="modulepreload" href="/seo.js">');
  assert.equal(compareHtml(base, shell().replace("/a.js", "/b.js")).status, "PASS");
  for (const tag of [
    '<script src="/b.js"></script>',
    "<script defer>run()</script>",
    '<script type="module" blocking="render" src="/b.js"></script>',
    '<link rel="modulepreload" blocking="render" href="/b.js">',
  ])
    assert.equal(compareHtml(shell(), shell(tag)).status, "FAIL");
  for (const modifier of ["async", "defer"])
    assert.equal(
      compareHtml(shell(), shell(`<script ${modifier} src="/b.js"></script>`)).status,
      "PASS",
    );
  assert.equal(
    compareHtml(shell(), shell("", '<script src="/blocking.js"></script>')).status,
    "FAIL",
  );
  for (const tag of [
    '<link rel="preconnect" href="https://fonts.example">',
    '<link rel="preload" as="font" href="/f.woff2">',
    '<link rel="preload" as="image" href="/hero.png">',
  ])
    assert.equal(compareHtml(shell(), shell(tag)).status, "FAIL");
  assert.equal(
    compareHtml(
      shell('<link rel="stylesheet" href="/b.css">'),
      shell('<link rel="stylesheet" href="/b.css">').replace('href="/a.css"', 'href="/c.css"'),
    ).status,
    "FAIL",
  );
});
test("Vite source names explain only reviewed SEO removals; unknown or non-SEO chunks fail", () => {
  const manifest = {
    entry: { file: "a.js", src: "cpanel.html" },
    seo: { file: "seo.js", name: "seo" },
    content: { file: "content-seo.js", name: "content-seo" },
    other: { file: "other.js", name: "other" },
  };
  const next = { ...manifest, entry: { file: "b.js", src: "cpanel.html" } };
  const before = shell(
      '<link rel="modulepreload" href="/seo.js"><link rel="modulepreload" href="/content-seo.js">',
    ),
    after = shell().replace("/a.js", "/b.js");
  const diff = compareChunkMembership(before, after, [manifest, next]);
  assert.equal(diff.status, "PASS");
  assert.deepEqual(
    diff.removed.map((c) => c.name),
    ["seo", "content-seo"],
  );
  assert.deepEqual(diff.added, []);
  assert.equal(compareChunkMembership(shell(), shell(), [manifest, manifest]).status, "PASS");
  assert.equal(
    compareChunkMembership(shell(), shell('<link rel="modulepreload" href="/other.js">'), [
      manifest,
      manifest,
    ]).status,
    "FAIL",
  );
  assert.equal(
    compareChunkMembership(shell('<link rel="modulepreload" href="/other.js">'), shell(), [
      manifest,
      manifest,
    ]).status,
    "FAIL",
  );
  assert.equal(
    compareChunkMembership(
      shell('<link rel="modulepreload" href="/seo.js"><link rel="modulepreload" href="/seo.js">'),
      shell('<link rel="modulepreload" href="/seo.js">'),
      [manifest, manifest],
    ).removed.length,
    1,
  );
  assert.throws(
    () =>
      compareChunkMembership(shell(), shell('<link rel="modulepreload" href="/missing.js">'), [
        manifest,
        manifest,
      ]),
    /Unresolved/,
  );
  assert.throws(
    () =>
      compareChunkMembership(
        shell(),
        shell('<script type="module" src="https://elsewhere.test/a.js"></script>'),
        [manifest, manifest],
      ),
    /External/,
  );
  assert.equal(
    compareChunkMembership(shell(), shell('<script type="module">run()</script>'), [
      manifest,
      manifest,
    ]).status,
    "FAIL",
  );
});
test("blocking body scripts, CSS reordering, and non-SEO Vite origins fail", () => {
  const body = shell("", '<script src="/blocking.js"></script>');
  assert.equal(compareHtml(body, body).status, "FAIL");
  const ordered = shell('<link rel="stylesheet" href="/b.css">');
  const reversed = ordered
    .replace('href="/a.css"', 'href="/x.css"')
    .replace('href="/b.css"', 'href="/a.css"')
    .replace('href="/x.css"', 'href="/b.css"');
  assert.equal(compareHtml(ordered, reversed).status, "FAIL");
  const manifest = {
    entry: { file: "a.js", src: "cpanel.html" },
    seo: { file: "seo.js", name: "seo", src: "src/components/non-seo.ts" },
  };
  assert.equal(
    compareChunkMembership(shell('<link rel="modulepreload" href="/seo.js">'), shell(), [
      manifest,
      manifest,
    ]).status,
    "FAIL",
  );
});
test("dirty application state fails but measurement-only tooling is permitted", () => {
  assert.doesNotThrow(() =>
    assertCleanAppTree("?? scripts/seo-structure.mjs\n M docs/report.md\n"),
  );
  for (const status of [
    " M src/main.tsx",
    "?? site/new.ts",
    " M package-lock.json",
    "R  docs/a -> public/a.css",
    " M backend/src/app.ts",
  ])
    assert.throws(() => assertCleanAppTree(status), /Uncommitted/);
});
test("nul-delimited dirty paths and renamed application paths cannot bypass the guard", () => {
  assert.throws(() => assertCleanAppTree("?? src/a b.ts\0"), /Uncommitted/);
  assert.throws(() => assertCleanAppTree("R  docs/new.ts\0src/old.ts\0"), /Uncommitted/);
});
test("route runtime comparison removes only route head and unused imports", () => {
  const a =
    'import {seo} from "./seo"; import {UI} from "./ui";export const Route=createFileRoute("/")({head:()=>seo(),component:UI});';
  const b =
    'import {head} from "./new-seo"; import {UI} from "./ui";export const Route=createFileRoute("/")({head:()=>head(),component:UI});';
  assert.equal(routeRuntime(a), routeRuntime(b));
  assert.notEqual(routeRuntime(a), routeRuntime(b.replace("component:UI", "component:Other")));
  assert.notEqual(routeRuntime(a), routeRuntime(b.replace('"./ui"', '"./different-ui"')));
});
test("unused head metadata bindings are excluded, but body bindings are retained", () => {
  const a =
    'import {t} from "./messages";const title=t("blog.metaTitle");export const Route=createFileRoute("/")({head:()=>({title}),component:UI});';
  const b =
    'import {t} from "./messages";export const Route=createFileRoute("/")({head:()=>other(),component:UI});';
  assert.equal(routeRuntime(a), routeRuntime(b));
  assert.notEqual(routeRuntime(a.replace("component:UI", "component:()=>title")), routeRuntime(b));
  assert.equal(
    routeRuntime(a.replace("component:UI", 'component:()=>({title:"body"})')),
    routeRuntime(b.replace("component:UI", 'component:()=>({title:"body"})')),
  );
});
