import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, rm, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateBundle } from "./build.mjs";

test("nine-file R0 and ERP bundles require capability pinned009 and compiled backup adapter", async (t) => {
  const { writeContentProfile, validateContentBundleAssets } = await import("./build.mjs");
  const { default: metadata } = await import("../ops/content-metadata.cjs");
  const dir = await mkdtemp(join(tmpdir(), "r0-bundle-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp("backend/content-migrations", join(dir, "content-migrations"), { recursive: true });
  await cp("backend/content-translations.en.json", join(dir, "content-translations.en.json"));
  await mkdir(join(dir, "dist/content"), { recursive: true });
  await writeFile(join(dir, "dist/content/cli.js"), "// compiled CLI");
  await writeContentProfile(dir, "r0");
  const r0 = await metadata.createContentMetadata(dir);
  assert.equal(r0.requiredMin, 8);
  assert.equal(r0.compatibleMax, 9);
  await assert.rejects(validateContentBundleAssets(dir, r0));
  await writeFile(join(dir, "dist/content/backup-proof.js"), "// compiled adapter");
  await validateContentBundleAssets(dir, r0);
  await rm(join(dir, "content-capability.json"));
  await assert.rejects(validateContentBundleAssets(dir, r0));
  await writeContentProfile(dir, "erp9");
  await assert.rejects(validateContentBundleAssets(dir, r0));
  const erp = await metadata.createContentMetadata(dir);
  await validateContentBundleAssets(dir, erp);
  await writeFile(join(dir, "content-migrations/009_erp_foundation.sql"), "SELECT 9;");
  await assert.rejects(validateContentBundleAssets(dir, erp));
  await rm(join(dir, "content-migrations/009_erp_foundation.sql"));
  await assert.rejects(validateContentBundleAssets(dir, erp));
});
test("bundle validation rejects missing output, secrets and mismatched releases", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bibi-build-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await assert.rejects(validateBundle(dir), /missing/i);
  for (const name of ["frontend/assets", "backend/dist"])
    await mkdir(join(dir, name), { recursive: true });
  const m = {
    schemaVersion: 1,
    releaseId: "a".repeat(40) + "-1",
    sourceSha: "a".repeat(40),
    ciRunId: "1",
  };
  for (const name of ["manifest.json", "frontend/version.json"])
    await writeFile(join(dir, name), JSON.stringify(m));
  await writeFile(join(dir, "frontend/index.html"), "<html>test</html>");
  await writeFile(join(dir, "backend/dist/server.js"), "// compiled");
  for (const name of ["backend/package.json", "backend/package-lock.json"])
    await writeFile(join(dir, name), "{}");
  await validateBundle(dir);
  await writeFile(join(dir, "frontend/.env"), "secret");
  await assert.rejects(validateBundle(dir), /forbidden/i);
  await rm(join(dir, "frontend/.env"));
  await writeFile(join(dir, "frontend/version.json"), JSON.stringify({ ...m, releaseId: "other" }));
  await assert.rejects(validateBundle(dir), /mismatch/i);
});

test("English release asset validation rejects missing, malformed and unsafe payloads but retains five-file rollback", async (t) => {
  const { validateEnglishBundleAsset } = await import("./build.mjs");
  const { default: metadata } = await import("../ops/content-metadata.cjs");
  const dir = await mkdtemp(join(tmpdir(), "english-bundle-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp("backend/content-migrations", join(dir, "content-migrations"), {
    recursive: true,
    filter: (source) => !source.endsWith("009_erp_foundation.sql"),
  });
  const content = await metadata.createContentMetadata(dir);
  await assert.rejects(() => validateEnglishBundleAsset(dir, content));
  for (const value of [
    "bad JSON",
    JSON.stringify({
      schema: 1,
      products: [],
      posts: [
        {
          slug: "story",
          sourceSha256: "a".repeat(64),
          fields: {
            titleEn: "Story",
            excerptEn: "",
            contentEn: JSON.stringify({
              format: "html-v1",
              html: "<p>Story.</p><script>bad()</script>",
            }),
            seoTitleEn: "",
            seoDescriptionEn: "",
          },
        },
      ],
      categories: [],
    }),
  ]) {
    await writeFile(join(dir, "content-translations.en.json"), value);
    await assert.rejects(() => validateEnglishBundleAsset(dir, content));
  }
  await cp("backend/content-translations.en.json", join(dir, "content-translations.en.json"));
  await validateEnglishBundleAsset(dir, content);
  assert.equal(Object.keys(content.migrationChecksums).length, 8);
  assert.equal(content.requiredMin, 8);
  assert.equal(content.compatibleMax, 8);
  await rm(join(dir, "content-migrations/008_hero_design.sql"));
  await rm(join(dir, "content-migrations/007_homepage_hero.sql"));
  await rm(join(dir, "content-migrations/006_blog_en.sql"));
  await rm(join(dir, "content-translations.en.json"));
  const rollback = await metadata.createContentMetadata(dir);
  assert.equal(Object.keys(rollback.migrationChecksums).length, 5);
  await validateEnglishBundleAsset(dir, rollback);
});
