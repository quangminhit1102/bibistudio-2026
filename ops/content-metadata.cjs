"use strict";
const { createHash } = require("node:crypto");
const { lstat, readFile, readdir } = require("node:fs/promises");
const { join } = require("node:path");
const MIGRATION_FILES = [
  "001_content.sql",
  "002_content_v9.sql",
  "003_content_catalogue.sql",
  "004_customers_inventory.sql",
  "005_product_seo_en.sql",
  "006_blog_en.sql",
  "007_homepage_hero.sql",
  "008_hero_design.sql",
];
/** A release carries an ordered migration prefix, never a gap or another name. */
const knownFiles = (names) =>
  names.length > 0 && names.join(",") === MIGRATION_FILES.slice(0, names.length).join(",");
function validateContentMetadata(data) {
  if (
    !data ||
    data.requiredMin !== 8 ||
    data.compatibleMax !== 8 ||
    Object.keys(data).sort().join(",") !== "compatibleMax,migrationChecksums,requiredMin" ||
    !data.migrationChecksums ||
    !knownFiles(Object.keys(data.migrationChecksums).sort()) ||
    !Object.values(data.migrationChecksums).every((hash) => /^[a-f0-9]{64}$/.test(hash))
  )
    throw new Error(
      "Invalid content metadata: keys=" +
        JSON.stringify(Object.keys(data ?? {})) +
        " checksumKeys=" +
        JSON.stringify(Object.keys(data?.migrationChecksums ?? {})),
    );
  return {
    requiredMin: 8,
    compatibleMax: 8,
    migrationChecksums: Object.fromEntries(
      Object.keys(data.migrationChecksums)
        .sort()
        .map((name) => [name, data.migrationChecksums[name]]),
    ),
  };
}
async function createContentMetadata(backend) {
  const dir = join(backend, "content-migrations"),
    info = await lstat(dir);
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new Error("Invalid content migration directory");
  const names = (await readdir(dir)).sort();
  if (
    !knownFiles(names) ||
    !(
      await Promise.all(
        names.map(async (name) => {
          const entry = await lstat(join(dir, name));
          return entry.isFile() && !entry.isSymbolicLink();
        }),
      )
    ).every(Boolean)
  )
    throw new Error("Invalid content migration assets");
  return validateContentMetadata({
    requiredMin: 8,
    compatibleMax: 8,
    migrationChecksums: Object.fromEntries(
      await Promise.all(
        names.map(async (name) => [
          name,
          createHash("sha256")
            .update(await readFile(join(dir, name)))
            .digest("hex"),
        ]),
      ),
    ),
  });
}
async function verifyContentAssets(backend, metadata) {
  if (
    JSON.stringify(await createContentMetadata(backend)) !==
    JSON.stringify(validateContentMetadata(metadata))
  )
    throw new Error("Content asset checksum mismatch");
  await readEnglishAsset(backend, metadata);
}
async function readEnglishAsset(backend, metadata) {
  if (!validateContentMetadata(metadata).migrationChecksums["006_blog_en.sql"]) return undefined;
  const file = join(backend, "content-translations.en.json");
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error("Invalid English content asset");
  return JSON.parse(await readFile(file, "utf8"));
}
function checkContentCompatibility(metadata, status) {
  const expected = validateContentMetadata(metadata);
  if (
    status?.state !== "complete" ||
    status.version !== 8 ||
    JSON.stringify(status.migrationChecksums) !== JSON.stringify(expected.migrationChecksums)
  )
    throw new Error("Incompatible content schema/checksum");
}
module.exports = {
  readEnglishAsset,
  validateContentMetadata,
  createContentMetadata,
  verifyContentAssets,
  checkContentCompatibility,
};
