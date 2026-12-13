"use strict";
const { join } = require("node:path");
const { readFile } = require("node:fs/promises");
const {
  verifyContentAssets,
  checkContentCompatibility,
  readCapability,
} = require("./content-metadata.cjs");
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
  const capable = [candidate, current].find((r) => r?.manifest?.content);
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
    [candidate, current].find((release) => release?.manifest?.content?.compatibleMax === 9) ??
    capable;
  if (observer !== capable)
    await verifyContentAssets(join(observer.dir, "backend"), observer.manifest.content);
  let status = await execute(config, observer.dir, "content-status", observer.manifest);
  if (!["empty", "dirty", "complete"].includes(status?.state))
    throw new Error("Unknown content schema");
  const capability = await readCapability(join(capable.dir, "backend"));
  const installed = status.installedVersion ?? status.version;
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
    if (status.state !== "complete" || upgrade) {
      const migrated = await execute(config, capable.dir, "content-migrate", capable.manifest);
      if (
        upgrade &&
        (migrated?.contentBackup?.verified !== true ||
          migrated.contentBackup.profiles !== true ||
          migrated.contentBackup.schemaVersion !== installed ||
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
module.exports = { prepareContent };
