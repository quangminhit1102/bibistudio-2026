import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { JSDOM } from "jsdom";
import { injectBody } from "../dist/seo/body.js";
import { seoRoutes } from "../dist/seo/routes.js";
import { createSeoFixture } from "./helpers/seo.mjs";
import { serve } from "./helpers/http.mjs";

const shell =
  '<!doctype html><html><head><title>Old</title></head><body><div id="root"></div></body></html>';

test("body injection preserves the shell and round-trips empty and hostile snapshot data", () => {
  for (const reads of [
    {},
    { "/api/public/products": [], text: "</script><script>alert(1)</script>&\u2028\u2029$&" },
  ]) {
    const snapshot = { path: "/contact?utm=%26", reads };
    const html = injectBody(shell, "<main><h1>Body $&</h1></main>", snapshot);
    const document = new JSDOM(html).window.document;
    assert.equal(document.querySelector("head").innerHTML, "<title>Old</title>");
    assert.equal(document.querySelector("#root h1").textContent, "Body $&");
    assert.equal(document.querySelector("#root").dataset.bodyPrerender, "1");
    assert.equal(document.scripts.length, 1);
    assert.deepEqual(JSON.parse(document.querySelector("#body-snapshot").textContent), snapshot);
  }
  assert.throws(
    () => injectBody("no root", "<main></main>", { path: "/contact", reads: {} }),
    /root not found/,
  );
});

test("body rendering is GET-only and allowlisted; failures preserve the exact SEO shell and status", async (t) => {
  const f = await createSeoFixture(t);
  const site = { ...f.site, bodyPaths: ["/contact", "/collections/stories", "/missing"] };
  let fail = false;
  const calls = [];
  const app = express().use(
    "/api/seo",
    seoRoutes({
      pool: f.pool,
      site,
      shell,
      clock: f.clock,
      bodyRenderer: async (html, path) => {
        calls.push(path);
        if (fail) throw new Error("Renderer failure");
        return injectBody(html, "<main><h1>Rendered</h1></main>", { path, reads: {} });
      },
    }),
  );
  const base = await serve(t, app);
  const normal = await serve(
    t,
    express().use("/api/seo", seoRoutes({ pool: f.pool, site: f.site, shell, clock: f.clock })),
  );
  const url = (base, path) => base + "/api/seo/render?path=" + encodeURIComponent(path);
  for (const path of ["/contact?utm=1", "/collections/stories"]) {
    const actual = await fetch(url(base, path));
    assert.equal(actual.status, 200);
    assert.match(await actual.text(), /data-body-prerender="1"/);
  }
  assert.deepEqual(calls, ["/contact?utm=1", "/collections/stories"]);
  for (const path of ["/", "/contact/", "/missing", "/products/p-000"]) {
    const actual = await fetch(url(base, path));
    const expected = await fetch(url(normal, path));
    assert.equal(actual.status, expected.status);
    assert.equal(await actual.text(), await expected.text());
  }
  const head = await fetch(url(base, "/contact"), { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
  assert.equal(calls.length, 2);
  fail = true;
  const actual = await fetch(url(base, "/contact"));
  const expected = await fetch(url(normal, "/contact"));
  assert.equal(actual.status, expected.status);
  assert.equal(await actual.text(), await expected.text());
});
