import { cp, mkdir, readFile, readdir, writeFile, rm, stat } from "node:fs/promises";
import { join, resolve, relative } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as tar from "tar";
import { root, run, isMain } from "./runtime.mjs";
import { validateCatalogue } from "./catalogue-images.mjs";
import { makeManifest, validateManifest } from "./release-manifest.mjs";
import databaseMetadata from "../ops/database-metadata.cjs";
import profileMetadata from "../ops/profile-metadata.cjs";
import accessLogMetadata from "../ops/access-log-metadata.cjs";
import visitorMetadata from "../ops/visitor-metadata.cjs";
import contextMetadata from "../ops/visitor-context-metadata.cjs";
import controlsMetadata from "../ops/visitor-controls-metadata.cjs";
import contentMetadata from "../ops/content-metadata.cjs";
import { writeAnalyticsCatalogue } from "./analytics-catalogue.mjs";
import { writeContentSeed } from "./generate-content-seed.mjs";
import {
  writeEnglishContent,
  validateEnglishContentAsset,
} from "./generate-content-translations.mjs";
import { prepareCountryDataset } from "./prepare-geoip.mjs";
import { loadSiteConfig } from "./site-html.mjs";
import { writeSeoSite } from "./seo-site.mjs";
import seoRouting from "../ops/seo-routing.cjs";
import { validateResponsiveAssets } from "./responsive-images.mjs";

export async function validateEnglishBundleAsset(backend, content) {
  const data = await contentMetadata.readEnglishAsset(backend, content);
  if (data !== undefined) return validateEnglishContentAsset(data);
}

export async function validateContentBundleAssets(backend, content) {
  await contentMetadata.verifyContentAssets(backend, content);
  await validateEnglishBundleAsset(backend, content);
  await stat(join(backend, "dist/content/cli.js"));
  if (content.compatibleMax === 9) await stat(join(backend, "dist/content/backup-proof.js"));
}

