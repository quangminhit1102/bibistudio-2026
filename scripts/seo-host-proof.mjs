import { readFile, realpath, stat, writeFile } from "node:fs/promises";
import { resolve, join, dirname, sep } from "node:path";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import seo from "../ops/seo-routing.cjs";
import { isMain } from "./runtime.mjs";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const flags = [
  "dispatchReached",
  "headEmpty",
  "apiJsonPreserved",
  "exclusionsPreserved",
  "shellConfigMatched",
  "oldAssetMatched",
  "rollbackMatched",
  "cleanupVerified",
];
const redirectPath = "/__seo-proof/a%20b?x=a%26b&next=%252F+z";
const missingPath = "/__seo-proof-missing";
const encodedMissingPath = "/__seo-proof-missing/a%20b?x=a%26b";
const probePath = "/.well-known/seo-host-proof.txt";
const tail = (html) => html.slice(html.indexOf("</head>") + 7);
const canonical = (html) => {
  for (const link of html.match(/<link\b[^>]*>/gi) ?? []) {
    const attributes = Object.fromEntries(
      [...link.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)].map(
        ([, key, double, single, bare]) => [key.toLowerCase(), double ?? single ?? bare],
      ),
    );
    if (attributes.rel?.toLowerCase().split(/\s+/).includes("canonical")) return attributes.href;
  }
};
function redirectUrls(origin) {
  const url = new URL(origin);
  return ["http://" + url.host, "http://www." + url.host, "https://www." + url.host].map(
    (base) => base + redirectPath,
  );
}
function snapshotChecks(s) {
  if (!s?.fs || !s.http) return {};
  const { fs, http } = s;
  const identity =
    /^[a-f0-9]{40}$/.test(fs.sourceSha) &&
    typeof fs.releaseId === "string" &&
    new RegExp(`^${fs.sourceSha}-[1-9][0-9]*$`).test(fs.releaseId) &&
    fs.current?.endsWith("/" + fs.releaseId);
  const pages = http.pages ?? [];
  const headersMatch = (response) =>
    response.release === fs.releaseId &&
    response.shell === fs.shellSha256 &&
    response.site === fs.siteSha256 &&
    Number.isFinite(Date.parse(response.started)) &&
    Date.parse(response.started) >= fs.restartMtimeMs;
  const rendered =
    pages.length === 4 &&
    pages.every(
      (p, index) =>
        p.url === ["/", missingPath, "/", missingPath][index] &&
        p.status === (index % 2 ? 404 : 200) &&
        /data-seo="ssr"/.test(p.body) &&
        /text\/html/.test(p.type ?? "") &&
        headersMatch(p),
    );
  const heads = http.heads ?? [];
  const encoded = http.encoded;
  const encodedResponse = (response, head = false) =>
    response?.url === encodedMissingPath &&
    response.status === 404 &&
    /text\/html/.test(response.type ?? "") &&
    headersMatch(response) &&
    response.targetSha256 === hash(encodedMissingPath) &&
    (head
      ? response.body === ""
      : /data-seo="ssr"/.test(response.body) && hash(tail(response.body)) === fs.shellTailSha256);
  const encodedRendered =
    encoded?.pages?.length === 2 &&
    encoded.pages.every((p) => encodedResponse(p)) &&
    encodedResponse(encoded.head, true);
  const exclusions = http.exclusions ?? [];
  return {
    dispatchReached: identity && rendered && encodedRendered,
    headEmpty:
      encodedRendered &&
      heads.length === 3 &&
      heads.every(
        (h, index) => h.body === "" && h.status === [200, 404, 200][index] && headersMatch(h),
      ),
    apiJsonPreserved:
      http.api?.status === 200 &&
      http.api.body?.sourceSha === fs.sourceSha &&
      http.api.body?.releaseId === fs.releaseId &&
      http.post?.status === 404 &&
      /application\/json/.test(http.post.type ?? "") &&
      http.post.json === true,
    exclusionsPreserved:
      exclusions.length === 4 &&
      exclusions.every((e) => e.status === 200 && !e.ssr) &&
      http.staticShell?.sha256 === fs.shellSha256 &&
      http.staticShell.status === 200 &&
      (fs.probeMissing
        ? http.probe?.status === 404
        : http.probe?.status === 200 && http.probe.sha256 === fs.probeSha256),
    shellConfigMatched:
      rendered &&
      http.frontend?.status === 200 &&
      http.frontend.body?.sourceSha === fs.sourceSha &&
      http.frontend.body?.releaseId === fs.releaseId &&
      /^[a-f0-9]{64}$/.test(fs.siteSha256) &&
      pages.every(
        (p, index) =>
          hash(tail(p.body)) === fs.shellTailSha256 &&
          (index % 2 || canonical(p.body) === fs.origin + "/"),
      ) &&
      http.sitemaps?.length === 2 &&
      http.sitemaps.every(
        (p) =>
          headersMatch(p) &&
          p.status === 200 &&
          /(?:application|text)\/xml/.test(p.type ?? "") &&
          /<(?:urlset|sitemapindex)\b/.test(p.body),
      ) &&
      http.robots?.status === 200 &&
      http.robots.body
        .split(/\r?\n/)
        .filter((l) => /^Sitemap:/i.test(l))
        .join("") === `Sitemap: ${fs.origin}/sitemap.xml`,
    oldAssetMatched:
      http.oldAsset?.status === 200 &&
      http.oldAsset.path === fs.oldAsset?.path &&
      http.oldAsset.sha256 === fs.oldAsset?.sha256 &&
      /^\/assets\/[A-Za-z0-9_.-]+\.js$/.test(fs.oldAsset?.path ?? ""),
    cleanupVerified: fs.probeMissing === true && http.probe?.status === 404,
  };
}

