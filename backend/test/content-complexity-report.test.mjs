import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createAuthFixture } from "./helpers/auth.mjs";

test("rich-content-preview reports every stored VI/EN limit violation without writes", async (t) => {
  const f = await createAuthFixture(t, { visitorHistory: false, content: true });
  const [rows] = await f.pool.query("SELECT id FROM posts ORDER BY id LIMIT 2");
  const [first, second] = rows;
  const raw = (html) => JSON.stringify({ format: "html-v1", html });
  await f.pool.query("UPDATE posts SET content=?,content_en=? WHERE id=?", [
    raw("<b>".repeat(41) + "VI preserved"),
    raw("<p>EN</p>".repeat(1001)),
    first.id,
  ]);
  await f.pool.query("UPDATE posts SET content=?,content_en=? WHERE id=?", [
    "Plain < text ".repeat(3000),
    raw("<p>EN</p>"),
    second.id,
  ]);
  const [before] = await f.pool.query("SELECT * FROM posts ORDER BY id");
  const dir = await mkdtemp(join(tmpdir(), "complexity-report-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "private"));
  const file = join(dir, "private/config.env");
  const db = f.dbConfig;
  await writeFile(
    file,
    Object.entries({
      DB_HOST: db.host,
      DB_PORT: String(db.port),
      DB_USER: db.user,
      DB_PASSWORD: db.password,
      DB_NAME: db.database,
    })
      .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
      .join("\n"),
    { mode: 0o600 },
  );
  const result = spawnSync(
    process.execPath,
    [resolve("backend/dist/content/cli.js"), "rich-content-preview"],
    {
      encoding: "utf8",
      env: { ...process.env, NODE_ENV: "production", BIBI_PRIVATE_ENV_FILE: file },
    },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    ok: true,
    dryRun: true,
    richContent: {
      limits: { tags: 2000, depth: 40 },
      scannedPosts: before.length,
      overLimitPosts: 1,
      vi: 1,
      en: 1,
      posts: [{ slug: before.find((row) => row.id === first.id).slug, locales: ["vi", "en"] }],
    },
  });
  assert.deepEqual((await f.pool.query("SELECT * FROM posts ORDER BY id"))[0], before);
  await f.pool.query("UPDATE posts SET content='plain',content_en=''");
  const empty = spawnSync(
    process.execPath,
    [resolve("backend/dist/content/cli.js"), "rich-content-preview"],
    {
      encoding: "utf8",
      env: { ...process.env, NODE_ENV: "production", BIBI_PRIVATE_ENV_FILE: file },
    },
  );
  assert.equal(empty.status, 0, empty.stderr);
  assert.equal(JSON.parse(empty.stdout).richContent.overLimitPosts, 0);
  await f.pool.query("ALTER TABLE posts DROP COLUMN content_en");
  const legacy = spawnSync(
    process.execPath,
    [resolve("backend/dist/content/cli.js"), "rich-content-preview"],
    {
      encoding: "utf8",
      env: { ...process.env, NODE_ENV: "production", BIBI_PRIVATE_ENV_FILE: file },
    },
  );
  assert.equal(legacy.status, 0, legacy.stderr);
  assert.equal(JSON.parse(legacy.stdout).richContent.en, 0);
  await f.pool.query("DELETE FROM posts");
  const noPosts = spawnSync(
    process.execPath,
    [resolve("backend/dist/content/cli.js"), "rich-content-preview"],
    {
      encoding: "utf8",
      env: { ...process.env, NODE_ENV: "production", BIBI_PRIVATE_ENV_FILE: file },
    },
  );
  assert.equal(noPosts.status, 0, noPosts.stderr);
  assert.equal(JSON.parse(noPosts.stdout).richContent.scannedPosts, 0);
  await f.pool.query("DROP TABLE posts");
  const failure = spawnSync(
    process.execPath,
    [resolve("backend/dist/content/cli.js"), "rich-content-preview"],
    {
      encoding: "utf8",
      env: { ...process.env, NODE_ENV: "production", BIBI_PRIVATE_ENV_FILE: file },
    },
  );
  assert.equal(failure.status, 1);
  assert.equal(failure.stdout, "");
  assert.deepEqual(JSON.parse(failure.stderr), {
    ok: false,
    error: "Content operation failed; inspect private config/schema",
  });
});
