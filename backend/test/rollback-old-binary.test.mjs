import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join, resolve, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createAuthFixture } from "./helpers/auth.mjs";
import current from "../dist/content/schema.js";
import metadata from "../../ops/content-metadata.cjs";
import lifecycle from "../../ops/content-lifecycle.cjs";
import { ensureTestDatabase } from "../../scripts/test-database.mjs";

const run = promisify(execFile);
const root = fileURLToPath(new URL("../..", import.meta.url));
const oldSha = "bd45a06664f15ce07cabb1e5e39777568e547371";

test(
  "actual bd45a06 reads, status and seed preserve post-006 content",
  {
    skip:
      !process.env.BIBI_ROLLBACK_BACKEND &&
      "Set BIBI_ROLLBACK_BACKEND to the built bd45a06 backend",
    timeout: 60000,
  },
  async (t) => {
    assert(isAbsolute(process.env.BIBI_ROLLBACK_BACKEND));
    const baseline = resolve(process.env.BIBI_ROLLBACK_BACKEND);
    assert.equal(
      (await run("git", ["rev-parse", "--is-shallow-repository"], { cwd: root })).stdout.trim(),
      "false",
      "Unshallow the repository before rollback verification",
    );
    for (const file of [
      "src/content/schema.ts",
      "src/content/seed.ts",
      "src/content/public-service.ts",
      "src/content/service.ts",
      "package.json",
      "package-lock.json",
      "tsconfig.json",
    ])
      assert.equal(
        await readFile(join(baseline, file), "utf8"),
        (await run("git", ["show", `${oldSha}:backend/${file}`], { cwd: root })).stdout,
        "Old source differs: " + file,
      );
    const load = async (file) =>
      (await import(pathToFileURL(join(baseline, "dist/content", file)))).default;
    const [old, publicService, adminService, seed] = await Promise.all(
      ["schema.js", "public-service.js", "service.js", "seed.js"].map(load),
    );
    Object.assign(process.env, await ensureTestDatabase());
    const f = await createAuthFixture(t, { visitorHistory: false });
    await current.migrateContent(f.pool, join(root, "backend/content-migrations"));
    await seed.seedContent(
      f.pool,
      JSON.parse(await readFile(join(baseline, "content-seed.json"), "utf8")),
    );
    const { seedContentWithReport } = await import("../dist/content/seed.js");
    const { englishSourceSha } = await import("../dist/content/english-data.js");
    const [[source]] = await f.pool.query("SELECT * FROM posts ORDER BY slug LIMIT 1");
    await seedContentWithReport(
      f.pool,
      JSON.parse(await readFile(join(baseline, "content-seed.json"), "utf8")),
      {
        schema: 1,
        products: [],
        categories: [],
        posts: [
          {
            slug: source.slug,
            sourceSha256: englishSourceSha(
              "post",
              ["title", "excerpt", "content", "seo_title", "seo_description"].map((key) =>
                String(source[key] ?? ""),
              ),
            ),
            fields: {
              titleEn: "Rollback compatibility",
              excerptEn: "",
              contentEn: JSON.stringify({
                format: "html-v1",
                html: "<p>Preserved English content.</p>",
              }),
              seoTitleEn: "",
              seoDescriptionEn: "",
            },
          },
        ],
      },
    );
    assert.equal(
      (await current.contentSchemaStatus(f.pool, join(root, "backend/content-migrations"))).state,
      "complete",
    );
    const status = await old.contentSchemaStatus(f.pool, join(baseline, "content-migrations"));
    assert.equal(status.state, "complete");
    assert.equal(status.version, 8);
    assert.equal(Object.keys(status.migrationChecksums).length, 5);
    await old.assertContentReady(f.pool);
    const published = publicService.createContentPublicService(f.pool, {
      now: () => new Date("2026-12-03T00:00:00Z"),
    });
    assert.equal((await published.listPosts()).length, 10);
    assert.equal((await published.listProducts()).length, 74);
    const grant = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
    const actor = await f.auth.authenticate(grant.accessToken);
    const admin = adminService.createContentService(f.pool, f.clock);
    const page = await admin.listPosts({}, actor);
    assert.equal(page.total, 10);
    const post = page.items[0];
    assert.equal((await admin.getPost(post.id, actor)).title, post.title);
    await f.pool.execute(
      "UPDATE posts SET title_en='Authored EN',content_en='Authored body' WHERE id=?",
      [post.id],
    );
    const [beforePosts] = await f.pool.query("SELECT * FROM posts ORDER BY id");
    const [beforeHistory] = await f.pool.query(
      "SELECT * FROM content_schema_migrations ORDER BY version",
    );
    const directory = await mkdtemp(join(tmpdir(), "rollback-old-binary-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const privateFile = join(directory, "isolated-db.env");
    await writeFile(
      privateFile,
      Object.entries({
        DB_HOST: f.dbConfig.host,
        DB_PORT: f.dbConfig.port,
        DB_USER: f.dbConfig.user,
        DB_PASSWORD: f.dbConfig.password,
        DB_NAME: f.dbConfig.database,
      })
        .map(([key, value]) => `${key}=${JSON.stringify(String(value))}`)
        .join("\n"),
      { mode: 0o600 },
    );
    const options = {
      env: { ...process.env, NODE_ENV: "test", BIBI_PRIVATE_ENV_FILE: privateFile },
      timeout: 30000,
    };
    const cli = join(baseline, "dist/content/cli.js");
    const actual = JSON.parse((await run(process.execPath, [cli, "status"], options)).stdout);
    assert.deepEqual(actual, status);
    const actions = [];
    const content = await metadata.createContentMetadata(baseline);
    const rollbackStatus = await lifecycle.prepareContent(
      {},
      null,
      { dir: resolve(baseline, ".."), manifest: { content } },
      {
        backupReceipt: { verified: true, profiles: true, sha256: "a".repeat(64), bytes: 100 },
        run: async (_config, _directory, action) => {
          actions.push(action);
          const result = JSON.parse(
            (await run(process.execPath, [cli, action.slice("content-".length)], options)).stdout,
          );
          if (action === "content-seed") assert.deepEqual(result, { ok: true, inserted: 0 });
          return result;
        },
      },
    );
    assert.deepEqual(rollbackStatus, status);
    assert.deepEqual(actions, ["content-status", "content-status", "content-seed"]);
    console.log(
      "OLD_HOST_ROLLBACK_OK current prepareContent + actual old CLI; no migrate; validated old five-file assets; idempotent seed",
    );
    await assert.rejects(
      old.migrateContent(f.pool, join(baseline, "content-migrations")),
      /newer/i,
    );
    assert.deepEqual((await f.pool.query("SELECT * FROM posts ORDER BY id"))[0], beforePosts);
    assert.deepEqual(
      (await f.pool.query("SELECT * FROM content_schema_migrations ORDER BY version"))[0],
      beforeHistory,
    );
    console.log(
      "OLD_BINARY_COMPAT_OK bd45a06; status capability 8/five checksums; public 10 posts/74 products; authenticated admin reads; seed no-op; old DDL rejected; ledger/EN unchanged",
    );
  },
);