export function summarizeSeoHostProof(snapshots) {
  const first = snapshots[0],
    second = snapshots[1],
    rollback = snapshots[2],
    cleanup = snapshots[3];
  const checks = snapshots.map(snapshotChecks);
  const receipt = {
    version: 1,
    measuredAt: snapshots.at(-1)?.measuredAt ?? new Date().toISOString(),
    sourceSha: first?.fs.sourceSha,
    releaseId: first?.fs.releaseId,
    snapshots,
  };
  for (const flag of flags) receipt[flag] = false;
  for (const flag of flags.slice(0, 6))
    receipt[flag] = snapshots.length === 4 && checks.every((c) => c[flag] === true);
  receipt.oldAssetMatched &&= snapshots.every(
    (s) => JSON.stringify(s.fs.oldAsset) === JSON.stringify(first.fs.oldAsset),
  );
  receipt.pointerCycle =
    first &&
    second &&
    rollback &&
    first.fs.releaseId !== second.fs.releaseId &&
    rollback.fs.releaseId === first.fs.releaseId &&
    rollback.fs.sourceSha === first.fs.sourceSha
      ? ["A", "B", "A"]
      : [];
  receipt.rollbackMatched =
    receipt.pointerCycle.length === 3 &&
    ["shellSha256", "siteSha256", "htaccessSha256", "current"].every(
      (k) => first.fs[k] === rollback.fs[k],
    ) &&
    first.http.pages[0]?.body === rollback.http.pages[0]?.body;
  receipt.cleanupVerified =
    receipt.rollbackMatched &&
    snapshots.length === 4 &&
    checks[3].cleanupVerified === true &&
    snapshots.slice(0, 3).every((s) => s.fs.probeMissing === false) &&
    ["releaseId", "sourceSha", "shellSha256", "siteSha256", "htaccessSha256", "current"].every(
      (k) => cleanup.fs[k] === first.fs[k],
    );
  receipt.redirectMatrix = snapshots.flatMap((s) => s.http?.redirects ?? []);
  return receipt;
}