export async function validateBundle(dir) {
  for (const name of [
    "manifest.json",
    "frontend/index.html",
    "frontend/version.json",
    "frontend/assets",
    "backend/dist/server.js",
    "backend/package.json",
    "backend/package-lock.json",
  ]) {
    try {
      await stat(join(dir, name));
    } catch {
      throw new Error(`Missing bundle output: ${name}`);
    }
  }
  const manifest = validateManifest(JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")));
  const fe = JSON.parse(await readFile(join(dir, "frontend/version.json"), "utf8"));
  seoRouting.readSeoRelease(dir, manifest);
  if (manifest.database) {
    await stat(join(dir, "backend/dist/runtime.js"));
    await databaseMetadata.verifyDatabaseAssets(join(dir, "backend"), manifest.database);
  }
  if (manifest.accessLogs) {
    await accessLogMetadata.verifyAccessLogAssets(join(dir, "backend"), manifest.accessLogs);
    for (const file of ["cli.js", "probe-cli.js"])
      await stat(join(dir, "backend/dist/access-logs", file));
  }
  if (manifest.profiles)
    await profileMetadata.verifyProfileAssets(join(dir, "backend"), manifest.profiles);
  if (manifest.visitorAnalytics) {
    await visitorMetadata.verifyVisitorAssets(join(dir, "backend"), manifest.visitorAnalytics);
    await stat(join(dir, "backend/dist/visitors/cli.js"));
  }
  if (manifest.visitorContext) {
    await contextMetadata.verifyVisitorContextAssets(join(dir, "backend"), manifest.visitorContext);
    await stat(join(dir, "backend/dist/visitors/context-cli.js"));
  }
  if (fe.releaseId !== manifest.releaseId || fe.sourceSha !== manifest.sourceSha)
    throw new Error("FE/BE release mismatch");
  if (manifest.visitorControls) {
    await controlsMetadata.verifyVisitorControlsAssets(
      join(dir, "backend"),
      manifest.visitorControls,
    );
    await stat(join(dir, "backend/dist/visitors/controls-cli.js"));
  }
  if (manifest.content) {
    await validateContentBundleAssets(join(dir, "backend"), manifest.content);
  }
  async function scan(path) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (
        entry.isSymbolicLink() ||
        ["node_modules", ".git", "private", ".ssh", "uploads", "profile-assets"].includes(
          entry.name,
        ) ||
        /^\.env(?:\.|$)|\.(?:env|pem|key)$/.test(entry.name)
      )
        throw new Error(`Forbidden bundle entry: ${entry.name}`);
      if (entry.isDirectory()) await scan(join(path, entry.name));
    }
  }
  await scan(dir);
  return manifest;
}
export async function buildRelease({
  sourceSha,
  ciRunId = null,
  outputDir = join(root, ".releases"),
  contentProfile = "r0",
} = {}) {
  const capability = contentMetadata.contentCapability(contentProfile);
  sourceSha ??= execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  await writeAnalyticsCatalogue(root);
  await writeContentSeed(root);
  await writeEnglishContent(root);
  await prepareCountryDataset();
  const database = await databaseMetadata.createDatabaseMetadata(join(root, "backend"));
  // Phase one only. The following release ships 006 as an active migration.
  const bridge = contentProfile === "erp9";
  const manifest = makeManifest(
    sourceSha,
    ciRunId,
    bridge ? databaseMetadata.bridgeMetadata(database) : database,
    await accessLogMetadata.createAccessLogMetadata(join(root, "backend")),
    await profileMetadata.createProfileMetadata(join(root, "backend")),
    await visitorMetadata.createVisitorMetadata(join(root, "backend")),
    await contextMetadata.createVisitorContextMetadata(join(root, "backend")),
    await controlsMetadata.createVisitorControlsMetadata(join(root, "backend")),
    await contentMetadata.createContentMetadata(join(root, "backend"), capability),
  );
  const base = resolve(outputDir);
  const bundleDir = join(base, manifest.releaseId);
  if (relative(base, bundleDir).startsWith("..") || bundleDir === base)
    throw new Error("Invalid build target");
  await validateCatalogue(root);
  await mkdir(base, { recursive: true });
  if (ciRunId) {
    try {
      await stat(bundleDir);
      throw new Error("CI bundle already exists");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  } else await rm(bundleDir, { recursive: true, force: true });
  const env = {
    ...process.env,
    BIBI_RELEASE_BUILD: "1",
    VITE_BIBI_RELEASE_ID: manifest.releaseId,
    VITE_BIBI_SOURCE_SHA: manifest.sourceSha,
  };
  await run(
    process.execPath,
    ["node_modules/vite/bin/vite.js", "build", "--config", "vite.config.ts"],
    { env },
  );
  await run(
    process.execPath,
    ["node_modules/vite/bin/vite.js", "build", "--config", "vite.cpanel.config.ts"],
    { env },
  );
  await run(process.execPath, [
    "backend/node_modules/typescript/bin/tsc",
    "-p",
    "backend/tsconfig.build.json",
  ]);
  await mkdir(join(bundleDir, "backend"), { recursive: true });
  await writeContentProfile(join(bundleDir, "backend"), contentProfile);
  await writeSeoSite({ outputFile: join(bundleDir, "backend/seo-site.json") });
  await cp(join(root, "dist-cpanel"), join(bundleDir, "frontend"), { recursive: true });
  await validateResponsiveAssets(join(bundleDir, "frontend"));
  await cp(join(root, "backend/dist"), join(bundleDir, "backend/dist"), { recursive: true });
  for (const file of ["package.json", "package-lock.json"])
    await cp(join(root, "backend", file), join(bundleDir, "backend", file));
  await cp(join(root, "backend/migrations"), join(bundleDir, "backend/migrations"), {
    recursive: true,
    filter: (path) => !bridge || path !== join(root, "backend/migrations/006_authenticator.sql"),
  });
  if (bridge)
    await cp(
      join(root, "backend/migrations/006_authenticator.sql"),
      join(bundleDir, "backend/identity-bridge.sql"),
    );
  await cp(
    join(root, "backend/access-log-migrations"),
    join(bundleDir, "backend/access-log-migrations"),
    { recursive: true },
  );
  await cp(
    join(root, "backend/profile-migrations"),
    join(bundleDir, "backend/profile-migrations"),
    { recursive: true },
  );
  await cp(
    join(root, "backend/visitor-migrations"),
    join(bundleDir, "backend/visitor-migrations"),
    { recursive: true },
  );
  await cp(
    join(root, "backend/analytics-catalogue.json"),
    join(bundleDir, "backend/analytics-catalogue.json"),
  );
  await cp(join(root, "backend/content-seed.json"), join(bundleDir, "backend/content-seed.json"));
  await cp(
    join(root, "backend/content-translations.en.json"),
    join(bundleDir, "backend/content-translations.en.json"),
  );
  for (const name of [
    "relay",
    "geoip",
    "visitor-context-migrations",
    "visitor-controls-migrations",
    "content-migrations",
  ])
    await cp(join(root, "backend", name), join(bundleDir, "backend", name), { recursive: true });
  for (const file of ["manifest.json", "frontend/version.json"])
    await writeFile(
      join(bundleDir, file),
      JSON.stringify(
        file === "manifest.json" ? manifest : makeManifest(sourceSha, ciRunId),
        null,
        2,
      ) + "\n",
    );
  await writeFile(
    join(bundleDir, "backend/profile-runtime.json"),
    JSON.stringify(await profileMetadata.createProfileRuntimeMetadata(join(bundleDir, "backend"))) +
      "\n",
  );
  await writeFile(
    join(bundleDir, "frontend/seo-capabilities.json"),
    JSON.stringify(seoRouting.makeSeoCapabilities(manifest)) + "\n",
  );
  await validateBundle(bundleDir);
  const archive = join(base, `${manifest.releaseId}.tgz`);
  await tar.c({ cwd: bundleDir, file: archive, gzip: true, portable: true, mtime: new Date(0) }, [
    "manifest.json",
    "frontend",
    "backend",
  ]);
  if ((await stat(archive)).size > 256 * 1024 ** 2)
    throw new Error("Release archive exceeds 256MiB budget");
  const checksumFile = archive + ".sha256";
  await writeFile(
    checksumFile,
    createHash("sha256")
      .update(await readFile(archive))
      .digest("hex") + "\n",
  );
  const english = await validateEnglishBundleAsset(join(bundleDir, "backend"), manifest.content);
  const englishContentRecords =
    english &&
    Object.fromEntries(
      ["products", "posts", "categories"].map((key) => [key, english[key].length]),
    );
  console.log(
    `BIBI_RELEASE ${JSON.stringify({ archive, checksumFile, manifest, englishContentRecords })}`,
  );
  return { archive, checksumFile, manifest, bundleDir };
}
export async function writeContentProfile(backend, profile, siteDir) {
  const { admin } = await loadSiteConfig(siteDir);
  const enabled = Array.isArray(admin?.modules) && admin.modules.includes("erp");
  await writeFile(join(backend, "erp-module.json"), JSON.stringify(enabled) + "\n");
  await writeFile(
    join(backend, "content-capability.json"),
    JSON.stringify(contentMetadata.contentCapability(profile), null, 2) + "\n",
  );
}

export function contentProfileFromArgs(args) {
  let profile = "r0";
  let selected = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--preview") continue;
    if (args[i] !== "--content-profile" || selected) throw new Error("Invalid build arguments");
    profile = args[++i];
    contentMetadata.contentCapability(profile);
    selected = true;
  }
  return profile;
}

if (isMain(import.meta.url)) {
  try {
    const bundle = await buildRelease({
      sourceSha: process.env.GITHUB_SHA,
      ciRunId: process.env.GITHUB_RUN_ID ?? null,
      contentProfile: contentProfileFromArgs(process.argv.slice(2)),
    });
    if (process.argv.includes("--preview")) {
      const { previewRelease } = await import("./preview.mjs");
      const app = await previewRelease(bundle.bundleDir);
      for (const signal of ["SIGINT", "SIGTERM"])
        process.once(signal, async () => {
          await app.close();
          process.exit(0);
        });
    }
  } catch (error) {
    console.error(error.stack);
    process.exitCode = 1;
  }
}
