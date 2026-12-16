import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createDatabaseFixture } from "./helpers/database.mjs";
import { createAuthFixture } from "./helpers/auth.mjs";

const r0 = { requiredMin: 8, compatibleMax: 9, migrateTarget: 8, erpWrites: false };
const erp9 = { requiredMin: 9, compatibleMax: 9, migrateTarget: 9, erpWrites: true };
const digest = (text) => createHash("sha256").update(text).digest("hex");

test("capability-bearing R0 requires009 even after warming legacy eight-asset reads", async (t) => {
  const f = await createAuthFixture(t, { content: true });
  const schema = await import("../dist/content/schema.js");
  const dir = await mkdtemp(join(tmpdir(), "r0-missing009-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const migrations = join(dir, "content-migrations");
  await fs.cp("backend/content-migrations", migrations, { recursive: true });
  await rm(join(migrations, "009_erp_foundation.sql"));
  assert.equal((await schema.readContentMigrationAssets(migrations)).length, 8);
  await writeFile(join(dir, "content-capability.json"), JSON.stringify(r0));
  await assert.rejects(schema.readContentMigrationAssets(migrations));
  await assert.rejects(schema.contentSchemaStatus(f.pool, migrations));
});

test("capability reader accepts only exact artifact profiles and rejects missing or tampered files", async (t) => {
  const { readContentCapability } = await import("../dist/content/capability.js");
  const dir = await mkdtemp(join(tmpdir(), "content-capability-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await assert.rejects(readContentCapability(dir));
  for (const value of [r0, erp9]) {
    await writeFile(join(dir, "content-capability.json"), JSON.stringify(value));
    assert.deepEqual(await readContentCapability(dir), value);
  }
  for (const value of [
    null,
    [],
    {},
    { ...r0, erpWrites: true },
    { ...erp9, migrateTarget: 8 },
    { ...r0, compatibleMax: 10 },
    { ...r0, requiredMin: "8" },
    { ...r0, flag: true },
  ]) {
    await writeFile(join(dir, "content-capability.json"), JSON.stringify(value));
    await assert.rejects(readContentCapability(dir));
  }
  await writeFile(join(dir, "content-capability.json"), "invalid JSON");
  await assert.rejects(readContentCapability(dir));
});

async function syntheticHistory(t, { installed = 8, autoIncrement = false } = {}) {
  const f = await createDatabaseFixture(t);
  const schema = await import("../dist/content/schema.js");
  await f.pool.query(
    "CREATE TABLE content_schema_migrations (version INT PRIMARY KEY, checksum CHAR(64), state VARCHAR(20), completed_steps INT, ddl_hashes JSON)",
  );
  const assets = [];
  for (let version = 1; version <= 9; version++) {
    const target = version === 9 ? "synthetic_8" : `synthetic_${version}`;
    const sql =
      version === 9
        ? "ALTER TABLE synthetic_8 ADD COLUMN next_value INT NULL"
        : `CREATE TABLE ${target} (id INT PRIMARY KEY${autoIncrement ? " AUTO_INCREMENT" : ""})`;
    assets.push({
      version,
      name: `${String(version).padStart(3, "0")}_synthetic.sql`,
      checksum: digest(sql),
      steps: [{ sql, target, create: version !== 9 }],
      verifyTargets: [target],
    });
    if (version > installed) continue;
    await f.pool.query(sql);
    const [[ddl]] = await f.pool.query(`SHOW CREATE TABLE ${target}`);
    await f.pool.execute("INSERT INTO content_schema_migrations VALUES (?,?,'complete',1,?)", [
      version,
      digest(sql),
      JSON.stringify({ [target]: digest(ddl["Create Table"]) }),
    ]);
  }
  return { ...f, schema, assets };
}

test("R0 knows only pinned complete8 and9", async (t) => {
  const f = await syntheticHistory(t);
  const status = (capability = r0) => f.schema.verifyContentSchema(f.pool, f.assets, capability);
  const eight = await status();
  assert.equal(eight.state, "complete");
  assert.equal(eight.installedVersion, 8);
  assert.equal(eight.supportedVersion, 9);
  assert.equal((await status(erp9)).state, "dirty");
  const ninth = f.assets[8];
  await f.pool.query(ninth.steps[0].sql);
  const [[ddl]] = await f.pool.query("SHOW CREATE TABLE synthetic_8");
  await f.pool.execute("INSERT INTO content_schema_migrations VALUES (9,?,'complete',1,?)", [
    ninth.checksum,
    JSON.stringify({ synthetic_8: digest(ddl["Create Table"]) }),
  ]);
  assert.equal((await status()).state, "complete");
  assert.equal((await status(erp9)).state, "complete");
  assert.equal((await status()).installedVersion, 9);
  await f.pool.query(
    "UPDATE content_schema_migrations SET checksum=REPEAT('0',64) WHERE version=9",
  );
  assert.equal((await status()).state, "incompatible");
  await f.pool.execute("UPDATE content_schema_migrations SET checksum=? WHERE version=9", [
    ninth.checksum,
  ]);
  await f.pool.query("UPDATE content_schema_migrations SET completed_steps=0 WHERE version=9");
  assert.equal((await status()).state, "dirty");
  await f.pool.query("UPDATE content_schema_migrations SET completed_steps=1 WHERE version=9");
  await f.pool.query(
    "INSERT INTO content_schema_migrations VALUES (10,REPEAT('a',64),'complete',1,'{}')",
  );
  assert.equal((await status()).state, "incompatible");
  await f.pool.query("DELETE FROM content_schema_migrations WHERE version=10");
  await f.pool.query("ALTER TABLE synthetic_8 ADD COLUMN drift INT NULL");
  assert.equal((await status()).state, "dirty");
});

test("migration validates the entire installed prefix before any new DDL, even on explicit resume", async (t) => {
  for (const corrupt of [
    "UPDATE content_schema_migrations SET completed_steps=0 WHERE version=6",
    "DELETE FROM content_schema_migrations WHERE version=6",
    "UPDATE content_schema_migrations SET state='dirty' WHERE version=6",
    "ALTER TABLE media ADD COLUMN unrelated_drift INT NULL",
  ])
    await t.test(corrupt, async (t) => {
      const f = await createAuthFixture(t, { content: true });
      const schema = await import("../dist/content/schema.js");
      await f.pool.query("ALTER TABLE hero_slides DROP COLUMN design");
      await f.pool.query("ALTER TABLE page_blocks DROP COLUMN custom_layout_revision");
      await f.pool.query("DELETE FROM content_schema_migrations WHERE version=8");
      await f.pool.query(corrupt);
      const before = (
        await f.pool.query("SELECT * FROM content_schema_migrations ORDER BY version")
      )[0];
      for (const options of [{}, { resumeDirty: true }]) {
        await assert.rejects(
          schema.migrateContent(f.pool, resolve("backend/content-migrations"), options),
        );
        assert.deepEqual(
          (await f.pool.query("SELECT * FROM content_schema_migrations ORDER BY version"))[0],
          before,
        );
        const [[columns]] = await f.pool.query(
          "SELECT COUNT(*) n FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='hero_slides' AND column_name='design'",
        );
        assert.equal(columns.n, 0);
      }
    });
});

test("dirty tail with malformed DDL evidence never executes its pending step", async (t) => {
  for (const evidence of ["null", "[]"])
    await t.test(evidence, async (t) => {
      const f = await syntheticHistory(t);
      await f.pool.execute("INSERT INTO content_schema_migrations VALUES (9,?,'dirty',0,?)", [
        f.assets[8].checksum,
        evidence,
      ]);
      await assert.rejects(
        f.schema.migrateContentAssets(f.pool, f.assets, erp9, { resumeDirty: true }),
      );
      const [[columns]] = await f.pool.query(
        "SELECT COUNT(*) n FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='synthetic_8' AND column_name='next_value'",
      );
      assert.equal(columns.n, 0);
    });
});

test("schema8 rejects future CREATE targets but not shared pending ALTER targets", async (t) => {
  const f = await syntheticHistory(t);
  const status = () => f.schema.verifyContentSchema(f.pool, f.assets, r0);
  f.assets[8].steps.push({
    sql: "CREATE TABLE ninth_only (id INT PRIMARY KEY)",
    target: "ninth_only",
    create: true,
  });
  assert.equal((await status()).state, "complete");
  await f.pool.query("CREATE TABLE ninth_only (id INT PRIMARY KEY)");
  assert.equal((await status()).state, "dirty");
  await assert.rejects(f.schema.migrateContentAssets(f.pool, f.assets, r0));
});

test("AUTO_INCREMENT data counters do not invalidate fingerprints but column and comment drift do", async (t) => {
  const f = await syntheticHistory(t, { autoIncrement: true });
  const status = () => f.schema.verifyContentSchema(f.pool, f.assets, r0);
  assert.equal((await status()).state, "complete");
  await f.pool.query("INSERT INTO synthetic_8 VALUES (NULL)");
  assert.equal((await status()).state, "complete");
  const ninth = f.assets[8];
  await f.pool.query(ninth.steps[0].sql);
  const create =
    "CREATE TABLE ninth_counter (id INT PRIMARY KEY AUTO_INCREMENT, note VARCHAR(100) DEFAULT 'AUTO_INCREMENT=12') COMMENT='keep AUTO_INCREMENT=12'";
  ninth.steps.push({ sql: create, target: "ninth_counter", create: true });
  await f.pool.query(create);
  await f.pool.query("TRUNCATE TABLE synthetic_8");
  const hashes = {};
  for (const target of ["synthetic_8", "ninth_counter"]) {
    const [[ddl]] = await f.pool.query(`SHOW CREATE TABLE ${target}`);
    hashes[target] = digest(ddl["Create Table"]);
  }
  await f.pool.execute("INSERT INTO content_schema_migrations VALUES (9,?,'complete',2,?)", [
    ninth.checksum,
    JSON.stringify(hashes),
  ]);
  assert.equal((await status()).state, "complete");
  await f.pool.query("INSERT INTO ninth_counter(id) VALUES (NULL)");
  assert.equal((await status()).state, "complete");
  await f.pool.query("ALTER TABLE ninth_counter COMMENT='keep AUTO_INCREMENT=99'");
  assert.equal((await status()).state, "dirty");
  await f.pool.query("ALTER TABLE ninth_counter COMMENT='keep AUTO_INCREMENT=12'");
  assert.equal((await status()).state, "complete");
  await f.pool.query(
    "ALTER TABLE ninth_counter MODIFY note VARCHAR(100) DEFAULT 'AUTO_INCREMENT=99'",
  );
  assert.equal((await status()).state, "dirty");
});

test("production migration target selection stops R0 at8 with nine synthetic assets", async (t) => {
  const f = await syntheticHistory(t, { installed: 0, autoIncrement: true });
  await f.pool.query(
    "ALTER TABLE content_schema_migrations ADD COLUMN applied_at DATETIME(3) NULL",
  );
  await f.schema.migrateContentAssets(f.pool, f.assets, r0);
  const [rows] = await f.pool.query(
    "SELECT version FROM content_schema_migrations ORDER BY version",
  );
  assert.deepEqual(
    rows.map((row) => row.version),
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
  await assert.rejects(f.schema.migrateContentAssets(f.pool, f.assets, r0, { targetVersion: 9 }));
  const [[columns]] = await f.pool.query(
    "SELECT COUNT(*) n FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='synthetic_8' AND column_name='next_value'",
  );
  assert.equal(columns.n, 0);
  await f.pool.query("INSERT INTO synthetic_1 VALUES (NULL)");
  assert.equal((await f.schema.verifyContentSchema(f.pool, f.assets, r0)).state, "complete");
  await f.pool.query("INSERT INTO synthetic_8(id) VALUES (NULL)");
  await f.schema.migrateContentAssets(f.pool, f.assets, erp9);
  await f.pool.query("INSERT INTO synthetic_8(id) VALUES (NULL)");
  assert.equal((await f.schema.verifyContentSchema(f.pool, f.assets, erp9)).state, "complete");
});

test("readiness batches table existence checks and caches packaged immutable assets", async (t) => {
  const f = await createAuthFixture(t, { content: true });
  const schema = await import("../dist/content/schema.js");
  await schema.assertContentReady(f.pool);
  const original = fs.readFile;
  const files = [];
  t.mock.method(fs, "readFile", async (...args) => {
    files.push(String(args[0]));
    return original(...args);
  });
  const queries = [];
  const connection = {
    query: (...args) => {
      queries.push(String(args[0]));
      return f.pool.query(...args);
    },
  };
  await schema.assertContentReady(connection);
  assert.equal(queries.filter((sql) => sql.includes("information_schema.tables")).length, 1);
  assert.equal(files.filter((file) => file.endsWith(".sql")).length, 0);
});

test("warm readiness fails closed when the packaged capability disappears", async (t) => {
  const f = await createAuthFixture(t, { content: true });
  const schema = await import("../dist/content/schema.js");
  await schema.assertContentReady(f.pool);
  const original = fs.lstat;
  t.mock.method(fs, "lstat", async (file, ...args) => {
    if (String(file) === resolve("backend/content-capability.json"))
      throw Object.assign(new Error("missing capability"), { code: "ENOENT" });
    return original(file, ...args);
  });
  await assert.rejects(schema.assertContentReady(f.pool), { code: "CONTENT_NOT_READY" });
});

test("warm schema status rejects changed packaged migration bytes", async (t) => {
  const f = await createAuthFixture(t, { content: true });
  const schema = await import("../dist/content/schema.js");
  const directory = resolve("backend/content-migrations");
  assert.equal((await schema.contentSchemaStatus(f.pool, directory)).state, "complete");
  const file = join(directory, "008_hero_design.sql");
  const originalStat = fs.lstat;
  const originalRead = fs.readFile;
  t.mock.method(fs, "lstat", async (path, ...args) => {
    const stat = await originalStat(path, ...args);
    return String(path) === file
      ? Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, {
          size: stat.size + (typeof stat.size === "bigint" ? 1n : 1),
        })
      : stat;
  });
  t.mock.method(fs, "readFile", async (path, ...args) => {
    const contents = await originalRead(path, ...args);
    return String(path) === file ? contents + "\n" : contents;
  });
  assert.equal((await schema.contentSchemaStatus(f.pool, directory)).state, "incompatible");
  await assert.rejects(schema.assertContentReady(f.pool), { code: "CONTENT_NOT_READY" });
});

test("warm readiness rejects a changed migration directory inventory", async (t) => {
  const f = await createAuthFixture(t, { content: true });
  const schema = await import("../dist/content/schema.js");
  await schema.assertContentReady(f.pool);
  const original = fs.readdir;
  t.mock.method(fs, "readdir", async (path, ...args) => {
    const names = await original(path, ...args);
    return String(path) === resolve("backend/content-migrations")
      ? [...names, "unknown.sql"]
      : names;
  });
  await assert.rejects(schema.assertContentReady(f.pool), { code: "CONTENT_NOT_READY" });
});

test("warm caches reject same-size replacements with preserved inode and mtime", async (t) => {
  const f = await createAuthFixture(t, { content: true });
  const schema = await import("../dist/content/schema.js");
  const directory = resolve("backend/content-migrations");
  const capability = resolve("backend/content-capability.json");
  const migration = join(directory, "008_hero_design.sql");
  const originalStat = fs.lstat;
  const originalRead = fs.readFile;
  const changed = new Set();
  const replacements = new Map([
    [capability, (text) => text.replace('"compatibleMax": 9', '"compatibleMax": 0')],
    [migration, (text) => text.replace(";\n", "; ")],
  ]);
  t.mock.method(fs, "lstat", async (path, ...args) => {
    const stat = await originalStat(path, ...args);
    if (!changed.has(String(path))) return stat;
    return Object.assign(
      Object.create(Object.getPrototypeOf(stat)),
      stat,
      typeof stat.ino === "bigint" ? { ctimeNs: stat.ctimeNs + 1n } : { ctimeMs: stat.ctimeMs + 1 },
    );
  });
  t.mock.method(fs, "readFile", async (path, ...args) => {
    const text = await originalRead(path, ...args);
    if (!changed.has(String(path))) return text;
    const replacement = replacements.get(String(path))(text);
    assert.equal(Buffer.byteLength(replacement), Buffer.byteLength(text));
    assert.notEqual(replacement, text);
    return replacement;
  });
  await schema.assertContentReady(f.pool);
  changed.add(capability);
  await assert.rejects(schema.assertContentReady(f.pool), { code: "CONTENT_NOT_READY" });
  changed.clear();
  await schema.assertContentReady(f.pool);
  changed.add(migration);
  assert.equal((await schema.contentSchemaStatus(f.pool, directory)).state, "incompatible");
});

test("pinned history rejects gaps, dirty steps and malformed DDL evidence", async (t) => {
  const f = await syntheticHistory(t);
  const status = () => f.schema.verifyContentSchema(f.pool, f.assets, r0);
  await f.pool.query("UPDATE content_schema_migrations SET state='dirty' WHERE version=2");
  assert.equal((await status()).state, "dirty");
  await f.pool.query(
    "UPDATE content_schema_migrations SET state='complete', ddl_hashes='[]' WHERE version=2",
  );
  assert.equal((await status()).state, "dirty");
  await f.pool.query("DELETE FROM content_schema_migrations WHERE version=2");
  assert.notEqual((await status()).state, "complete");
});

test("schema8 remains usable while ERP readiness and target9 fail closed without frozen009", async (t) => {
  const f = await createAuthFixture(t, { content: true });
  const schema = await import("../dist/content/schema.js");
  const { assertErpReady } = await import("../dist/content/capability.js");
  const directory = resolve("backend/content-migrations");
  const before = (
    await f.pool.query("SELECT * FROM content_schema_migrations ORDER BY version")
  )[0];
  await schema.migrateContent(f.pool, directory);
  await schema.assertContentReady(f.pool);
  assert.equal((await schema.contentSchemaStatus(f.pool, directory)).installedVersion, 8);
  await assert.rejects(assertErpReady(f.pool), { code: "ERP_NOT_READY" });
  await assert.rejects(schema.migrateContent(f.pool, directory, { targetVersion: 9 }));
  assert.deepEqual(
    (await f.pool.query("SELECT * FROM content_schema_migrations ORDER BY version"))[0],
    before,
  );
  await f.pool.query(
    "UPDATE content_schema_migrations SET checksum=REPEAT('0',64) WHERE version=8",
  );
  await assert.rejects(schema.assertContentReady(f.pool), { code: "CONTENT_NOT_READY" });
});
