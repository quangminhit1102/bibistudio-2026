import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { existsSync } from "node:fs";
import express from "../../../backend/node_modules/express/index.js";
import { createAuthFixture } from "../../../backend/test/helpers/auth.mjs";
import { serve } from "../../../backend/test/helpers/http.mjs";
import { capture, compareCaptures, createFixtureManifest } from "../../../scripts/i18n-visual.mjs";
import { baselineSha, digest } from "./delta.mjs";
import { eligiblePaths } from "./publication.mjs";

const source = resolve(process.env.PR3_MAIN_SOURCE);
assert(
  !existsSync(new URL("./vi-baseline.json", import.meta.url)),
  "Frozen PR3 fixture already exists",
);
const artifact = resolve(process.env.PR3_MAIN_ARTIFACT);
const out = resolve(process.env.PR3_EVIDENCE);
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const save = (path, value) =>
  writeFile(path, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
assert.equal(
  execFileSync("git", ["rev-parse", "HEAD"], { cwd: source, encoding: "utf8" }).trim(),
  baselineSha,
);
assert.equal(
  execFileSync("git", ["status", "--porcelain"], { cwd: source, encoding: "utf8" }).trim(),
  "",
);
execFileSync(
  process.execPath,
  ["backend/node_modules/typescript/bin/tsc", "-p", "backend/tsconfig.build.json"],
  { cwd: source, stdio: "inherit" },
);
const cleanup = [];
try {
  await mkdir(out, { recursive: true });
  const f = await createAuthFixture({ after: (fn) => cleanup.push(fn) }, { visitorHistory: false });
  const { migrateContent } = await import(join(source, "backend/dist/content/schema.js"));
  const { seedContent } = await import(join(source, "backend/dist/content/seed.js"));
  const { createApp } = await import(join(source, "backend/dist/app.js"));
  const release = await json(join(artifact, "manifest.json"));
  assert.equal(release.sourceSha, baselineSha);
  const seed = await json(join(artifact, "backend/content-seed.json"));
  await migrateContent(f.pool, join(source, "backend/content-migrations"));
  await seedContent(f.pool, seed);
  f.clock.set(new Date("2026-11-29T12:00:00Z"));
  for (const table of ["products", "posts"])
    await f.pool.query(`UPDATE ${table} SET created_at=?,updated_at=?`, [
      "2026-11-29 12:00:00.000",
      "2026-11-29 12:00:00.000",
    ]);
  const site = await json(join(artifact, "backend/seo-site.json"));
  const shell = await readFile(join(artifact, "frontend/index.html"), "utf8");
  const api = createApp(release, { db: f.pool, clock: f.clock, seo: { shell, site } });
  const app = express();
  app.use(express.static(join(artifact, "frontend"), { index: false }));
  app.use((req, res, next) => {
    if (!req.path.startsWith("/api/") && !/^\/sitemap/.test(req.path))
      req.url = "/api/seo/render?path=" + encodeURIComponent(req.originalUrl);
    api(req, res, next);
  });
  const baseUrl = await serve({ after: (fn) => cleanup.push(fn) }, app);
  const fixture = await createFixtureManifest({ artifactDir: artifact, sourceRoot: source });
  await save(join(out, "fixture.json"), fixture);
  const runs = [];
  for (const label of ["main-a", "main-b"])
    runs.push(
      await capture({
        baseUrl,
        outDir: join(out, label),
        sourceRoot: source,
        fixtureManifest: join(out, "fixture.json"),
        fontManifest: resolve(process.env.PR3_FONT_MANIFEST),
        approvedPr3: true,
      }),
    );
  const compareOptions = { baselineErrorsDir: join(out, "main-b") };
  const comparison = await compareCaptures(
    join(out, "main-a"),
    join(out, "main-b"),
    join(out, "control-comparison"),
    compareOptions,
  );
  assert.equal(
    comparison.status,
    "MATCH",
    JSON.stringify(comparison.cases.filter((entry) => entry.differences.length)),
  );
  const baseline = {
    sourceSha: baselineSha,
    origin: site.origin,
    environment: runs[0].environment,
    eligiblePaths,
    artifactSeedSha256: digest(await readFile(join(artifact, "backend/content-seed.json"))),
    cases: [],
  };
  for (const entry of runs[0].cases) {
    const files = {};
    for (const field of ["response", "head", "clientHead", "dom"])
      files[field] = digest(await readFile(join(out, "main-a", entry.files[field])));
    const original = {
      dom: files.dom,
      geometry: digest(JSON.stringify(entry.geometry)),
      pixels: digest(await readFile(join(out, "main-a", entry.files.screenshot))),
    };
    const other = runs[1].cases.find(({ key }) => key === entry.key);
    assert.deepEqual(
      entry.selectorReference,
      other.selectorReference,
      "Independent selector references differ",
    );
    baseline.cases.push({
      key: entry.key,
      viewport: entry.viewport,
      files,
      original,
      ...(entry.selectorReference
        ? {
            enabled: {
              dom: entry.selectorReference.dom,
              geometry: entry.selectorReference.geometry,
              pixels: entry.selectorReference.pixels,
            },
            selector: Object.fromEntries(
              Object.entries(entry.selectorReference).filter(([key]) => key !== "enabledGeometry"),
            ),
          }
        : {}),
    });
  }
  await save(new URL("./vi-baseline.json", import.meta.url), baseline);
  console.log(
    "PR3_MAIN_CONTROL_MATCH",
    JSON.stringify({
      cases: comparison.cases.length,
      changedPixels: comparison.cases.reduce((sum, item) => sum + item.changedPixels, 0),
    }),
  );
} finally {
  for (const fn of cleanup.reverse()) await fn();
}
