import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { readFile, symlink, unlink, mkdir, mkdtemp } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import express from "../../../backend/node_modules/express/index.js";
import { createDatabaseFixture } from "../../../backend/test/helpers/database.mjs";
import { createAuthFixture } from "../../../backend/test/helpers/auth.mjs";

const json = async (path) => JSON.parse(await readFile(path, "utf8"));

export async function startHeroArtifact({
  artifactDir,
  clock,
  seedInput,
  scenario = "legacy",
  dependencyRoot,
}) {
  if (scenario === "hero" || scenario === "final")
    return startLiveHeroArtifact({
      artifactDir,
      clock,
      seedInput,
      dependencyRoot,
      producerBound: scenario === "final",
    });
  assert.equal(scenario, "legacy", "Only the legacy baseline is implemented at this stage");
  assert(dependencyRoot, "Exact producer dependencyRoot required");
  assert.deepEqual(
    await json(join(artifactDir, "backend/package-lock.json")),
    await json(join(dependencyRoot, "../package-lock.json")),
    "Producer dependency locks differ",
  );
  const cleanup = [];
  const close = async () => {
    for (const fn of cleanup.splice(0).reverse()) await fn();
  };
  try {
    const link = join(artifactDir, "backend/node_modules");
    await symlink(dependencyRoot, link, "dir");
    cleanup.push(() => unlink(link));
    const require = createRequire(join(artifactDir, "backend/package.json"));
    const f = await createDatabaseFixture({ after: (fn) => cleanup.push(fn) });
    await require(join(artifactDir, "backend/dist/db/migrate.js")).migrate(
      f.pool,
      join(artifactDir, "backend/migrations"),
    );
    await require(join(artifactDir, "backend/dist/db/seed.js")).seedIdentity(f.pool, {
      masterPassword: randomBytes(24).toString("hex") + "!Aa1",
      userPassword: randomBytes(24).toString("hex") + "!Aa1",
    });
    await require(join(artifactDir, "backend/dist/content/schema.js")).migrateContent(
      f.pool,
      join(artifactDir, "backend/content-migrations"),
    );
    await require(join(artifactDir, "backend/dist/content/seed.js")).seedContent(
      f.pool,
      await json(seedInput),
    );
    f.clock.set(clock ?? new Date("2026-11-29T12:00:00.000Z"));
    for (const table of ["products", "posts"])
      await f.pool.query(`UPDATE ${table} SET created_at=?,updated_at=?`, [
        "2026-11-29 12:00:00.000",
        "2026-11-29 12:00:00.000",
      ]);
    const { createApp } = require(join(artifactDir, "backend/dist/app.js"));
    const api = createApp(await json(join(artifactDir, "manifest.json")), {
      db: f.pool,
      clock: f.clock,
      seo: {
        shell: await readFile(join(artifactDir, "frontend/index.html"), "utf8"),
        site: await json(join(artifactDir, "backend/seo-site.json")),
      },
    });
    const app = express();
    app.use(express.static(join(artifactDir, "frontend"), { index: false }));
    app.use((req, res, next) => {
      if (!req.path.startsWith("/api/") && !/^\/sitemap/.test(req.path)) {
        req.url = "/api/seo/render?path=" + encodeURIComponent(req.originalUrl);
      }
      api(req, res, next);
    });
    const server = createServer(app);
    await new Promise((yes, no) => {
      server.once("error", no);
      server.listen(0, "127.0.0.1", yes);
    });
    cleanup.push(async () => {
      server.closeAllConnections();
      await new Promise((yes) => server.close(yes));
    });
    return {
      baseUrl: `http://127.0.0.1:${server.address().port}`,
      close,
      database: { host: f.config.host, database: f.config.database },
    };
  } catch (error) {
    await close();
    throw error;
  }
}

async function startLiveHeroArtifact({
  artifactDir,
  clock,
  seedInput,
  dependencyRoot,
  producerBound = false,
}) {
  const cleanup = [],
    t = { after: (fn) => cleanup.push(fn) },
    close = async () => {
      for (const fn of cleanup.splice(0).reverse()) await fn();
    };
  try {
    const f = await createAuthFixture(t, { visitorControls: true });
    const backend = producerBound ? join(artifactDir, "backend") : resolve("backend");
    if (producerBound) {
      assert(dependencyRoot, "Exact producer dependencyRoot required");
      assert.deepEqual(
        await json(join(backend, "package-lock.json")),
        await json(join(dependencyRoot, "../package-lock.json")),
        "Producer dependency locks differ",
      );
      const link = join(backend, "node_modules");
      await symlink(dependencyRoot, link, "dir");
      cleanup.push(() => unlink(link));
    }
    const require = createRequire(join(backend, "package.json")),
      { createApp } = require(join(backend, "dist/app.js"));
    await require(join(backend, "dist/content/schema.js")).migrateContent(
      f.pool,
      join(backend, "content-migrations"),
    );
    await require(join(backend, "dist/profile/schema.js")).migrateProfiles(
      f.pool,
      join(backend, "profile-migrations"),
    );
    await require(join(backend, "dist/content/seed.js")).seedContent(f.pool, await json(seedInput));
    f.clock.set(clock ?? "2026-12-06T12:00:00.000Z");
    const evidence = resolve(process.env.HERO_EVIDENCE ?? "../hero-slider-evidence");
    await mkdir(evidence, { recursive: true });
    const assets = await mkdtemp(join(evidence, "task-13-assets-")),
      app = express(),
      server = createServer(app);
    await new Promise((yes, no) => {
      server.once("error", no);
      server.listen(0, "127.0.0.1", yes);
    });
    cleanup.push(async () => {
      server.closeAllConnections();
      await new Promise((yes) => server.close(yes));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    f.config.allowedOrigins = [baseUrl];
    const frontend = join(artifactDir, "frontend"),
      shell = await readFile(join(frontend, "index.html"), "utf8");
    const api = createApp(await json(join(artifactDir, "manifest.json")), {
      db: f.pool,
      clock: f.clock,
      config: f.config,
      content: {
        schemaDirectory: join(backend, "content-migrations"),
        mediaDirectory: assets,
        publicImageRoot: frontend,
      },
      profiles: { schemaDirectory: join(backend, "profile-migrations"), assetDirectory: assets },
      seo: { shell, site: await json(join(artifactDir, "backend/seo-site.json")) },
    });
    app.use((req, res, next) =>
      req.path.startsWith("/api/") || req.path.startsWith("/sitemap")
        ? api(req, res, next)
        : next(),
    );
    app.use(express.static(frontend, { index: false }));
    app.use((req, res, next) => {
      if (req.path.startsWith("/admin")) return res.type("html").send(shell);
      req.url = "/api/seo/render?path=" + encodeURIComponent(req.originalUrl);
      api(req, res, next);
    });
    const grant = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
    const request = async (path, method = "GET", body) => {
      const response = await fetch(baseUrl + "/api" + path, {
        method,
        headers: {
          Authorization: `Bearer ${grant.accessToken}`,
          Origin: baseUrl,
          "X-Bibi-Request": "1",
          "Content-Type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      assert(response.ok, `${method} ${path}: ${response.status} ${await response.clone().text()}`);
      return response.json();
    };
    return { baseUrl, close, clock: f.clock, request, secrets: f.secrets, pool: f.pool };
  } catch (error) {
    await close();
    throw error;
  }
}
