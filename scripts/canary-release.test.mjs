import assert from "node:assert/strict";
import { test } from "node:test";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canaryOrigin, generateCanarySite, assertCanaryRelease } from "./canary-release.mjs";
import { root } from "./runtime.mjs";

const origin = "https://test.example.test";
const sourceSha = "a".repeat(40);
const ciRunId = "123";

async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), "canary-release-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("canary origin is an exact HTTPS origin, never a URL with credentials or a path", () => {
  assert.equal(canaryOrigin(origin), origin);
  assert.equal(canaryOrigin("https://example.test:8443"), "https://example.test:8443");
  for (const value of [
    undefined,
    "",
    " ",
    "not a URL",
    "http://example.test",
    "https://example.test/",
    "https://example.test/path",
    "https://example.test?",
    "https://example.test#",
    "https://user:pass@example.test",
    " https://example.test",
    "https://example.test\\path",
  ])
    assert.throws(() => canaryOrigin(value), /origin/i);
});

test("generated sibling site differs only in the URL literal; original is untouched", async (t) => {
  const dir = await temporary(t);
  const source = join(dir, "site"),
    target = join(dir, "canary");
  await cp(join(root, "site"), source, { recursive: true });
  assert.equal(await generateCanarySite({ origin, source, target }), target);
  const files = await readdir(source, { recursive: true, withFileTypes: true });
  assert.deepEqual(
    (await readdir(target, { recursive: true })).sort(),
    (await readdir(source, { recursive: true })).sort(),
  );
  for (const entry of files.filter((entry) => entry.isFile())) {
    const name = join(entry.parentPath, entry.name).slice(source.length + 1);
    const original = await readFile(join(source, name));
    const expected =
      name === "site.config.ts"
        ? Buffer.from(
            original
              .toString()
              .replace('url: "https://bibistudio.vn"', `url: ${JSON.stringify(origin)}`),
          )
        : original;
    assert.deepEqual(await readFile(join(target, name)), expected, name);
    assert.deepEqual(await readFile(join(root, "site", name)), original, name);
  }
  await assert.rejects(generateCanarySite({ origin, source, target }), /EEXIST/);
  await assert.rejects(generateCanarySite({ origin, source, target: source }), /sibling/i);
  await assert.rejects(
    generateCanarySite({ origin, source, target: join(dir, "nested", "site") }),
    /sibling/i,
  );
  await assert.rejects(
    generateCanarySite({ origin: "", source, target: join(dir, "invalid") }),
    /origin/i,
  );
});

test("profile generation fails closed when the site URL is not one top-level string literal", async (t) => {
  const dir = await temporary(t),
    source = join(dir, "site");
  await mkdir(source);
  for (const config of [
    "export default defineSite({});",
    "export default defineSite({ url: process.env.URL });",
    'export default defineSite({ url: "https://a.test", url: "https://b.test" });',
    'export default defineSite({ contact: { url: "https://a.test" } });',
  ]) {
    await writeFile(join(source, "site.config.ts"), config);
    await assert.rejects(
      generateCanarySite({ origin, source, target: join(dir, "canary") }),
      /URL/i,
    );
  }
});

async function releaseFixture(t) {
  const bundleDir = await temporary(t);
  await mkdir(join(bundleDir, "frontend/assets"), { recursive: true });
  await cp(join(root, "backend/dist/seo"), join(bundleDir, "backend/dist/seo"), {
    recursive: true,
  });
  const manifest = { schemaVersion: 1, releaseId: `${sourceSha}-${ciRunId}`, sourceSha, ciRunId };
  const capabilities = {
    version: 1,
    releaseId: manifest.releaseId,
    sourceSha,
    renderer: "/api/seo/render",
  };
  const site = {
    origin,
    name: "Fixture",
    staticPages: { "/": {} },
    notFound: { title: "Missing" },
    messages: {},
  };
  for (const [name, value] of Object.entries({
    "manifest.json": manifest,
    "frontend/version.json": manifest,
    "frontend/seo-capabilities.json": capabilities,
    "backend/seo-site.json": site,
    "backend/package.json": {},
    "backend/package-lock.json": {},
  }))
    await writeFile(join(bundleDir, name), JSON.stringify(value));
  await writeFile(
    join(bundleDir, "frontend/index.html"),
    '<head></head><div id="root"></div><script type="module"></script>',
  );
  await writeFile(
    join(bundleDir, "frontend/robots.txt"),
    `User-agent: *\n\nSitemap: ${origin}/sitemap.xml\n`,
  );
  await writeFile(join(bundleDir, "backend/dist/server.js"), "");
  return { bundleDir, origin, sourceSha, ciRunId };
}

test("canary assertions accept matching snapshot, robots, identities and SEO capability", async (t) => {
  const options = await releaseFixture(t);
  assert.equal((await assertCanaryRelease(options)).releaseId, `${sourceSha}-${ciRunId}`);
  for (const override of [
    { origin: "https://other.test" },
    { sourceSha: "b".repeat(40) },
    { ciRunId: "124" },
    { ciRunId: "" },
  ])
    await assert.rejects(assertCanaryRelease({ ...options, ...override }));
});

test("canary assertions reject absent/stale capabilities, snapshots, robots and frontend identity", async (t) => {
  for (const [name, transform] of [
    ["frontend/seo-capabilities.json", () => null],
    [
      "frontend/seo-capabilities.json",
      (data) => JSON.stringify({ ...JSON.parse(data), releaseId: "stale" }),
    ],
    [
      "backend/seo-site.json",
      (data) => JSON.stringify({ ...JSON.parse(data), origin: "https://other.test" }),
    ],
    ["frontend/version.json", (data) => JSON.stringify({ ...JSON.parse(data), ciRunId: "124" })],
    ["frontend/robots.txt", () => "User-agent: *\n"],
    ["frontend/robots.txt", () => "Sitemap: https://production.test/sitemap.xml\n"],
    ["frontend/robots.txt", (data) => data + "Sitemap: https://other.test/sitemap.xml\n"],
  ]) {
    const options = await releaseFixture(t),
      file = join(options.bundleDir, name);
    const changed = transform(await readFile(file, "utf8"));
    if (changed === null) await rm(file);
    else await writeFile(file, changed);
    await assert.rejects(assertCanaryRelease(options), undefined, name);
  }
});
