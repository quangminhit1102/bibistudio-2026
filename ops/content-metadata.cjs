"use strict";
const { createHash } = require("node:crypto");
const { lstat, readFile, readdir } = require("node:fs/promises");
const { join } = require("node:path");
const ERP_009_SHA256 = "2803eb9d00557ed1d6900c0f8c0128968c83661d76f0567ee38ef8d2f1d56061";
const MIGRATION_FILES = [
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
function contentCapability(profile) {
  if (profile !== "r0" && profile !== "erp9") throw new Error("Invalid content profile");
  return {
    requiredMin: profile === "r0" ? 8 : 9,
    compatibleMax: 9,
    migrateTarget: profile === "r0" ? 8 : 9,
    erpWrites: profile === "erp9",
  };
}
function validateCapability(data) {
  const expected = contentCapability(data?.erpWrites === true ? "erp9" : "r0");
  if (
    !data ||
    Object.keys(data).sort().join() !== Object.keys(expected).sort().join() ||
    Object.entries(expected).some(([key, value]) => data[key] !== value)
  )
    throw new Error("Invalid content capability");
  return expected;
}
async function readCapability(backend) {
  const file = join(backend, "content-capability.json");
  let info;
  try {
    info = await lstat(file);
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
  if (!info.isFile() || info.isSymbolicLink()) throw new Error("Invalid content capability file");
  return validateCapability(JSON.parse(await readFile(file, "utf8")));
}
/** A release carries an ordered migration prefix, never a gap or another name. */
const knownFiles = (names) =>
  names.length > 0 && names.join(",") === MIGRATION_FILES.slice(0, names.length).join(",");
function validateContentMetadata(data) {
  if (
    !data ||
    !(
      (data.requiredMin === 8 &&
        data.compatibleMax === 8 &&
        Object.keys(data.migrationChecksums ?? {}).length <= 8) ||
      ([8, 9].includes(data.requiredMin) &&
        data.compatibleMax === 9 &&
        Object.keys(data.migrationChecksums ?? {}).length === 9)
    ) ||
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
  if (
    Object.keys(data.migrationChecksums).length === 9 &&
    data.migrationChecksums[MIGRATION_FILES[8]] !== ERP_009_SHA256
  )
    throw new Error("Frozen schema009 checksum mismatch");
  return {
    requiredMin: data.requiredMin,
    compatibleMax: data.compatibleMax,
    migrationChecksums: Object.fromEntries(
      Object.keys(data.migrationChecksums)
        .sort()
        .map((name) => [name, data.migrationChecksums[name]]),
    ),
  };
}
async function createContentMetadata(backend, capability) {
  capability =
    capability === undefined ? await readCapability(backend) : validateCapability(capability);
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
  if ((capability && names.length !== 9) || (names.length === 9 && !capability))
    throw new Error("Frozen schema009 and content capability required");
  return validateContentMetadata({
    requiredMin: names.length === 9 ? capability.requiredMin : 8,
    compatibleMax: names.length === 9 ? 9 : 8,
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
  const installed = status?.installedVersion ?? status?.version;
  const checksums = Object.fromEntries(
    Object.entries(expected.migrationChecksums).filter(
      ([name]) => Number(name.slice(0, 3)) <= installed,
    ),
  );
  if (
    status?.state !== "complete" ||
    !Number.isInteger(installed) ||
    installed < expected.requiredMin ||
    installed > expected.compatibleMax ||
    Object.entries(checksums).some(([name, hash]) => status.migrationChecksums?.[name] !== hash)
  )
    throw new Error("Incompatible content schema/checksum");
}
module.exports = {
  contentCapability,
  readCapability,
  ERP_009_SHA256,
  readEnglishAsset,
  validateContentMetadata,
  createContentMetadata,
  verifyContentAssets,
  checkContentCompatibility,
};
