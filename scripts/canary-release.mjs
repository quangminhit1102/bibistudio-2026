import assert from "node:assert/strict";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import ts from "typescript";
import { validateBundle } from "./build.mjs";
import { makeManifest } from "./release-manifest.mjs";
import seoRouting from "../ops/seo-routing.cjs";
import { root, isMain } from "./runtime.mjs";

export function canaryOrigin(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && url.origin === value) return value;
  } catch {
    // Report the same contract for malformed URLs and non-origin URLs.
  }
  throw new Error("Canary origin must be exact HTTPS, without credentials, path or trailing slash");
}

export async function generateCanarySite({
  origin,
  source = join(root, "site"),
  target = join(root, ".site-canary.local"),
}) {
  canaryOrigin(origin);
  source = resolve(source);
  target = resolve(target);
  if (target === source || dirname(target) !== dirname(source))
    throw new Error("Canary site must be a new sibling of the original site");
  const config = await readFile(join(source, "site.config.ts"), "utf8");
  const ast = ts.createSourceFile("site.config.ts", config, ts.ScriptTarget.Latest, true);
  const declaration = ast.statements.find(ts.isExportAssignment)?.expression;
  const object = declaration && ts.isCallExpression(declaration) && declaration.arguments[0];
  const urls =
    object && ts.isObjectLiteralExpression(object)
      ? object.properties.filter(
          (node) => ts.isPropertyAssignment(node) && node.name.text === "url",
        )
      : [];
  if (ast.parseDiagnostics.length || urls.length !== 1 || !ts.isStringLiteral(urls[0].initializer))
    throw new Error("Site URL must be exactly one top-level string literal");
  const url = urls[0].initializer;
  const generated =
    config.slice(0, url.getStart(ast)) + JSON.stringify(origin) + config.slice(url.end);
  await mkdir(target);
  await cp(source, target, { recursive: true });
  await writeFile(join(target, "site.config.ts"), generated);
  return target;
}

export async function assertCanaryRelease({ bundleDir, origin, sourceSha, ciRunId }) {
  canaryOrigin(origin);
  if (!/^[1-9][0-9]*$/.test(ciRunId ?? "")) throw new Error("A real CI run ID is required");
  const expected = makeManifest(sourceSha, ciRunId);
  const manifest = await validateBundle(bundleDir);
  const version = JSON.parse(await readFile(join(bundleDir, "frontend/version.json"), "utf8"));
  for (const key of ["releaseId", "sourceSha", "ciRunId"]) {
    assert.equal(manifest[key], expected[key], `Canary manifest ${key}`);
    assert.equal(version[key], expected[key], `Canary frontend ${key}`);
  }
  const loaded = seoRouting.readSeoRelease(bundleDir, manifest);
  assert.ok(loaded, "Canary SEO capability is required");
  assert.equal(loaded.site.origin, origin, "Canary snapshot origin");
  const robots = await readFile(join(bundleDir, "frontend/robots.txt"), "utf8");
  assert.deepEqual(
    robots.split(/\r?\n/).filter((line) => /^\s*sitemap\s*:/i.test(line)),
    [`Sitemap: ${origin}/sitemap.xml`],
    "Canary robots Sitemap",
  );
  return manifest;
}

if (isMain(import.meta.url)) {
  try {
    const origin = process.env.CANARY_ORIGIN;
    const [command, ...extra] = process.argv.slice(2);
    if (extra.length || !["profile", "assert"].includes(command))
      throw new Error("Usage: canary-release.mjs profile|assert");
    if (command === "profile") {
      const siteDir = await generateCanarySite({ origin, target: process.env.SITE_DIR });
      console.log(`CANARY_PROFILE ${siteDir} ${origin}`);
    } else {
      const manifest = await assertCanaryRelease({
        bundleDir: join(
          root,
          ".releases",
          `${process.env.CANARY_SOURCE_SHA}-${process.env.GITHUB_RUN_ID}`,
        ),
        origin,
        sourceSha: process.env.CANARY_SOURCE_SHA,
        ciRunId: process.env.GITHUB_RUN_ID,
      });
      console.log(`CANARY_RELEASE_ASSERTIONS_PASS ${manifest.releaseId} ${origin}`);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
