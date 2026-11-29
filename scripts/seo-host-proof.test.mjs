import test from "node:test";
import assert from "node:assert/strict";
import {
  verifySeoHostReceipt,
  summarizeSeoHostProof,
  collectSeoHostSnapshot,
} from "./seo-host-proof.mjs";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  symlink,
  realpath,
  utimes,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import seo from "../ops/seo-routing.cjs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

test("receipt verifier never accepts checkboxes without measured A/B/A/cleanup evidence", () => {
  assert.throws(() => verifySeoHostReceipt({}));
  const receipt = {
    version: 1,
    measuredAt: new Date().toISOString(),
    sourceSha: "a".repeat(40),
    releaseId: "a".repeat(40) + "-1",
    dispatchReached: true,
    redirectMatrix: [],
    headEmpty: true,
    apiJsonPreserved: true,
    exclusionsPreserved: true,
    shellConfigMatched: true,
    pointerCycle: ["A", "B", "A"],
    oldAssetMatched: true,
    rollbackMatched: true,
    cleanupVerified: true,
  };
  assert.throws(() => verifySeoHostReceipt(receipt));
  assert.equal(summarizeSeoHostProof([]).cleanupVerified, false);
});

test("collects real fixture filesystem plus injected HTTP observations; proves A/B/A, old assets and cleanup; rejects each mismatch", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "seo-proof-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const site = join(root, "site"),
    origin = "https://canary.example.test";
  await mkdir(join(site, ".well-known"), { recursive: true });
  await mkdir(join(site, "assets"));
  await writeFile(join(site, "assets/a.js"), "retained-old-asset");
  await mkdir(join(root, "app/tmp"), { recursive: true });
  const restart = join(root, "app/tmp/restart.txt");
  await writeFile(restart, "restart");
  await utimes(restart, new Date("2020-01-01"), new Date("2020-01-01"));
  await writeFile(join(site, ".htaccess"), "fixed rules");
  await writeFile(join(site, ".well-known/seo-host-proof.txt"), "random-canary-proof");
  const config = { environment: "staging", root, site };
  await writeFile(join(root, "config.json"), JSON.stringify(config));
  const releases = [];
  for (const source of ["a", "b"]) {
    const manifest = { sourceSha: source.repeat(40), releaseId: source.repeat(40) + "-1" };
    const dir = join(root, "releases", manifest.releaseId);
    releases.push(dir);
    await mkdir(join(dir, "frontend/assets"), { recursive: true });
    await mkdir(join(dir, "backend/dist/seo"), { recursive: true });
    await writeFile(join(dir, "manifest.json"), JSON.stringify(manifest));
    await writeFile(
      join(dir, "frontend/seo-capabilities.json"),
      JSON.stringify(seo.makeSeoCapabilities(manifest)),
    );
    await writeFile(join(dir, "frontend/assets/a.js"), "retained-old-asset");
    await writeFile(
      join(dir, "frontend/index.html"),
      `<html><head><title>${source}</title><script src="/assets/a.js"></script></head><body><div id="root"></div></body></html>`,
    );
    await writeFile(
      join(dir, "backend/seo-site.json"),
      JSON.stringify({
        origin,
        name: source,
        staticPages: { "/": { title: source } },
        notFound: { title: "Missing" },
        messages: {},
      }),
    );
    for (const name of ["render.js", "routes.js"])
      await writeFile(join(dir, "backend/dist/seo", name), "module.exports={}");
    await writeFile(join(dir, "backend/dist/seo/model.js"), "exports.seoOrigin = value => value;");
  }
  let calls = 0;
  const request = async (url, options) => {
    calls++;
    const current = await realpath(join(root, "current"));
    const manifest = JSON.parse(await readFile(join(current, "manifest.json"), "utf8"));
    const loaded = seo.readSeoRelease(current, manifest);
    const headers = {
      "x-bibi-seo-release": manifest.releaseId,
      "x-bibi-seo-shell": loaded.shellSha256,
      "x-bibi-seo-site": loaded.siteSha256,
      "x-bibi-seo-started": new Date().toISOString(),
      "content-type": "text/html",
    };
    const parsed = new URL(url),
      path = parsed.pathname;
    if (parsed.origin !== origin)
      return new Response(null, {
        status: 301,
        headers: { location: origin + path + parsed.search },
      });
    let body = "",
      status = 200;
    if (path === "/api/version" || path === "/version.json") {
      body = JSON.stringify(manifest);
      headers["content-type"] = "application/json";
    } else if (options.method === "POST") {
      body = "{}";
      status = 404;
      headers["content-type"] = "application/json";
    } else if (path.startsWith("/sitemap")) {
      body = '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"/>';
      headers["content-type"] = "application/xml";
    } else if (path === "/robots.txt") {
      body = `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`;
    } else if (path === "/assets/a.js") {
      body = "retained-old-asset";
    } else if (path === "/.well-known/seo-host-proof.txt") {
      try {
        body = await readFile(join(site, path), "utf8");
      } catch {
        status = 404;
      }
    } else if (path === "/admin" || path === "/api-test" || path === "/_bibi/index.html")
      body = loaded.shell;
    else if (path === "/node-test") body = "node fixture";
    else {
      status = path === "/" ? 200 : 404;
      body = loaded.shell.replace(
        "</head>",
        `<meta data-seo="ssr"><link href='${origin}/' data-fixture="reordered" rel='canonical'></head>`,
      );
      headers["x-bibi-seo-target-sha256"] = createHash("sha256")
        .update(path + parsed.search)
        .digest("hex");
    }
    return new Response(options.method === "HEAD" ? null : body, { status, headers });
  };
  const snapshots = [];
  for (const [index, dir] of [releases[0], releases[1], releases[0], releases[0]].entries()) {
    await rm(join(root, "current"), { force: true });
    await symlink(dir, join(root, "current"), process.platform === "win32" ? "junction" : "dir");
    if (index === 3) await rm(join(site, ".well-known/seo-host-proof.txt"));
    snapshots.push(
      await collectSeoHostSnapshot({
        baseUrl: origin,
        environmentRoot: root,
        previous: snapshots,
        request,
      }),
    );
  }
  const receipt = summarizeSeoHostProof(snapshots);
  verifySeoHostReceipt(receipt);
  assert.deepEqual(receipt.pointerCycle, ["A", "B", "A"]);
  const sameSource = structuredClone(snapshots),
    b = sameSource[1];
  const source = sameSource[0].fs.sourceSha,
    id = source + "-2";
  b.fs.current = b.fs.current.replace(b.fs.releaseId, id);
  b.fs.releaseId = id;
  b.fs.sourceSha = source;
  for (const response of [
    ...b.http.pages,
    ...b.http.heads,
    ...b.http.sitemaps,
    ...b.http.encoded.pages,
    b.http.encoded.head,
  ])
    response.release = id;
  for (const response of [b.http.api, b.http.frontend]) {
    response.body.sourceSha = source;
    response.body.releaseId = id;
  }
  verifySeoHostReceipt(summarizeSeoHostProof(sameSource));
  for (const key of [
    "dispatchReached",
    "headEmpty",
    "apiJsonPreserved",
    "exclusionsPreserved",
    "shellConfigMatched",
    "oldAssetMatched",
    "rollbackMatched",
    "cleanupVerified",
  ]) {
    const missing = structuredClone(receipt);
    delete missing[key];
    assert.throws(() => verifySeoHostReceipt(missing));
    assert.throws(() => verifySeoHostReceipt({ ...receipt, [key]: false }));
  }
  for (const change of [
    (s) =>
      (s[1].http.encoded.pages[0].targetSha256 = createHash("sha256")
        .update("/__seo-proof-missing/a%20b")
        .digest("hex")),
    (s) => (s[1].http.encoded.head.targetSha256 = "wrong"),
    (s) => (s[1].http.encoded.pages[0].status = 200),
    (s) => (s[1].http.encoded.head.body = "unexpected"),
    (s) => (s[1].http.pages[0].shell = "bad"),
    (s) => (s[1].fs.sourceSha = "c".repeat(40)),
    (s) => (s[1].http.sitemaps[0].release = "wrong"),
    (s) => (s[2].fs.siteSha256 = "bad"),
    (s) => (s[1].http.oldAsset.sha256 = "bad"),
    (s) => (s[0].http.redirects[0].status = 302),
    (s) => (s[3].fs.probeMissing = false),
    (s) => (s[1].fs.oldAsset.path = "/assets/different.js"),
    (s) => (s[1].http.exclusions[0].ssr = true),
  ]) {
    const invalid = structuredClone(snapshots);
    change(invalid);
    assert.throws(() => verifySeoHostReceipt(summarizeSeoHostProof(invalid)));
  }
  const before = calls;
  await assert.rejects(
    collectSeoHostSnapshot({
      baseUrl: "https://wrong.example.test",
      environmentRoot: root,
      request,
    }),
    /Canary origin/,
  );
  await writeFile(
    join(root, "config.json"),
    JSON.stringify({ ...config, environment: "production" }),
  );
  await assert.rejects(
    collectSeoHostSnapshot({ baseUrl: origin, environmentRoot: root, request }),
    /isolated staging-mode/,
  );
  assert.equal(calls, before, "unsafe target rejected before any network request");
  const cli = fileURLToPath(new URL("./seo-host-proof.mjs", import.meta.url));
  const receiptFile = join(root, "receipt.json");
  await writeFile(receiptFile, JSON.stringify(receipt));
  const verified = spawnSync(process.execPath, [cli, "--verify", receiptFile], {
    encoding: "utf8",
  });
  assert.equal(verified.status, 0, verified.stderr);
  assert.equal(verified.stdout.trim(), "SEO_HOST_PROOF_PASS");
  const rejected = spawnSync(
    process.execPath,
    [cli, "--base-url", origin, "--output", join(root, "rejected.json")],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /FAILED \(validation-or-http\)/);
  const empty = spawnSync(process.execPath, [cli], { cwd: root, encoding: "utf8" });
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /FAILED \(arguments\)/);
});
