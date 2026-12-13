import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm, cp } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import metadata from "../ops/content-metadata.cjs";
import lifecycle from "../ops/content-lifecycle.cjs";
import release from "../ops/release.cjs";
import database from "../ops/database-metadata.cjs";
import accessLogs from "../ops/access-log-metadata.cjs";
import profiles from "../ops/profile-metadata.cjs";
import visitors from "../ops/visitor-metadata.cjs";
import context from "../ops/visitor-context-metadata.cjs";
import controls from "../ops/visitor-controls-metadata.cjs";
import deploy from "../ops/deploy.cjs";
import seo from "../ops/seo-routing.cjs";
import receiver from "../ops/receiver.cjs";
import * as tar from "tar";
import { prepareCountryDataset } from "./prepare-geoip.mjs";

test("receiver stages both frozen009 profiles and rejects missing backup code or rehashed009", async (t) => {
  await prepareCountryDataset();
  const f = await nineFileFixture(t);
  const backend = join(f.dir, "backend");
  for (const name of [
    "access-log-migrations",
    "profile-migrations",
    "visitor-migrations",
    "visitor-context-migrations",
    "visitor-controls-migrations",
    "relay",
    "geoip",
  ])
    await cp(join("backend", name), join(backend, name), { recursive: true });
  for (const name of [
    "server.js",
    "access-logs/cli.js",
    "access-logs/probe-cli.js",
    "visitors/cli.js",
    "visitors/context-cli.js",
    "visitors/controls-cli.js",
    "content/cli.js",
    "content/backup-proof.js",
  ]) {
    await mkdir(join(backend, "dist", name, ".."), { recursive: true });
    await writeFile(join(backend, "dist", name), "// compiled fixture");
  }
  for (const name of ["package.json", "package-lock.json"])
    await writeFile(join(backend, name), "{}");
  await cp("backend/dist/profile", join(backend, "dist/profile"), { recursive: true });
  await writeFile(
    join(backend, "profile-runtime.json"),
    JSON.stringify(await profiles.createProfileRuntimeMetadata(backend)),
  );
  await mkdir(join(f.dir, "frontend/assets"), { recursive: true });
  await writeFile(join(f.dir, "frontend/index.html"), "<html></html>");
  const parts = await Promise.all([
    database.createDatabaseMetadata(resolve("backend")),
    accessLogs.createAccessLogMetadata(backend),
    profiles.createProfileMetadata(backend),
    visitors.createVisitorMetadata(backend),
    context.createVisitorContextMetadata(backend),
    controls.createVisitorControlsMetadata(backend),
  ]);
  const { writeContentProfile } = await import("./build.mjs");
  for (const [index, profile] of ["r0", "erp9"].entries()) {
    await writeContentProfile(backend, profile);
    const manifest = release.makeManifest(
      "e".repeat(40),
      String(index + 1),
      ...parts,
      await metadata.createContentMetadata(backend),
    );
    await writeFile(join(f.dir, "manifest.json"), JSON.stringify(manifest));
    await writeFile(join(f.dir, "frontend/version.json"), JSON.stringify(manifest));
    const root = await mkdtemp(join(tmpdir(), "receiver-nine-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const file = join(root, "release.tgz");
    const pack = async () => {
      await tar.c({ cwd: f.dir, file, gzip: true }, ["manifest.json", "frontend", "backend"]);
      return createHash("sha256")
        .update(await readFile(file))
        .digest("hex");
    };
    await receiver.acceptArchive(
      { root, site: join(f.dir, "frontend"), maxManagedBytes: 2e9 },
      manifest.releaseId,
      await pack(),
      file,
    );
    await rm(join(root, "releases", manifest.releaseId), { recursive: true });
    await rm(join(backend, "dist/content/backup-proof.js"));
    await assert.rejects(
      receiver.acceptArchive(
        { root, site: join(f.dir, "frontend"), maxManagedBytes: 2e9 },
        manifest.releaseId,
        await pack(),
        file,
      ),
    );
    await writeFile(join(backend, "dist/content/backup-proof.js"), "// compiled fixture");
    const ninth = join(backend, "content-migrations/009_erp_foundation.sql");
    const bytes = await readFile(ninth);
    await writeFile(ninth, Buffer.concat([bytes, Buffer.from("\n")]));
    manifest.content.migrationChecksums["009_erp_foundation.sql"] = createHash("sha256")
      .update(await readFile(ninth))
      .digest("hex");
    await writeFile(join(f.dir, "manifest.json"), JSON.stringify(manifest));
    await assert.rejects(
      receiver.acceptArchive(
        { root, site: join(f.dir, "frontend"), maxManagedBytes: 2e9 },
        manifest.releaseId,
        await pack(),
        file,
      ),
      /Frozen/,
    );
    await writeFile(ninth, bytes);
  }
});

test("content profiles retain schema8 host metadata and reject premature ERP artifacts", async (t) => {
  const { buildRelease, contentProfileFromArgs, writeContentProfile } = await import("./build.mjs");
  assert.equal(contentProfileFromArgs([]), "r0");
  assert.equal(contentProfileFromArgs(["--content-profile", "erp9"]), "erp9");
  for (const args of [
    ["--content-profile"],
    ["--content-profile", "unknown"],
    ["--content-profile", "r0", "--content-profile", "erp9"],
  ])
    assert.throws(() => contentProfileFromArgs(args));
  await assert.rejects(buildRelease({ contentProfile: "unknown" }));
  const f = await capabilityFixture(t);
  const original = await readFile("backend/content-capability.json", "utf8");
  await writeContentProfile(join(f.dir, "backend"), "r0");
  assert.deepEqual(
    JSON.parse(await readFile(join(f.dir, "backend/content-capability.json"), "utf8")),
    { requiredMin: 8, compatibleMax: 9, migrateTarget: 8, erpWrites: false },
  );
  await assert.rejects(metadata.createContentMetadata(join(f.dir, "backend")), /009|capability/);
  await rm(join(f.dir, "backend/content-capability.json"));
  const actual = await metadata.createContentMetadata(join(f.dir, "backend"));
  assert.equal(actual.compatibleMax, 8);
  assert.equal(Object.keys(actual.migrationChecksums).length, 8);
  await metadata.verifyContentAssets(join(f.dir, "backend"), actual);
  await writeContentProfile(join(f.dir, "backend"), "erp9");
  await assert.rejects(metadata.createContentMetadata(join(f.dir, "backend")));
  await assert.rejects(metadata.verifyContentAssets(join(f.dir, "backend"), actual));
  await writeFile(
    join(f.dir, "backend/content-capability.json"),
    JSON.stringify({
      requiredMin: 8,
      compatibleMax: 9,
      migrateTarget: 8,
      erpWrites: true,
    }),
  );
  await assert.rejects(metadata.verifyContentAssets(join(f.dir, "backend"), actual));
  assert.equal(await readFile("backend/content-capability.json", "utf8"), original);
});

test("pinned nine-file metadata validates exact profiles and compares only the installed prefix", () => {
  const names = [
    "001_content.sql",
    "002_content_v9.sql",
    "003_content_catalogue.sql",
    "004_customers_inventory.sql",
    "005_product_seo_en.sql",
    "006_blog_en.sql",
    "007_homepage_hero.sql",
    "008_hero_design.sql",
    "009_erp_foundation.sql",
  ];
  const hashes = Object.fromEntries(names.map((name, i) => [name, String(i + 1).repeat(64)]));
  hashes[names[8]] = metadata.ERP_009_SHA256;
  const content = { requiredMin: 8, compatibleMax: 9, migrationChecksums: hashes };
  const eight = Object.fromEntries(Object.entries(hashes).slice(0, 8));
  assert.doesNotThrow(() => metadata.validateContentMetadata(content));
  assert.doesNotThrow(() =>
    metadata.checkContentCompatibility(content, {
      version: 8,
      installedVersion: 8,
      state: "complete",
      migrationChecksums: eight,
    }),
  );
  assert.doesNotThrow(() =>
    metadata.checkContentCompatibility(content, {
      version: 9,
      installedVersion: 9,
      state: "complete",
      migrationChecksums: hashes,
    }),
  );
  for (const status of [
    { version: 10, state: "complete", migrationChecksums: hashes },
    { version: 9, state: "dirty", migrationChecksums: hashes },
    { version: 9, state: "complete", migrationChecksums: eight },
    {
      version: 9,
      state: "complete",
      migrationChecksums: { ...hashes, "009_erp_foundation.sql": "0".repeat(64) },
    },
  ])
    assert.throws(() => metadata.checkContentCompatibility(content, status));
  assert.throws(() =>
    metadata.checkContentCompatibility(
      { ...content, requiredMin: 9 },
      { version: 8, state: "complete", migrationChecksums: eight },
    ),
  );
});

test("frozen009 artifacts pin identical bytes for R0 and ERP and reject asset/profile drift", async (t) => {
  const { writeContentProfile } = await import("./build.mjs");
  const f = await capabilityFixture(t);
  const backend = join(f.dir, "backend");
  const ninth = join(backend, "content-migrations/009_erp_foundation.sql");
  await writeFile(ninth, "SELECT 9;\n");
  await assert.rejects(metadata.createContentMetadata(backend));
  await writeContentProfile(backend, "r0");
  await assert.rejects(metadata.createContentMetadata(backend), /Frozen/);
  await cp("backend/content-migrations/009_erp_foundation.sql", ninth);
  const r0 = await metadata.createContentMetadata(backend);
  assert.equal(r0.requiredMin, 8);
  assert.equal(r0.compatibleMax, 9);
  await metadata.verifyContentAssets(backend, r0);
  await writeContentProfile(backend, "erp9");
  const erp = await metadata.createContentMetadata(backend);
  assert.equal(erp.requiredMin, 9);
  assert.deepEqual(erp.migrationChecksums, r0.migrationChecksums);
  await metadata.verifyContentAssets(backend, erp);
  await assert.rejects(metadata.verifyContentAssets(backend, r0));
  await writeFile(ninth, "SELECT 10;\n");
  await assert.rejects(metadata.verifyContentAssets(backend, erp));
  await assert.rejects(metadata.createContentMetadata(backend), /Frozen/);
  await rm(ninth);
  await assert.rejects(metadata.verifyContentAssets(backend, erp));
});

async function capabilityFixture(t) {
  const f = await fixture(t);
  await cp("backend/content-migrations", join(f.dir, "backend/content-migrations"), {
    recursive: true,
    filter: (source) => !source.endsWith("009_erp_foundation.sql"),
  });
  await cp(
    "backend/content-translations.en.json",
    join(f.dir, "backend/content-translations.en.json"),
  );
  return f;
}

test("frozen009 metadata carries both profiles without enabling R0 ERP writes", async () => {
  const backend = resolve("backend");
  const r0 = await metadata.createContentMetadata(backend);
  assert.equal(r0.requiredMin, 8);
  assert.equal(r0.compatibleMax, 9);
  assert.equal(Object.keys(r0.migrationChecksums).length, 9);
  assert.equal(
    r0.migrationChecksums["009_erp_foundation.sql"],
    createHash("sha256")
      .update(await readFile(join(backend, "content-migrations/009_erp_foundation.sql")))
      .digest("hex"),
  );
  await metadata.verifyContentAssets(backend, r0);
  const erp = await metadata.createContentMetadata(backend, {
    requiredMin: 9,
    compatibleMax: 9,
    migrateTarget: 9,
    erpWrites: true,
  });
  assert.equal(erp.requiredMin, 9);
  assert.deepEqual(erp.migrationChecksums, r0.migrationChecksums);
  assert.deepEqual(JSON.parse(await readFile(join(backend, "content-capability.json"), "utf8")), {
    requiredMin: 8,
    compatibleMax: 9,
    migrateTarget: 8,
    erpWrites: false,
  });
});

test("manifest8 requires content and keeps prior manifest compatibility", async () => {
  const backend = resolve("backend");
  const parts = await Promise.all([
    database.createDatabaseMetadata(backend),
    accessLogs.createAccessLogMetadata(backend),
    profiles.createProfileMetadata(backend),
    visitors.createVisitorMetadata(backend),
    context.createVisitorContextMetadata(backend),
    controls.createVisitorControlsMetadata(backend),
    metadata.createContentMetadata(backend),
  ]);
  const manifest = release.makeManifest("a".repeat(40), "123", ...parts);
  assert.equal(manifest.schemaVersion, 8);
  assert.deepEqual(Object.keys(manifest.content.migrationChecksums), [
    "001_content.sql",
    "002_content_v9.sql",
    "003_content_catalogue.sql",
    "004_customers_inventory.sql",
    "005_product_seo_en.sql",
    "006_blog_en.sql",
    "007_homepage_hero.sql",
    "008_hero_design.sql",
    "009_erp_foundation.sql",
  ]);
  assert.equal(manifest.content.requiredMin, 8);
  assert.equal(manifest.content.compatibleMax, 9);
  assert.equal(
    manifest.content.migrationChecksums["005_product_seo_en.sql"],
    createHash("sha256")
      .update(await readFile(resolve(backend, "content-migrations/005_product_seo_en.sql")))
      .digest("hex"),
  );
  assert.deepEqual(release.validateManifest(manifest), manifest);
  assert.throws(() => release.validateManifest({ ...manifest, content: undefined }));
  assert.throws(() => release.validateManifest({ ...manifest, schemaVersion: 7 }));
});

test("007 inventory rejects a stale six-file host and retains capability eight", async (t) => {
  const f = await capabilityFixture(t);
  const content = await metadata.createContentMetadata(join(f.dir, "backend"));
  assert.equal(Object.keys(content.migrationChecksums).length, 8);
  assert.equal(content.requiredMin, 8);
  const { execFileSync } = await import("node:child_process");
  const { createRequire } = await import("node:module");
  const dir = await mkdtemp(join(tmpdir(), "hero-stale-host-"));
  try {
    const file = join(dir, "metadata.cjs");
    await writeFile(
      file,
      execFileSync("git", ["show", "721a6ec:ops/content-metadata.cjs"], { encoding: "utf8" }),
    );
    const old = createRequire(import.meta.url)(file);
    assert.throws(() => old.validateContentMetadata(content), /Invalid content metadata/);
    assert.equal(
      content.migrationChecksums["007_homepage_hero.sql"],
      createHash("sha256")
        .update(await readFile(resolve("backend/content-migrations/007_homepage_hero.sql")))
        .digest("hex"),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "bibi-content-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "backend/content-migrations"), { recursive: true });
  await writeFile(
    join(dir, "backend/content-migrations/001_content.sql"),
    "CREATE TABLE sample (id INT);",
  );
  await writeFile(
    join(dir, "backend/content-migrations/002_content_v9.sql"),
    "ALTER TABLE sample ADD COLUMN name VARCHAR(10) NULL;\nCREATE TABLE media (id VARCHAR(36) PRIMARY KEY) ENGINE=InnoDB;",
  );
  const content = await metadata.createContentMetadata(join(dir, "backend"));
  return { dir, manifest: { content } };
}
const backupReceipt = { verified: true, profiles: true, sha256: "a".repeat(64), bytes: 100 };

async function nineFileFixture(t, profile = "r0") {
  const f = await capabilityFixture(t);
  const backend = join(f.dir, "backend");
  await cp(
    "backend/content-migrations/009_erp_foundation.sql",
    join(backend, "content-migrations/009_erp_foundation.sql"),
  );
  const { writeContentProfile } = await import("./build.mjs");
  await writeContentProfile(backend, profile);
  f.manifest.content = await metadata.createContentMetadata(backend);
  return f;
}

test("R0 stays at8 then accepts pinned9 rollback after ERP write with verified backup", async (t) => {
  const r0 = await nineFileFixture(t);
  const writer = await nineFileFixture(t, "erp9");
  const root = await mkdtemp(join(tmpdir(), "erp-floor-lifecycle-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  r0.manifest.releaseId = "e".repeat(40) + "-1";
  const floorDir = join(root, "releases", r0.manifest.releaseId);
  await cp(r0.dir, floorDir, { recursive: true });
  r0.dir = floorDir;
  await writeFile(join(r0.dir, "manifest.json"), JSON.stringify(r0.manifest));
  const config = { root };
  const original = await capabilityFixture(t);
  original.manifest.content = await metadata.createContentMetadata(join(original.dir, "backend"));
  let installed = 8;
  const calls = [];
  const run = async (_config, _dir, action) => {
    if (_dir === original.dir && installed === 9)
      assert.fail("Historical original8 must not run against schema9");
    calls.push(action);
    if (action === "content-status")
      return {
        state: "complete",
        version: installed,
        installedVersion: installed,
        migrationChecksums: Object.fromEntries(
          Object.entries(r0.manifest.content.migrationChecksums).slice(0, installed),
        ),
      };
    if (action === "content-migrate") {
      installed = 9;
      return {
        contentBackup: {
          verified: true,
          profiles: true,
          receiptHash: "b".repeat(64),
          schemaVersion: 8,
        },
      };
    }
    return {
      ok: true,
      english: Object.fromEntries(
        ["products", "posts", "categories"].map((key) => [
          key,
          {
            applied: 0,
            alreadyFilled: 0,
            skippedForDrift: 0,
            notFound: 0,
            driftSlugs: [],
            notFoundSlugs: [],
          },
        ]),
      ),
    };
  };
  await writeFile(
    join(r0.dir, "backend/content-translations.en.json"),
    JSON.stringify({ products: [], posts: [], categories: [] }),
  );
  await writeFile(
    join(writer.dir, "backend/content-translations.en.json"),
    JSON.stringify({ products: [], posts: [], categories: [] }),
  );
  await lifecycle.prepareContent(config, original, r0, { backupReceipt, run });
  assert.equal(installed, 8);
  assert.ok(!calls.includes("content-migrate"));
  await writeFile(
    join(original.dir, "backend/content-translations.en.json"),
    JSON.stringify({ products: [], posts: [], categories: [] }),
  );
  await lifecycle.prepareContent(config, r0, original, { backupReceipt, run });
  assert.equal(installed, 8);
  await lifecycle.prepareContent(config, original, r0, { backupReceipt, run });
  assert.equal(installed, 8);
  assert.ok(!calls.includes("content-migrate"));
  await assert.rejects(
    lifecycle.prepareContent(config, original, writer, { backupReceipt, run }),
    /R0/,
  );
  assert.equal(installed, 8);
  await lifecycle.prepareContent(config, r0, writer, { backupReceipt, run });
  assert.equal(installed, 9);
  await lifecycle.prepareContent(config, writer, r0, { backupReceipt, run });
  await assert.rejects(
    lifecycle.prepareContent(config, r0, original, { backupReceipt, run }),
    /Incompatible/,
  );
  const before = calls.length;
  await assert.rejects(
    lifecycle.prepareContent(config, r0, writer, {
      backupReceipt: { ...backupReceipt, verified: false },
      run,
    }),
    /backup/,
  );
  assert.equal(calls.length, before);
});

test("schema9 refuses pre-content targets and observes transitive rollback through pinned R0", async (t) => {
  const r0 = await nineFileFixture(t),
    original = await capabilityFixture(t);
  original.manifest.content = await metadata.createContentMetadata(join(original.dir, "backend"));
  const root = await mkdtemp(join(tmpdir(), "erp-floor-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const id = "f".repeat(40) + "-1";
  await cp(r0.dir, join(root, "releases", id), { recursive: true });
  r0.dir = join(root, "releases", id);
  r0.manifest.releaseId = id;
  await writeFile(join(r0.dir, "manifest.json"), JSON.stringify(r0.manifest));
  await writeFile(
    join(root, "erp-rollback-floor.json"),
    JSON.stringify({ version: 1, releaseId: id }),
  );
  const legacy = { dir: original.dir, manifest: {} };
  const run = async (_config, dir) => ({
    state: "complete",
    version: dir === r0.dir ? 9 : 8,
    installedVersion: dir === r0.dir ? 9 : 8,
    migrationChecksums: Object.fromEntries(
      Object.entries(r0.manifest.content.migrationChecksums).slice(0, dir === r0.dir ? 9 : 8),
    ),
  });
  for (const [current, target] of [
    [r0, legacy],
    [legacy, original],
    [legacy, legacy],
  ])
    await assert.rejects(
      lifecycle.prepareContent({ root }, current, target, { backupReceipt, run }),
      /R0|floor|Incompatible|nine/i,
    );
});

test("008 inventory uses existing capability eight and requires updated host tools while retaining old manifests", async (t) => {
  const f = await capabilityFixture(t);
  const actual = await metadata.createContentMetadata(join(f.dir, "backend"));
  const { execFileSync } = await import("node:child_process");
  const { createRequire } = await import("node:module");
  const dir = await mkdtemp(join(tmpdir(), "designer-metadata-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "old.cjs");
  await writeFile(
    file,
    execFileSync("git", ["show", "3c3b822:ops/content-metadata.cjs"], { encoding: "utf8" }),
  );
  const old = createRequire(import.meta.url)(file);
  assert.throws(() => old.validateContentMetadata(actual), /Invalid content metadata/);
  const previous = {
    ...actual,
    migrationChecksums: Object.fromEntries(Object.entries(actual.migrationChecksums).slice(0, 7)),
  };
  metadata.validateContentMetadata(previous);
  old.validateContentMetadata(previous);
  const status = { version: 8, state: "complete", migrationChecksums: previous.migrationChecksums };
  metadata.checkContentCompatibility(previous, status);
  old.checkContentCompatibility(previous, status);
});

test("eighth metadata pins all ordered checksums and remains capability eight", async (t) => {
  const f = await capabilityFixture(t);
  const actual = await metadata.createContentMetadata(join(f.dir, "backend"));
  const entries = Object.entries(actual.migrationChecksums);
  assert.equal(entries.length, 8);
  assert.equal(entries[6][0], "007_homepage_hero.sql");
  assert.equal(actual.requiredMin, 8);
  assert.equal(actual.compatibleMax, 8);
  for (const [name, checksum] of entries)
    assert.equal(
      checksum,
      createHash("sha256")
        .update(await readFile(resolve("backend/content-migrations", name)))
        .digest("hex"),
    );
  for (let count = 1; count <= 8; count++)
    assert.doesNotThrow(() =>
      metadata.validateContentMetadata({
        ...actual,
        migrationChecksums: Object.fromEntries(entries.slice(0, count)),
      }),
    );
  for (const checksums of [
    Object.fromEntries(entries.filter(([name]) => name !== "006_blog_en.sql")),
    { ...actual.migrationChecksums, "008_unknown.sql": "a".repeat(64) },
    { ...Object.fromEntries(entries.slice(0, 6)), "007_wrong.sql": "a".repeat(64) },
  ])
    assert.throws(() =>
      metadata.validateContentMetadata({ ...actual, migrationChecksums: checksums }),
    );
  const dir = await mkdtemp(join(tmpdir(), "hero-content-release-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp(resolve("backend/content-migrations"), join(dir, "content-migrations"), {
    recursive: true,
    filter: (source) => !source.endsWith("009_erp_foundation.sql"),
  });
  await cp(
    resolve("backend/content-translations.en.json"),
    join(dir, "content-translations.en.json"),
  );
  await metadata.verifyContentAssets(dir, actual);
  await writeFile(join(dir, "content-migrations/007_homepage_hero.sql"), "changed");
  await assert.rejects(metadata.verifyContentAssets(dir, actual), /checksum mismatch/);
});

test("real activation A/B/A and legacy rollback regenerate release-specific SEO rules and retain old assets", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "seo-cycle-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = {
    root,
    site: join(root, "site"),
    environment: "staging",
    maxManagedBytes: 2e9,
    baseUrl: "https://example.test",
  };
  await mkdir(config.site);
  await writeFile(join(config.site, ".htaccess"), "initial");
  const manifests = [];
  for (const [index, key] of ["a", "b", "c", "d"].entries()) {
    const manifest = release.makeManifest(key.repeat(40), String(index + 1));
    manifests.push(manifest);
    const dir = join(root, "releases", manifest.releaseId);
    await mkdir(join(dir, "frontend/assets"), { recursive: true });
    await mkdir(join(dir, "backend/dist/seo"), { recursive: true });
    await writeFile(join(dir, "manifest.json"), JSON.stringify(manifest));
    await writeFile(
      join(dir, "frontend/index.html"),
      '<html><head></head><body><div id="root"></div><script src="/assets/' +
        key +
        '.js"></script></body></html>',
    );
    await writeFile(join(dir, "frontend/assets", key + ".js"), key);
    if (index === 2) continue;
    await writeFile(
      join(dir, "frontend/seo-capabilities.json"),
      JSON.stringify(seo.makeSeoCapabilities(manifest)),
    );
    await writeFile(
      join(dir, "backend/seo-site.json"),
      JSON.stringify({
        origin: `https://${key}.example.test`,
        name: key,
        staticPages: { "/": {} },
        notFound: { title: "Missing" },
        messages: {},
      }),
    );
    for (const name of ["render.js", "routes.js"])
      await writeFile(join(dir, "backend/dist/seo", name), "module.exports={};");
    await writeFile(join(dir, "backend/dist/seo/model.js"), "exports.seoOrigin=value=>value;");
  }
  const pages = [];
  const rendererProbes = [];
  let rendererStatus = 200;
  let rendererType = "text/html";
  let rendererThrows = false;
  const outgoingWorkers = [
    { status: 404, type: "application/json", releaseId: "outgoing-legacy" },
    { status: 200, type: "text/html", releaseId: "outgoing-seo" },
  ];
  const setTimeout = globalThis.setTimeout;
  let now = Date.now();
  t.mock.method(globalThis, "setTimeout", (callback, delay, ...args) => {
    now += delay;
    return setTimeout(callback, 0, ...args);
  });
  let frontendStatus = 200;
  let failedRelease;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (url) => {
    const manifest = JSON.parse(await readFile(join(root, "current/manifest.json"), "utf8"));
    const path = new URL(url).pathname;
    if (path === "/api/seo/render") {
      rendererProbes.push(manifest.releaseId);
      assert.equal(restartedRelease, manifest.releaseId);
      if (rendererThrows) throw new Error("Renderer unavailable");
      const worker = outgoingWorkers.shift();
      return new Response("renderer", {
        status: worker?.status ?? rendererStatus,
        headers: {
          "content-type": worker?.type ?? rendererType,
          "X-Bibi-SEO-Release": worker?.releaseId ?? manifest.releaseId,
        },
      });
    }
    if (["/api/version", "/version.json"].includes(path)) return Response.json(manifest);
    if (path === "/catalogue/motivation-ca-phe-nguoi-thuong.jpeg")
      return new Response("image", { headers: { "content-type": "image/jpeg" } });
    pages.push(path);
    const expected =
      manifest.releaseId === manifests[2].releaseId
        ? "/products/ca-phe-voi-nguoi-thuong-notebook"
        : "/";
    return new Response("page", {
      status:
        path === expected ? (manifest.releaseId === failedRelease ? 503 : frontendStatus) : 404,
      headers: { "content-type": "text/html" },
    });
  });
  let restartedRelease;
  const hooks = {
    install: async () => {},
    restart: async () => {
      const manifest = JSON.parse(await readFile(join(root, "current/manifest.json"), "utf8"));
      restartedRelease = manifest.releaseId;
    },
  };
  const rules = () => readFile(join(config.site, ".htaccess"), "utf8");
  await deploy.activateRelease(config, manifests[0].releaseId, hooks);
  assert.equal(rendererProbes.length, 3);
  const a = await rules();
  assert.match(a, /https:\/\/a.example.test%1/);
  await deploy.activateRelease(config, manifests[1].releaseId, hooks);
  assert.match(await rules(), /https:\/\/b.example.test%1/);
  assert.equal(await readFile(join(config.site, "assets/a.js"), "utf8"), "a");
  await deploy.rollbackRelease(config, manifests[0].releaseId, hooks);
  assert.equal(await rules(), a);
  await deploy.activateRelease(config, manifests[2].releaseId, hooks);
  assert.doesNotMatch(await rules(), /api\/seo/);
  await deploy.rollbackRelease(config, manifests[0].releaseId, hooks);
  assert.equal(await rules(), a);
  assert.deepEqual(pages, ["/", "/", "/", "/products/ca-phe-voi-nguoi-thuong-notebook", "/"]);
  assert.deepEqual(
    rendererProbes,
    [0, 0, 0, 1, 0, 0].map((index) => manifests[index].releaseId),
  );
  let recoveryStarted;
  const recoveryHooks = {
    ...hooks,
    restart: async () => {
      await hooks.restart();
      if (restartedRelease === manifests[0].releaseId) {
        recoveryStarted = now;
        outgoingWorkers.push(
          ...Array.from({ length: 25 }, () => ({
            status: 200,
            type: "text/html",
            releaseId: failedRelease,
          })),
        );
      }
    },
  };
  for (const operation of [deploy.activateRelease, deploy.rollbackRelease]) {
    failedRelease = manifests[operation === deploy.activateRelease ? 3 : 1].releaseId;
    await assert.rejects(operation(config, failedRelease, recoveryHooks), (error) => {
      assert.match(error.message, /Frontend HTTP check failed/);
      assert.doesNotMatch(error.message, /(?:ROLLBACK|RECOVERY) FAILED/);
      return true;
    });
    assert.equal(await rules(), a);
    assert.ok(now - recoveryStarted >= 45000);
    assert.ok(now - recoveryStarted < 60000);
    assert.equal(
      JSON.parse(await readFile(join(root, "current/manifest.json"), "utf8")).releaseId,
      manifests[0].releaseId,
    );
  }
  failedRelease = undefined;
  for (const [status, type, throws] of [
    [404, "application/json", false],
    [200, "application/json", false],
    [503, "text/html", false],
    [200, "text/html", true],
  ]) {
    await deploy.rollbackRelease(config, manifests[2].releaseId, hooks);
    const probesBeforeFailure = rendererProbes.length;
    const failureStarted = now;
    rendererStatus = status;
    rendererType = type;
    rendererThrows = throws;
    await assert.rejects(
      deploy.rollbackRelease(config, manifests[0].releaseId, hooks),
      /Routing mode mismatch/,
    );
    assert.ok(rendererProbes.length - probesBeforeFailure > 5);
    assert.ok(now - failureStarted >= 60000);
    assert.equal(
      JSON.parse(await readFile(join(root, "current/manifest.json"), "utf8")).releaseId,
      manifests[2].releaseId,
    );
    assert.doesNotMatch(await rules(), /api\/seo/);
  }
  rendererStatus = 200;
  rendererType = "text/html";
  rendererThrows = false;
  await deploy.rollbackRelease(config, manifests[0].releaseId, hooks);
  assert.equal(await rules(), a);
  frontendStatus = 503;
  await assert.rejects(
    deploy.rollbackRelease(config, manifests[0].releaseId, hooks),
    /Frontend HTTP check failed/,
  );
});

test("activation refuses malformed SEO capabilities before install, database work or pointer changes; absent capability stays legacy", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "seo-release-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manifest = release.makeManifest("c".repeat(40), "42");
  const dir = join(root, "releases", manifest.releaseId);
  await mkdir(join(dir, "frontend"), { recursive: true });
  await writeFile(join(dir, "manifest.json"), JSON.stringify(manifest));
  assert.equal(
    (await deploy.inspectRelease({ root }, manifest.releaseId)).manifest.releaseId,
    manifest.releaseId,
  );
  await writeFile(
    join(dir, "frontend/seo-capabilities.json"),
    JSON.stringify({ ...seo.makeSeoCapabilities(manifest), sourceSha: "d".repeat(40) }),
  );
  let installed = false;
  await assert.rejects(
    deploy.activateRelease({ root, environment: "staging" }, manifest.releaseId, {
      install: async () => {
        installed = true;
      },
    }),
    /SEO capabilities mismatch/,
  );
  assert.equal(installed, false);
  await assert.rejects(readFile(join(root, "current")), { code: "ENOENT" });
});

test("previous one-file content release remains inspectable with exact checksums", async (t) => {
  const f = await fixture(t);
  await rm(join(f.dir, "backend/content-migrations/002_content_v9.sql"));
  const old = await metadata.createContentMetadata(join(f.dir, "backend"));
  assert.deepEqual(Object.keys(old.migrationChecksums), ["001_content.sql"]);
  await metadata.verifyContentAssets(join(f.dir, "backend"), old);
  assert.throws(() =>
    metadata.validateContentMetadata({
      ...old,
      migrationChecksums: { "002_content_v9.sql": "a".repeat(64) },
    }),
  );
  assert.throws(() =>
    metadata.validateContentMetadata({
      ...old,
      migrationChecksums: { ...old.migrationChecksums, "003_unknown.sql": "a".repeat(64) },
    }),
  );
  await assert.rejects(metadata.verifyContentAssets(join(f.dir, "backend"), f.manifest.content));
});

test("content metadata accepts the third migration only as 003_content_catalogue.sql", async (t) => {
  const f = await fixture(t);
  const two = f.manifest.content;
  const withThird = (name, base = two.migrationChecksums) => ({
    ...two,
    migrationChecksums: { ...base, [name]: "a".repeat(64) },
  });
  assert.deepEqual(
    Object.keys(
      metadata.validateContentMetadata(withThird("003_content_catalogue.sql")).migrationChecksums,
    ),
    ["001_content.sql", "002_content_v9.sql", "003_content_catalogue.sql"],
  );
  assert.throws(() => metadata.validateContentMetadata(withThird("003_other.sql")));
  assert.throws(() =>
    metadata.validateContentMetadata(
      withThird("003_content_catalogue.sql", {
        "001_content.sql": two.migrationChecksums["001_content.sql"],
      }),
    ),
  );
  await writeFile(join(f.dir, "backend/content-migrations/003_content_catalogue.sql"), "SELECT 1;");
  const three = await metadata.createContentMetadata(join(f.dir, "backend"));
  assert.equal(Object.keys(three.migrationChecksums).length, 3);
  await metadata.verifyContentAssets(join(f.dir, "backend"), three);
  await assert.rejects(metadata.verifyContentAssets(join(f.dir, "backend"), two));
});

test("content metadata accepts four migrations but rejects a gap or a wrong fourth name", async (t) => {
  const f = await fixture(t);
  const three = {
    ...f.manifest.content,
    migrationChecksums: {
      ...f.manifest.content.migrationChecksums,
      "003_content_catalogue.sql": "a".repeat(64),
    },
  };
  const four = {
    ...three,
    migrationChecksums: {
      ...three.migrationChecksums,
      "004_customers_inventory.sql": "b".repeat(64),
    },
  };
  assert.deepEqual(metadata.validateContentMetadata(four), four);
  for (const migrationChecksums of [
    { ...three.migrationChecksums, "004_wrong.sql": "b".repeat(64) },
    { ...f.manifest.content.migrationChecksums, "004_customers_inventory.sql": "b".repeat(64) },
  ])
    assert.throws(() => metadata.validateContentMetadata({ ...four, migrationChecksums }));
  await writeFile(join(f.dir, "backend/content-migrations/003_content_catalogue.sql"), "SELECT 1;");
  await writeFile(
    join(f.dir, "backend/content-migrations/004_customers_inventory.sql"),
    "SELECT 2;",
  );
  const actual = await metadata.createContentMetadata(join(f.dir, "backend"));
  assert.equal(Object.keys(actual.migrationChecksums).length, 4);
  await metadata.verifyContentAssets(join(f.dir, "backend"), actual);
  await assert.rejects(metadata.verifyContentAssets(join(f.dir, "backend"), three));
});

test("content metadata pins assets and rejects altered SQL", async (t) => {
  const f = await fixture(t);
  await metadata.verifyContentAssets(join(f.dir, "backend"), f.manifest.content);
  await writeFile(join(f.dir, "backend/content-migrations/001_content.sql"), "changed");
  await assert.rejects(metadata.verifyContentAssets(join(f.dir, "backend"), f.manifest.content));
});

async function fiveFileFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "bibi-content-five-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp(resolve("backend/content-migrations"), join(dir, "backend/content-migrations"), {
    recursive: true,
    filter: (source) => !source.endsWith("009_erp_foundation.sql"),
  });
  await rm(join(dir, "backend/content-migrations/006_blog_en.sql"), { force: true });
  await rm(join(dir, "backend/content-migrations/007_homepage_hero.sql"), { force: true });
  await rm(join(dir, "backend/content-migrations/008_hero_design.sql"), { force: true });
  const content = await metadata.createContentMetadata(join(dir, "backend"));
  assert.equal(Object.keys(content.migrationChecksums).length, 5);
  return { dir, manifest: { content } };
}

test("fifth metadata pins the real asset and rejects gaps, wrong names, future files and checksum drift", async (t) => {
  const f = await fiveFileFixture(t);
  const actual = f.manifest.content;
  await metadata.verifyContentAssets(join(f.dir, "backend"), actual);
  const four = { ...actual.migrationChecksums };
  delete four["005_product_seo_en.sql"];
  assert.doesNotThrow(() =>
    metadata.validateContentMetadata({ ...actual, migrationChecksums: four }),
  );
  for (const migrationChecksums of [
    { ...four, "005_wrong.sql": "a".repeat(64) },
    { ...actual.migrationChecksums, "006_future.sql": "a".repeat(64) },
    Object.fromEntries(
      Object.entries(actual.migrationChecksums).filter(
        ([name]) => name !== "004_customers_inventory.sql",
      ),
    ),
    { ...actual.migrationChecksums, "005_product_seo_en.sql": "bad hash" },
  ])
    assert.throws(() => metadata.validateContentMetadata({ ...actual, migrationChecksums }));
  assert.throws(() =>
    metadata.validateContentMetadata({ ...actual, requiredMin: 9, compatibleMax: 9 }),
  );
  await assert.rejects(
    metadata.verifyContentAssets(join(f.dir, "backend"), { ...actual, migrationChecksums: four }),
  );
  assert.throws(() =>
    metadata.checkContentCompatibility(actual, {
      ...actual,
      version: 8,
      state: "complete",
      migrationChecksums: four,
    }),
  );
  await writeFile(join(f.dir, "backend/content-migrations/005_product_seo_en.sql"), "changed");
  await assert.rejects(
    metadata.verifyContentAssets(join(f.dir, "backend"), actual),
    /checksum mismatch/,
  );
});

test("sixth release still requires paired backup and verifies migration before seeding", async (t) => {
  const f = await sixFileFixture(t);
  const checksums = f.manifest.content.migrationChecksums;
  const oldChecksums = { ...checksums };
  delete oldChecksums["006_blog_en.sql"];
  const calls = [];
  let complete = false;
  let verified = false;
  const run = async (_config, dir, action) => {
    assert.equal(dir, f.dir);
    calls.push(action);
    if (action === "content-seed")
      return {
        ok: true,
        inserted: 0,
        english: Object.fromEntries(
          ["products", "posts", "categories"].map((key) => [
            key,
            {
              applied: 0,
              alreadyFilled: 0,
              skippedForDrift: 0,
              driftSlugs: [],
              notFound: 0,
              notFoundSlugs: [],
            },
          ]),
        ),
      };
    if (action === "content-migrate") complete = true;
    return {
      state: complete ? "complete" : "dirty",
      version: 8,
      migrationChecksums: complete && verified ? checksums : oldChecksums,
    };
  };
  await assert.rejects(
    lifecycle.prepareContent({}, null, f, { run }),
    /Verified paired backup required/,
  );
  assert.deepEqual(calls, []);
  await assert.rejects(
    lifecycle.prepareContent({}, null, f, { run, backupReceipt }),
    /Incompatible content schema\/checksum/,
  );
  assert.deepEqual(calls, ["content-status", "content-migrate", "content-status"]);
  complete = false;
  verified = true;
  calls.length = 0;
  await lifecycle.prepareContent({}, null, f, { run, backupReceipt });
  assert.deepEqual(calls, ["content-status", "content-migrate", "content-status", "content-seed"]);
});

async function sixFileFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "bibi-content-six-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp(resolve("backend/content-migrations"), join(dir, "backend/content-migrations"), {
    recursive: true,
    filter: (source) => !source.endsWith("009_erp_foundation.sql"),
  });
  await rm(join(dir, "backend/content-migrations/007_homepage_hero.sql"), { force: true });
  await rm(join(dir, "backend/content-migrations/008_hero_design.sql"), { force: true });
  const content = await metadata.createContentMetadata(join(dir, "backend"));
  assert.equal(Object.keys(content.migrationChecksums).length, 6);
  await writeFile(
    join(dir, "backend/content-translations.en.json"),
    JSON.stringify({ schema: 1, products: [], posts: [], categories: [] }),
  );
  return { dir, manifest: { content } };
}

test("006 requires a regular parseable English asset; old releases need none", async (t) => {
  const f = await sixFileFixture(t);
  const file = join(f.dir, "backend/content-translations.en.json");
  await rm(file);
  await assert.rejects(metadata.verifyContentAssets(join(f.dir, "backend"), f.manifest.content));
  await writeFile(file, "invalid JSON");
  await assert.rejects(metadata.verifyContentAssets(join(f.dir, "backend"), f.manifest.content));
  const old = await fiveFileFixture(t);
  await metadata.verifyContentAssets(join(old.dir, "backend"), old.manifest.content);
});

test("content preparation reports exact seed counts and aborts on a failed seed", async (t) => {
  const f = await sixFileFixture(t);
  await cp(
    resolve("backend/content-translations.en.json"),
    join(f.dir, "backend/content-translations.en.json"),
  );
  const count = (applied) => ({
    applied,
    alreadyFilled: 0,
    skippedForDrift: 0,
    driftSlugs: [],
    notFound: 0,
    notFoundSlugs: [],
  });
  const english = { products: count(74), posts: count(11), categories: count(3) };
  const logs = [];
  const run = async (_c, _dir, action) =>
    action === "content-seed"
      ? { ok: true, inserted: 88, english }
      : {
          state: "complete",
          version: 8,
          migrationChecksums: f.manifest.content.migrationChecksums,
        };
  await lifecycle.prepareContent({}, null, f, {
    backupReceipt,
    run,
    log: (value) => logs.push(value),
  });
  assert.deepEqual(logs, [{ event: "content-english-backfill", releaseId: undefined, english }]);
  const payload = JSON.parse(
    await readFile(join(f.dir, "backend/content-translations.en.json"), "utf8"),
  );
  const consumed = Object.fromEntries(
    Object.entries(payload)
      .filter(([key]) => key !== "schema")
      .map(([key, records]) => [
        key,
        {
          ...count(0),
          alreadyApplied: records.length,
          alreadyAppliedSlugs: records.map((record) => record.slug),
        },
      ]),
  );
  await lifecycle.prepareContent({}, null, f, {
    backupReceipt,
    run: async (...args) =>
      args[2] === "content-seed" ? { ok: true, inserted: 0, english: consumed } : run(...args),
    log: (value) => logs.push(value),
  });
  assert.deepEqual(logs.at(-1).english, consumed);
  for (const invalid of [
    {},
    { ...english, products: { ...count(73) } },
    { ...english, posts: undefined },
    { ...english, products: { ...count(0), applied: -1 } },
    { ...english, products: { ...count(0), applied: 0.5 } },
    { ...english, products: { ...count(0), alreadyFilled: "1" } },
    { ...english, products: { ...count(0), alreadyApplied: -1 } },
    { ...english, products: { ...count(0), alreadyApplied: 74, alreadyAppliedSlugs: [] } },
    {
      ...english,
      products: {
        ...count(0),
        alreadyApplied: 74,
        alreadyAppliedSlugs: Array(74).fill("duplicate"),
      },
    },
    { ...english, posts: { ...count(0), skippedForDrift: 1 } },
    { ...english, categories: { ...count(0), notFoundSlugs: null } },
  ]) {
    await assert.rejects(
      lifecycle.prepareContent({}, null, f, {
        backupReceipt,
        run: async (...args) =>
          args[2] === "content-seed" ? { ok: true, english: invalid } : run(...args),
        log() {
          throw Error("invalid report logged");
        },
      }),
      /English content seed report/,
    );
  }
  await assert.rejects(
    lifecycle.prepareContent({}, null, f, {
      backupReceipt,
      run: async (...args) => {
        if (args[2] === "content-seed") throw Error("invalid payload");
        return run(...args);
      },
    }),
    /invalid payload/,
  );
});

test("sixth metadata accepts old contiguous prefixes but rejects gaps, names and changed bytes", async (t) => {
  const f = await sixFileFixture(t);
  const actual = f.manifest.content;
  await metadata.verifyContentAssets(join(f.dir, "backend"), actual);
  const entries = Object.entries(actual.migrationChecksums);
  for (let n = 1; n <= 6; n++)
    assert.doesNotThrow(() =>
      metadata.validateContentMetadata({
        ...actual,
        migrationChecksums: Object.fromEntries(entries.slice(0, n)),
      }),
    );
  for (const migrationChecksums of [
    Object.fromEntries(entries.filter(([name]) => name !== "005_product_seo_en.sql")),
    { ...actual.migrationChecksums, "006_blog_en.sql": "invalid" },
    { ...actual.migrationChecksums, "007_future.sql": "a".repeat(64) },
    { ...Object.fromEntries(entries.slice(0, 5)), "006_wrong.sql": "a".repeat(64) },
  ])
    assert.throws(() => metadata.validateContentMetadata({ ...actual, migrationChecksums }));
  const old = { ...actual, migrationChecksums: Object.fromEntries(entries.slice(0, 5)) };
  assert.doesNotThrow(() =>
    metadata.checkContentCompatibility(old, {
      version: 8,
      state: "complete",
      migrationChecksums: old.migrationChecksums,
    }),
  );
  assert.throws(() =>
    metadata.checkContentCompatibility(actual, {
      version: 8,
      state: "complete",
      migrationChecksums: old.migrationChecksums,
    }),
  );
  await writeFile(join(f.dir, "backend/content-migrations/006_blog_en.sql"), "changed");
  await assert.rejects(
    metadata.verifyContentAssets(join(f.dir, "backend"), actual),
    /checksum mismatch/,
  );
});

test("content prepare requires backup, migrates, seeds and verifies before activation", async (t) => {
  const f = await fixture(t),
    calls = [];
  let complete = false;
  const run = async (_c, _d, action) => {
    calls.push(action);
    if (action === "content-migrate") complete = true;
    if (action === "content-seed") return { ok: true, inserted: 1 };
    return {
      version: complete ? 8 : 0,
      state: complete ? "complete" : "empty",
      migrationChecksums: complete ? f.manifest.content.migrationChecksums : {},
    };
  };
  await assert.rejects(lifecycle.prepareContent({}, null, f, { run }));
  assert.equal(calls.length, 0);
  await lifecycle.prepareContent({}, null, f, { run, backupReceipt });
  assert.deepEqual(calls, ["content-status", "content-migrate", "content-status", "content-seed"]);
});

test("schema8 permits retained six and seven file prefixes after R0 observation but rejects drift", async (t) => {
  const r0 = await nineFileFixture(t);
  const root = await mkdtemp(join(tmpdir(), "schema8-prefix-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  r0.manifest.releaseId = "f".repeat(40) + "-1";
  const floor = join(root, "releases", r0.manifest.releaseId);
  await cp(r0.dir, floor, { recursive: true });
  r0.dir = floor;
  await writeFile(join(floor, "manifest.json"), JSON.stringify(r0.manifest));
  const installedHashes = Object.fromEntries(
    Object.entries(r0.manifest.content.migrationChecksums).slice(0, 8),
  );
  for (const length of [6, 7]) {
    const target = await capabilityFixture(t);
    const backend = join(target.dir, "backend");
    for (const name of Object.keys(installedHashes).slice(length))
      await rm(join(backend, "content-migrations", name));
    target.manifest.content = await metadata.createContentMetadata(backend);
    await writeFile(
      join(backend, "content-translations.en.json"),
      JSON.stringify({ products: [], posts: [], categories: [] }),
    );
    const run = async (_config, _dir, action) =>
      action === "content-seed"
        ? {
            ok: true,
            english: Object.fromEntries(
              ["products", "posts", "categories"].map((key) => [
                key,
                {
                  applied: 0,
                  alreadyFilled: 0,
                  skippedForDrift: 0,
                  notFound: 0,
                  driftSlugs: [],
                  notFoundSlugs: [],
                },
              ]),
            ),
          }
        : {
            version: 8,
            installedVersion: 8,
            state: "complete",
            migrationChecksums: installedHashes,
          };
    await lifecycle.prepareContent({ root }, r0, target, { backupReceipt, run, log: () => {} });
    assert.equal(
      JSON.parse(await readFile(join(root, "erp-rollback-floor.json"), "utf8")).releaseId,
      r0.manifest.releaseId,
    );
    await writeFile(join(backend, "content-migrations/001_content.sql"), "SELECT 'drift';");
    target.manifest.content = await metadata.createContentMetadata(backend);
    await assert.rejects(
      lifecycle.prepareContent({ root }, r0, target, { backupReceipt, run }),
      /Incompatible/,
    );
  }
});

test("rollback verifies content with current tool without re-seeding", async (t) => {
  const f = await fixture(t),
    calls = [];
  await lifecycle.prepareContent(
    {},
    f,
    { manifest: {}, dir: "old" },
    {
      backupReceipt,
      run: async (_c, dir, action) => {
        assert.equal(dir, f.dir);
        calls.push(action);
        return {
          version: 8,
          state: "complete",
          migrationChecksums: f.manifest.content.migrationChecksums,
        };
      },
    },
  );
  assert.deepEqual(calls, ["content-status"]);
});
