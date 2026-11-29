import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { readFile, readdir, symlink, realpath, mkdir } from "node:fs/promises";
import { resolve, join } from "node:path";
import express from "../../backend/node_modules/express/index.js";
import { createAuthFixture } from "../../backend/test/helpers/auth.mjs";
import { migrateContent } from "../../backend/dist/content/schema.js";
import { seedContent } from "../../backend/dist/content/seed.js";
import { captureSeoEvidence, assertFullBranchEvidence } from "../../scripts/seo-evidence.mjs";
import { ensureTestDatabase } from "../../scripts/test-database.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const routes = [
  "/",
  "/products",
  "/products/notebooks",
  "/products/bun-bo-hue-notebook",
  "/collections",
  "/collections/explore-vietnam",
  "/blog",
  "/blog/5-thoi-quen-viet-tay-de-song-cham-hon",
  "/about",
  "/contact",
];

async function artifactServer({ artifactDir, fixture, fixtureId, seo }) {
  const dependencies = resolve("backend/node_modules");
  try {
    await symlink(dependencies, join(artifactDir, "backend/node_modules"), "dir");
  } catch (error) {
    if (
      error.code !== "EEXIST" ||
      (await realpath(join(artifactDir, "backend/node_modules"))) !== dependencies
    )
      throw error;
  }
  const require = createRequire(join(artifactDir, "backend/package.json"));
  const { createApp } = require(join(artifactDir, "backend/dist/app.js"));
  const release = JSON.parse(await readFile(join(artifactDir, "manifest.json"), "utf8"));
  const frontend = join(artifactDir, "frontend");
  const shell = await readFile(join(frontend, "index.html"), "utf8");
  const snapshot = seo
    ? JSON.parse(await readFile(join(artifactDir, "backend/seo-site.json"), "utf8"))
    : null;
  const assets = Object.fromEntries(
    await Promise.all(
      (await readdir(join(frontend, "assets"))).map(async (name) => [
        name,
        hash(await readFile(join(frontend, "assets", name))),
      ]),
    ),
  );
  const media = {};
  async function collectMedia(directory, prefix = "") {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const name = prefix + entry.name;
      if (entry.isDirectory()) await collectMedia(join(directory, entry.name), name + "/");
      else if (/\.(?:png|jpe?g|webp|avif|svg|woff2?)$/i.test(name))
        media[name] = hash(await readFile(join(directory, entry.name)));
    }
  }
  await collectMedia(frontend);
  const app = express(),
    server = createServer(app);
  const api = createApp(release, {
    db: fixture.pool,
    clock: fixture.clock,
    ...(snapshot ? { seo: { shell, site: snapshot } } : {}),
  });
  app.get("/__seo-evidence.json", (_req, res) =>
    res.json({
      sourceSha: release.sourceSha,
      releaseId: release.releaseId,
      shellSha256: hash(shell),
      assets,
      media,
      fixtureId,
      routes,
    }),
  );
  app.use((req, res, next) => (req.path.startsWith("/api/") ? api(req, res, next) : next()));
  app.use(express.static(frontend, { index: false, maxAge: "1y" }));
  app.use((req, res, next) => {
    if (seo) {
      req.url = "/api/seo/render?path=" + encodeURIComponent(req.originalUrl);
      api(req, res, next);
    } else res.type("html").send(shell);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

test(
  "PR 1 exact public loading and motion parity against pinned main; no tolerance or effect disabling",
  { timeout: 1800000 },
  async (t) => {
    assert.ok(
      !process.env.BIBI_SEO_PARITY_CONTROL && !process.env.BIBI_SEO_PARITY_ROUTES,
      "Control-only or route-subset runs cannot satisfy the branch gate",
    );
    const expectedSources = {
      baselineSha: "a6df248d65d6e21f933b4a3b0b08fd7bf5bc4a1f",
      candidateSha: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    };
    const baseline = process.env.BIBI_SEO_BASELINE_ARTIFACT;
    const candidate = process.env.BIBI_SEO_CANDIDATE_ARTIFACT;
    assert.ok(
      baseline && candidate,
      "Set the two actual locally built artifact paths; this gate never silently skips",
    );
    const resourceManifest = process.env.BIBI_SEO_RESOURCE_MANIFEST;
    assert.ok(
      resourceManifest,
      "Set BIBI_SEO_RESOURCE_MANIFEST to the hashed local offline fixtures",
    );
    await ensureTestDatabase();
    const output = resolve(
      process.env.BIBI_SEO_PARITY_OUTPUT ??
        ".superpowers/sdd/2026-11-29-seo-performance/task-8-evidence",
    );
    await mkdir(output);
    const raw = await readFile(join(candidate, "backend/content-seed.json"), "utf8");
    const datasets = (process.env.BIBI_SEO_PARITY_DATASETS ?? "populated").split(",");
    const manifests = [];
    for (const dataset of datasets) {
      assert.ok(["populated", "empty"].includes(dataset));
      const fixture = await createAuthFixture(t);
      fixture.clock.set(new Date("2026-11-29T12:00:00Z"));
      await migrateContent(fixture.pool, resolve("backend/content-migrations"));
      if (dataset === "populated") await seedContent(fixture.pool, JSON.parse(raw));
      const fixtureId = hash(raw + ":" + dataset);
      const servers = [];
      try {
        servers.push(
          await artifactServer({ artifactDir: resolve(baseline), fixture, fixtureId, seo: false }),
        );
        servers.push(
          await artifactServer({ artifactDir: resolve(candidate), fixture, fixtureId, seo: true }),
        );
        const datasetOutput = join(output, dataset);
        await mkdir(datasetOutput);
        const options = {
          baselineUrl: servers[0].baseUrl,
          resourceManifest: resolve(resourceManifest),
          expectedSources,
          onlyRoutes: process.env.BIBI_SEO_PARITY_ROUTES
            ? JSON.parse(process.env.BIBI_SEO_PARITY_ROUTES)
            : undefined,
        };
        const control = await captureSeoEvidence({
          ...options,
          candidateUrl: servers[0].baseUrl,
          output: join(datasetOutput, "control"),
          stopOnFailure: true,
          controlRun: true,
        });
        assert.equal(
          control.status,
          "ZERO_PIXELS_VIDEO_REVIEW_REQUIRED",
          "Main-to-main must be zero on every frame before any branch comparison",
        );
        const evidence =
          process.env.BIBI_SEO_PARITY_CONTROL === "main"
            ? control
            : await captureSeoEvidence({
                ...options,
                candidateUrl: servers[1].baseUrl,
                output: join(datasetOutput, "candidate"),
                control,
              });
        manifests.push(evidence);
        assertFullBranchEvidence(evidence);
      } finally {
        await Promise.all(servers.map((server) => server.close()));
      }
    }
    assert.ok(
      manifests.length === datasets.length &&
        manifests.every(
          (manifest) =>
            manifest.cases.length ===
              (process.env.BIBI_SEO_PARITY_ROUTES
                ? JSON.parse(process.env.BIBI_SEO_PARITY_ROUTES).length
                : routes.length) *
                2 && manifest.status === "ZERO_PIXELS_VIDEO_REVIEW_REQUIRED",
        ),
      `SEO_PARITY_BLOCKED: inspect ${output}; zero pixels required, manual video review remains separate`,
    );
  },
);
