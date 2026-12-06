import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { readFile, symlink, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import express from "../../../backend/node_modules/express/index.js";
import { createDatabaseFixture } from "../../../backend/test/helpers/database.mjs";

const json = async (path) => JSON.parse(await readFile(path, "utf8"));

export async function startHeroArtifact({
  artifactDir,
  clock,
  seedInput,
  scenario = "legacy",
  dependencyRoot,
}) {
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
