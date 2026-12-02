import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile, symlink, unlink } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createAuthFixture } from "../../../backend/test/helpers/auth.mjs";
import { serve } from "../../../backend/test/helpers/http.mjs";

const baselineBytes = await readFile(new URL("./vi-baseline.json", import.meta.url));
const baseline = JSON.parse(baselineBytes);
const source = resolve(process.env.PR2_MAIN_SOURCE);
const artifact = resolve(process.env.PR2_MAIN_ARTIFACT);
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const load = (path) => import(pathToFileURL(path).href);
assert.equal(
  execFileSync("git", ["rev-parse", "HEAD"], { cwd: source, encoding: "utf8" }).trim(),
  baseline.sourceSha,
);
assert.equal(
  execFileSync("git", ["status", "--porcelain"], { cwd: source, encoding: "utf8" }).trim(),
  "",
);
const release = await json(join(artifact, "manifest.json"));
assert.equal(release.sourceSha, baseline.sourceSha);
const cleanup = [];
const t = { after: (fn) => cleanup.push(fn) };
try {
  await symlink(resolve("backend/node_modules"), join(artifact, "backend/node_modules"));
  t.after(() => unlink(join(artifact, "backend/node_modules")));
  const f = await createAuthFixture(t, { visitorControls: true });
  const { migrateContent } = await load(join(artifact, "backend/dist/content/schema.js"));
  const { seedContent } = await load(join(artifact, "backend/dist/content/seed.js"));
  const { createApp } = await load(join(artifact, "backend/dist/app.js"));
  await migrateContent(f.pool, join(artifact, "backend/content-migrations"));
  await seedContent(f.pool, baseline.seed);
  for (const table of ["products", "posts"])
    await f.pool.query(`UPDATE ${table} SET created_at=?,updated_at=?`, [
      baseline.provenance.sqlTime,
      baseline.provenance.sqlTime,
    ]);
  f.clock.set(new Date(baseline.provenance.clock));
  const shell = await readFile(join(artifact, "frontend/index.html"), "utf8");
  assert.equal(shell, baseline.shell);
  const site = await json(join(artifact, "backend/seo-site.json"));
  assert.deepEqual(site, baseline.site);
  const base = await serve(
    t,
    createApp(release, { db: f.pool, clock: f.clock, seo: { shell, site } }),
  );
  const prefixedMisses = [
    "/unknown",
    "/products/missing",
    "/collections/missing",
    "/blog/missing",
    "/admin",
    "/about/x",
  ].map((path) => "/en" + path);
  const cases = [];
  for (const path of [...baseline.cases.map((entry) => entry.path), ...prefixedMisses]) {
    for (const transport of [path, "/api/seo/render?path=" + encodeURIComponent(path)]) {
      for (const method of ["GET", "HEAD"]) {
        const response = await fetch(base + transport, { method, redirect: "manual" });
        const body = await response.text();
        const control = baseline.cases.find((entry) => entry.path === path);
        assert.equal(response.status, control?.status ?? 404);
        if (method === "HEAD") assert.equal(body, "");
        else if (control) assert.equal(body, control.response);
        cases.push({
          path,
          transport,
          method,
          status: response.status,
          headers: Object.fromEntries(
            ["x-robots-tag", "content-type", "cache-control", "location"].map((name) => [
              name,
              response.headers.get(name),
            ]),
          ),
          ...(prefixedMisses.includes(path) ? { body } : {}),
        });
      }
    }
  }
  const manifest = await json(join(artifact, "frontend/.vite/manifest.json"));
  const assetNames = [
    ...new Set(
      Object.values(manifest)
        .map((entry) => entry.name)
        .filter(Boolean),
    ),
  ].sort();
  const fixture = {
    sourceSha: baseline.sourceSha,
    baselineSha256: createHash("sha256").update(baselineBytes).digest("hex"),
    assetNames,
    cases,
  };
  await writeFile(
    new URL("./vi-headers.json", import.meta.url),
    JSON.stringify(fixture, null, 2) + "\n",
    { flag: "wx" },
  );
  console.log(
    `PR2_MAIN_HEADERS_CAPTURE_OK ${baseline.sourceSha}; ${cases.length} GET/HEAD responses; both transports`,
  );
} finally {
  for (const close of cleanup.reverse()) await close();
}
