import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile, symlink, unlink } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import express from "../../../backend/node_modules/express/index.js";
import { ensureTestDatabase } from "../../../scripts/test-database.mjs";
import { createAuthFixture } from "../../../backend/test/helpers/auth.mjs";
import { SEO_ROUTES } from "../../../scripts/seo-evidence.mjs";

const sourceSha = "6cbe6179978f5fd6ae8996bdd0bb872cbdd807ee";
const source = resolve(process.env.PR2_MAIN_SOURCE);
const artifact = resolve(process.env.PR2_MAIN_ARTIFACT);
const evidence = resolve(process.env.PR2_EVIDENCE);
const fontManifest = resolve(process.env.PR2_FONT_MANIFEST);
const resume = process.env.PR2_RESUME_CAPTURE === "1";
const hash = (value) => createHash("sha256").update(value).digest("hex");
const load = (path) => import(pathToFileURL(path).href);
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
assert.equal(
  execFileSync("git", ["rev-parse", "HEAD"], { cwd: source, encoding: "utf8" }).trim(),
  sourceSha,
);
assert.equal(
  execFileSync("git", ["status", "--porcelain"], { cwd: source, encoding: "utf8" }).trim(),
  "",
);
const release = await json(join(artifact, "manifest.json"));
assert.equal(release.sourceSha, sourceSha);
const cleanup = [];
let server;
try {
  await symlink(resolve("backend/node_modules"), join(artifact, "backend/node_modules"));
  cleanup.push(() => unlink(join(artifact, "backend/node_modules")));
  await ensureTestDatabase();
  const f = await createAuthFixture({ after: (fn) => cleanup.push(fn) }, { visitorControls: true });
  const { migrateContent } = await load(join(artifact, "backend/dist/content/schema.js"));
  const { seedContent } = await load(join(artifact, "backend/dist/content/seed.js"));
  const { createApp } = await load(join(artifact, "backend/dist/app.js"));
  const { resolveSeoPage } = await load(join(artifact, "backend/dist/seo/resolve.js"));
  const { buildSeoHead } = await load(join(artifact, "backend/dist/seo/model.js"));
  const { capture, compareCaptures, createFixtureManifest } = await load(
    join(source, "scripts/i18n-visual.mjs"),
  );
  await migrateContent(f.pool, join(artifact, "backend/content-migrations"));
  const seedBytes = await readFile(join(artifact, "backend/content-seed.json"));
  const seed = JSON.parse(seedBytes);
  await seedContent(f.pool, seed);
  const clock = "2026-11-29T12:00:00.000Z";
  const sqlTime = "2026-11-29 12:00:00.000";
  f.clock.set(new Date(clock));
  for (const table of ["products", "posts"]) {
    await f.pool.query(`UPDATE ${table} SET created_at=?,updated_at=?`, [sqlTime, sqlTime]);
  }
  const shell = await readFile(join(artifact, "frontend/index.html"), "utf8");
  const siteBytes = await readFile(join(artifact, "backend/seo-site.json"));
  const site = JSON.parse(siteBytes);
  const api = createApp(release, { db: f.pool, clock: f.clock, seo: { shell, site } });
  const app = express();
  app.use(express.static(join(artifact, "frontend"), { index: false }));
  app.use(api);
  server = createServer(app);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    const port = resume ? Number(process.env.PR2_CAPTURE_PORT) : 0;
    server.listen(port, "127.0.0.1", resolve);
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const cases = [];
  for (const path of [
    ...SEO_ROUTES,
    "/blog?page=2",
    "/unknown",
    "/foo/bar",
    "/about/x",
    "/vi",
    "/vi/about",
    "/fr/about",
    "/vi/products/sample",
    "/products/missing",
    "/collections/missing",
    "/blog/missing",
  ]) {
    const original = await fetch(baseUrl + path);
    const response = await original.text();
    const direct = await fetch(baseUrl + "/api/seo/render?path=" + encodeURIComponent(path));
    assert.equal(direct.status, original.status);
    assert.equal(await direct.text(), response);
    const page = await resolveSeoPage(f.pool, path, site, f.clock);
    const approvedAlternates = page
      ? [
          { hreflang: "vi", href: new URL(page.path, site.origin).href },
          { hreflang: "x-default", href: new URL(page.path, site.origin).href },
        ]
      : [];
    cases.push({
      path,
      status: original.status,
      page,
      headModel: page ? buildSeoHead(site, page) : null,
      approvedAlternates,
      response,
    });
  }
  const manifest = {
    ...(await createFixtureManifest({ artifactDir: artifact, sourceRoot: source })),
    database: f.config.database,
    databaseHost: f.config.host,
    clock,
  };
  const fixtureManifest = join(evidence, "main-fixture.json");
  if (!resume) await writeFile(fixtureManifest, JSON.stringify(manifest, null, 2), { flag: "wx" });
  for (const name of ["main-control-a", "main-control-b", "main-error-control"]) {
    if (resume && name !== "main-error-control") {
      const previous = await json(join(evidence, name, "manifest.json"));
      assert.equal(previous.sourceSha, sourceSha);
      assert.equal(previous.baseUrl, baseUrl);
      assert.equal(previous.environment.fixtureIdentity, manifest.fixtureIdentity);
      assert.equal(previous.environment.mediaIdentity, manifest.mediaIdentity);
      continue;
    }
    await capture({
      baseUrl,
      outDir: join(evidence, name),
      sourceRoot: source,
      fixtureManifest,
      fontManifest,
    });
  }
  const comparison = await compareCaptures(
    join(evidence, "main-control-a"),
    join(evidence, "main-control-b"),
    join(evidence, "main-control-validated-comparison"),
    { baselineErrorsDir: join(evidence, "main-error-control") },
  );
  assert.equal(comparison.status, "MATCH");
  console.log(
    `I18N_COMPARISON MATCH ${JSON.stringify({ cases: comparison.cases.length, changedPixels: comparison.cases.reduce((sum, entry) => sum + entry.changedPixels, 0) })}`,
  );
  const sourceFiles = {};
  for (const path of [
    "src/routes/__root.tsx",
    "src/lib/seo.ts",
    "backend/src/seo/model.ts",
    "backend/src/seo/resolve.ts",
    "backend/src/seo/render.ts",
    "backend/src/seo/routes.ts",
  ]) {
    sourceFiles[path] = hash(
      execFileSync("git", ["show", `${sourceSha}:${path}`], { cwd: source }),
    );
  }
  const baseline = {
    sourceSha,
    provenance: {
      clock,
      sqlTime,
      viewports: [
        { width: 412, height: 823 },
        { width: 1440, height: 1000 },
      ],
      shellSha256: hash(shell),
      siteSha256: hash(siteBytes),
      seedSha256: hash(seedBytes),
      sourceFiles,
      artifact,
      archiveSha256: hash(await readFile(artifact + ".tgz")),
      captureManifests: [
        "main-control-a/manifest.json",
        "main-control-b/manifest.json",
        "main-error-control/manifest.json",
      ],
    },
    shell,
    site,
    seed,
    cases,
  };
  await writeFile(
    new URL("./vi-baseline.json", import.meta.url),
    JSON.stringify(baseline, null, 2) + "\n",
    { flag: "wx" },
  );
  console.log(
    `PR2_MAIN_CAPTURE_OK ${sourceSha}; ${cases.length} raw paths; 30 states x 3 captures; zero changed pixels`,
  );
} finally {
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  for (const close of cleanup.reverse()) await close();
}