export function verifySeoHostReceipt(receipt) {
  if (
    receipt?.version !== 1 ||
    !Array.isArray(receipt.snapshots) ||
    receipt.snapshots.length !== 4 ||
    !Number.isFinite(Date.parse(receipt.measuredAt))
  )
    throw new Error("Incomplete SEO host proof");
  const expected = summarizeSeoHostProof(receipt.snapshots);
  if (
    receipt.snapshots.some(
      (s, index) =>
        !Number.isFinite(Date.parse(s.measuredAt)) ||
        s.fs.origin !== receipt.snapshots[0].fs.origin ||
        (index > 0 &&
          Date.parse(s.measuredAt) < Date.parse(receipt.snapshots[index - 1].measuredAt)),
    )
  )
    throw new Error("Inconsistent canary measurement sequence");
  for (const key of ["sourceSha", "releaseId", "measuredAt", ...flags])
    if (receipt[key] !== expected[key] || (flags.includes(key) && receipt[key] !== true))
      throw new Error("SEO host proof failed: " + key);
  if (
    JSON.stringify(receipt.pointerCycle) !== JSON.stringify(["A", "B", "A"]) ||
    JSON.stringify(receipt.redirectMatrix) !== JSON.stringify(expected.redirectMatrix) ||
    expected.redirectMatrix.length !== 12
  )
    throw new Error("Incomplete SEO host redirect/pointer evidence");
  for (const snapshot of receipt.snapshots) {
    const urls = redirectUrls(snapshot.fs.origin);
    if (
      snapshot.http.redirects.length !== 3 ||
      snapshot.http.redirects.some(
        (r, index) =>
          r.url !== urls[index] ||
          r.status !== 301 ||
          r.location !== snapshot.fs.origin + redirectPath,
      )
    )
      throw new Error("SEO redirect matrix mismatch");
  }
}

export async function collectSeoHostSnapshot({
  baseUrl,
  environmentRoot,
  previous = [],
  request = fetch,
}) {
  const root = await realpath(environmentRoot);
  const config = JSON.parse(await readFile(join(root, "config.json"), "utf8"));
  if (config.environment !== "staging" || (await realpath(config.root)) !== root)
    throw new Error("Only an isolated staging-mode canary is permitted");
  const current = await realpath(join(root, "current"));
  if (dirname(current) !== join(root, "releases"))
    throw new Error("Unexpected canary release pointer");
  const manifest = JSON.parse(await readFile(join(current, "manifest.json"), "utf8"));
  const loaded = seo.readSeoRelease(current, manifest);
  if (!loaded || baseUrl !== loaded.site.origin || !baseUrl.startsWith("https://"))
    throw new Error("Canary origin must match the pinned SEO snapshot exactly");
  const rootUrl = new URL(baseUrl);
  if (
    rootUrl.username ||
    rootUrl.password ||
    rootUrl.pathname !== "/" ||
    rootUrl.search ||
    rootUrl.hash
  )
    throw new Error("Invalid canary origin");
  const assetPath = loaded.shell.match(/<script[^>]+src="(\/assets\/[^"?]+\.js)"/)?.[1];
  if (!assetPath || !/^\/assets\/[A-Za-z0-9_.-]+\.js$/.test(assetPath))
    throw new Error("Missing pinned shell entry asset");
  const oldAsset = previous[0]?.fs.oldAsset ?? {
    path: assetPath,
    sha256: hash(await readFile(join(current, "frontend", assetPath))),
  };
  const fs = {
    current: current.split(sep).join("/"),
    sourceSha: manifest.sourceSha,
    releaseId: manifest.releaseId,
    origin: loaded.site.origin,
    shellSha256: loaded.shellSha256,
    siteSha256: loaded.siteSha256,
    shellTailSha256: hash(tail(loaded.shell)),
    htaccessSha256: hash(await readFile(join(config.site, ".htaccess"))),
    restartMtimeMs: (await stat(join(root, "app/tmp/restart.txt"))).mtimeMs,
    oldAsset,
  };
  try {
    fs.probeSha256 = hash(await readFile(join(config.site, probePath)));
    fs.probeMissing = false;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    fs.probeMissing = true;
  }
  const get = async (url, method = "GET") => {
    const start = performance.now();
    const response = await request(url.startsWith("/") ? baseUrl + url : url, {
      method,
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
      ...(method === "POST" ? { headers: { "Content-Type": "application/json" }, body: "{}" } : {}),
    });
    const body = await response.text();
    return {
      url,
      status: response.status,
      body,
      type: response.headers.get("content-type"),
      location: response.headers.get("location"),
      release: response.headers.get("x-bibi-seo-release"),
      shell: response.headers.get("x-bibi-seo-shell"),
      site: response.headers.get("x-bibi-seo-site"),
      started: response.headers.get("x-bibi-seo-started"),
      targetSha256: response.headers.get("x-bibi-seo-target-sha256"),
      durationMs: performance.now() - start,
    };
  };
  const http = { pages: [], heads: [], redirects: [], exclusions: [] };
  for (const path of ["/", missingPath, "/", missingPath]) http.pages.push(await get(path));
  http.encoded = {
    pages: [await get(encodedMissingPath), await get(encodedMissingPath)],
    head: await get(encodedMissingPath, "HEAD"),
  };
  for (const path of ["/", missingPath, "/sitemap.xml"]) http.heads.push(await get(path, "HEAD"));
  for (const url of redirectUrls(baseUrl)) {
    const r = await get(url);
    http.redirects.push({ url, status: r.status, location: r.location });
  }
  const api = await get("/api/version");
  http.api = { status: api.status, body: JSON.parse(api.body) };
  const frontend = await get("/version.json");
  http.frontend = { status: frontend.status, body: JSON.parse(frontend.body) };
  const post = await get("/api/__seo-proof-missing", "POST");
  let json = false;
  try {
    JSON.parse(post.body);
    json = true;
  } catch {}
  http.post = { status: post.status, type: post.type, json };
  for (const path of ["/admin", "/api-test", "/node-test", "/_bibi/index.html"]) {
    const r = await get(path);
    http.exclusions.push({ path, status: r.status, ssr: /data-seo="ssr"/.test(r.body) });
    if (path === "/_bibi/index.html") http.staticShell = { status: r.status, sha256: hash(r.body) };
  }
  for (const [key, path] of [
    ["oldAsset", oldAsset.path],
    ["probe", probePath],
  ]) {
    const r = await get(path);
    http[key] = { path, status: r.status, sha256: hash(r.body) };
  }
  http.sitemaps = [];
  for (const path of ["/sitemap.xml", "/sitemap-1.xml"]) http.sitemaps.push(await get(path));
  http.robots = await get("/robots.txt");
  return { measuredAt: new Date().toISOString(), fs, http };
}

