"use strict";
const { join, resolve } = require("node:path");
const { readFile, writeFile, lstat, realpath, open } = require("node:fs/promises");
const {
  verifyContentAssets,
  checkContentCompatibility,
  readCapability,
} = require("./content-metadata.cjs");
async function readRollbackFloor(config) {
  if (!config.root) return null;
  const file = join(config.root, "erp-rollback-floor.json");
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("Invalid R0 rollback floor");
    const floor = JSON.parse(await readFile(file, "utf8"));
    if (floor.version !== 1 || !/^[a-f0-9]{40}-[1-9][0-9]*$/.test(floor.releaseId))
      throw new Error("Invalid R0 rollback floor");
    return floor;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}
async function floorRelease(config) {
  const floor = await readRollbackFloor(config);
  if (!floor) return null;
  const dir = resolve(config.root, "releases", floor.releaseId);
  if ((await realpath(dir)) !== dir) throw new Error("Linked R0 rollback floor");
  const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
  if (
    manifest.releaseId !== floor.releaseId ||
    manifest.content?.requiredMin !== 8 ||
    manifest.content.compatibleMax !== 9 ||
    (await readCapability(join(dir, "backend")))?.erpWrites !== false
  )
    throw new Error("Invalid R0 rollback floor artifact");
  await verifyContentAssets(join(dir, "backend"), manifest.content);
  return { dir, manifest };
}
async function pinRollbackFloor(config, release) {
  if (
    !config.root ||
    !/^[a-f0-9]{40}-[1-9][0-9]*$/.test(release.manifest.releaseId) ||
    release.dir !== resolve(config.root, "releases", release.manifest.releaseId ?? "")
  )
    throw new Error("Verified R0 rollback floor location required");
  if (await readRollbackFloor(config)) return floorRelease(config);
  await writeFile(
    join(config.root, "erp-rollback-floor.json"),
    JSON.stringify({ version: 1, releaseId: release.manifest.releaseId }),
    { flag: "wx", mode: 0o600, flush: true },
  );
  if (process.platform !== "win32") {
    const directory = await open(config.root, "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  }
  return floorRelease(config);
}
function validEnglishReport(report, payload) {
  return (
    report &&
    typeof report === "object" &&
    !Array.isArray(report) &&
    ["products", "posts", "categories"].every((key) => {
      const value = report[key];
      if (!value || typeof value !== "object" || Array.isArray(value)) return false;
      const group = {
        ...value,
        alreadyApplied: Object.hasOwn(value, "alreadyApplied") ? value.alreadyApplied : 0,
        alreadyAppliedSlugs: Object.hasOwn(value, "alreadyAppliedSlugs")
          ? value.alreadyAppliedSlugs
          : [],
      };
      return (
        group &&
        typeof group === "object" &&
        !Array.isArray(group) &&
        ["applied", "alreadyFilled", "alreadyApplied", "skippedForDrift", "notFound"].every(
          (key) => Number.isSafeInteger(group[key]) && group[key] >= 0,
        ) &&
        ["applied", "alreadyFilled", "alreadyApplied", "skippedForDrift", "notFound"].reduce(
          (total, name) => total + group[name],
          0,
        ) === payload[key]?.length &&
        [
          ["alreadyAppliedSlugs", "alreadyApplied"],
          ["driftSlugs", "skippedForDrift"],
          ["notFoundSlugs", "notFound"],
        ].every(
          ([slugs, count]) =>
            Array.isArray(group[slugs]) &&
            group[slugs].length === group[count] &&
            group[slugs].every((slug) => typeof slug === "string" && slug.length > 0) &&
            new Set(group[slugs]).size === group[slugs].length,
        )
      );
    })
  );
}
async function prepareContent(
  config,
  current,
  candidate,
  { backupReceipt, run, log = (value) => console.log(JSON.stringify(value)) } = {},
) {
  const floor = await floorRelease(config);
  const capable = [candidate, current, floor].find((r) => r?.manifest?.content);
  if (!capable) return;
  if (
    backupReceipt?.verified !== true ||
    backupReceipt.profiles !== true ||
    !/^[a-f0-9]{64}$/.test(backupReceipt.sha256 ?? "") ||
    !Number.isSafeInteger(backupReceipt.bytes) ||
    backupReceipt.bytes < 1
  )
    throw new Error("Verified paired backup required before content migration");
  await verifyContentAssets(join(capable.dir, "backend"), capable.manifest.content);
  const execute = run ?? require("./database-lifecycle.cjs").runDatabaseTool;
  const observer =
    floor ??
    [candidate, current].find((release) => release?.manifest?.content?.compatibleMax === 9) ??
    capable;
  if (observer !== capable)
    await verifyContentAssets(join(observer.dir, "backend"), observer.manifest.content);
  let status = await execute(config, observer.dir, "content-status", observer.manifest);
  if (!["empty", "dirty", "complete"].includes(status?.state))
    throw new Error("Unknown content schema");
  const capability = await readCapability(join(capable.dir, "backend"));
  const installed = status.installedVersion ?? status.version;
  if (installed === 9 && candidate?.manifest?.content?.compatibleMax !== 9)
    throw new Error("Incompatible target below R0 rollback floor on schema9");
  if (
    current?.manifest?.content?.requiredMin === 8 &&
    current.manifest.content.compatibleMax === 9
  ) {
    await verifyContentAssets(join(current.dir, "backend"), current.manifest.content);
    checkContentCompatibility(current.manifest.content, status);
    await pinRollbackFloor(config, current);
  }
  const upgrade =
    candidate && capability?.erpWrites === true && installed < capability.migrateTarget;
  if (upgrade) {
    if (
      current?.manifest?.content?.requiredMin !== 8 ||
      current.manifest.content.compatibleMax !== 9 ||
      (await readCapability(join(current.dir, "backend")))?.erpWrites !== false
    )
      throw new Error("Install and verify the R0 rollback floor before ERP migration");
    await verifyContentAssets(join(current.dir, "backend"), current.manifest.content);
    checkContentCompatibility(current.manifest.content, status);
    checkContentCompatibility({ ...capable.manifest.content, requiredMin: 8 }, status);
  } else if (status.state === "complete")
    checkContentCompatibility(capable.manifest.content, status);
  if (candidate?.manifest?.content) {
    if (status.state !== "complete" || upgrade || capability?.erpWrites === true) {
      const migrated = await execute(config, capable.dir, "content-migrate", capable.manifest);
      if (
        capability?.erpWrites === true &&
        (migrated?.contentBackup?.verified !== true ||
          migrated.contentBackup.profiles !== true ||
          migrated.contentBackup.schemaVersion !== 8 ||
          !/^[a-f0-9]{64}$/.test(migrated.contentBackup.receiptHash ?? ""))
      )
        throw new Error("Persisted restore-verified ERP backup proof required");
    }
    status = await execute(config, capable.dir, "content-status", capable.manifest);
    checkContentCompatibility(capable.manifest.content, status);
    const seeded = await execute(config, capable.dir, "content-seed", capable.manifest);
    if (capable.manifest.content.migrationChecksums["006_blog_en.sql"]) {
      const payload = JSON.parse(
        await readFile(join(capable.dir, "backend/content-translations.en.json"), "utf8"),
      );
      if (seeded?.ok !== true || !validEnglishReport(seeded.english, payload))
        throw new Error("Invalid English content seed report");
      log({
        event: "content-english-backfill",
        releaseId: capable.manifest.releaseId,
        english: seeded.english,
      });
    }
  } else if (status.state !== "complete")
    throw new Error("Content rollback requires complete schema");
  return status;
}
module.exports = { prepareContent, readRollbackFloor };
