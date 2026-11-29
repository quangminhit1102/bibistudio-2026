import test from "node:test";
import assert from "node:assert/strict";
import { compareHtml, assertCleanAppTree, routeRuntime } from "./seo-structure.mjs";
const shell = (head = "", body = '<div id="root"></div>') =>
  `<!doctype html><html><head><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/a.css"><script type="module" src="/a.js"></script>${head}</head><body>${body}</body></html>`;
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
test("body bytes, script URLs, viewport, theme and CSS content/order cannot be normalized away", () => {
  const base = shell(
    '<style>@font-face{font-family:x}</style><meta name="theme-color" content="red">',
  );
  for (const next of [
    base.replace('id="root"', 'id="other"'),
    base.replace("/a.js", "/b.js"),
    base.replace("width=device-width", "width=500"),
    base.replace('content="red"', 'content="blue"'),
    base.replace("font-family:x", "font-family:y"),
    base.replace('<link rel="stylesheet" href="/a.css">', '<link rel="preload" href="/a.css">'),
  ])
    assert.equal(compareHtml(base, next).status, "FAIL");
  assert.throws(() => compareHtml("", base), /Explicit body/);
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
});