async function main() {
  const { values } = parseArgs({
    options: {
      "base-url": { type: "string" },
      output: { type: "string" },
      "environment-root": { type: "string" },
      verify: { type: "string" },
    },
  });
  if (values.verify) {
    verifySeoHostReceipt(JSON.parse(await readFile(resolve(values.verify), "utf8")));
    console.log("SEO_HOST_PROOF_PASS");
    return;
  }
  if (!values["base-url"] || !values.output)
    throw new Error(
      "Usage: --base-url <isolated-canary-origin> --output <receipt.json> [--environment-root <canary-root>] | --verify <receipt.json>",
    );
  const output = resolve(values.output);
  let snapshots = [];
  try {
    snapshots = JSON.parse(await readFile(output, "utf8")).snapshots;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (!Array.isArray(snapshots) || snapshots.length >= 4)
    throw new Error("Start a new receipt for a new proof cycle");
  snapshots.push(
    await collectSeoHostSnapshot({
      baseUrl: values["base-url"],
      environmentRoot: resolve(values["environment-root"] ?? process.cwd()),
      previous: snapshots,
    }),
  );
  const receipt = summarizeSeoHostProof(snapshots);
  await writeFile(output, JSON.stringify(receipt, null, 2) + "\n", { mode: 0o600 });
  const checks = snapshotChecks(snapshots.at(-1));
  if (
    flags.slice(0, 6).some((flag) => checks[flag] !== true) ||
    snapshots
      .at(-1)
      .http.redirects.some(
        (r, index) =>
          r.url !== redirectUrls(values["base-url"])[index] ||
          r.status !== 301 ||
          r.location !== values["base-url"] + redirectPath,
      ) ||
    (snapshots.length < 4 && snapshots.at(-1).fs.probeMissing)
  )
    throw new Error("Stop: canary routing failed");
  if (snapshots.length !== 4) {
    console.log(`SEO_HOST_PROOF_PENDING ${snapshots.length}/4 (A, B, rollback A, cleanup A)`);
    process.exitCode = 2;
    return;
  }
  verifySeoHostReceipt(receipt);
  console.log("SEO_HOST_PROOF_PASS");
}
if (isMain(import.meta.url))
  main().catch((error) => {
    const reason =
      error.code === "ENOENT"
        ? "file-missing"
        : error.message?.startsWith("Usage:")
          ? "arguments"
          : "validation-or-http";
    console.error(
      `SEO_HOST_PROOF_FAILED (${reason}): inspect local receipt; no hosting mutation performed`,
    );
    process.exitCode = 1;
  });
