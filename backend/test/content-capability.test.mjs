import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createDatabaseFixture } from "./helpers/database.mjs";
import { createAuthFixture } from "./helpers/auth.mjs";

const r0 = { requiredMin: 8, compatibleMax: 9, migrateTarget: 8, erpWrites: false };
const erp9 = { requiredMin: 9, compatibleMax: 9, migrateTarget: 9, erpWrites: true };
const digest = (text) => createHash("sha256").update(text).digest("hex");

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

async function syntheticHistory(t) {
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
        : `CREATE TABLE ${target} (id INT PRIMARY KEY)`;
    assets.push({
      version,
      name: `${String(version).padStart(3, "0")}_synthetic.sql`,
      checksum: digest(sql),
      steps: [{ sql, target, create: version !== 9 }],
      verifyTargets: [target],
    });
    if (version === 9) continue;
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

test("R0 knows only pinned complete8 and9 and never migrates9 by default", async (t) => {
  const f = await syntheticHistory(t);
  const status = (capability = r0) => f.schema.verifyContentSchema(f.pool, f.assets, capability);
  const eight = await status();
  assert.equal(eight.state, "complete");
  assert.equal(eight.installedVersion, 8);
  assert.equal(eight.supportedVersion, 9);
  assert.equal((await status(erp9)).state, "dirty");
  assert.equal(r0.migrateTarget, 8);
  assert.equal(r0.erpWrites, false);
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
