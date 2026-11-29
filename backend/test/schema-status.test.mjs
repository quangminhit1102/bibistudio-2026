import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createDatabaseFixture } from "./helpers/database.mjs";
import { mkdtemp, cp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
test("a clean applied prefix with a pending packaged migration is not dirty and can advance", async (t) => {
  const { readSchemaStatus } = await import("../dist/db/status.js");
  const { migrate } = await import("../dist/db/migrate.js");
  const { pool } = await createDatabaseFixture(t);
  const directory = fileURLToPath(new URL("../migrations", import.meta.url));
  const next = await mkdtemp(join(tmpdir(), "bibi-next-schema-"));
  t.after(() => rm(next, { recursive: true, force: true }));
  await cp(directory, next, { recursive: true });
  await migrate(pool, directory);
  await writeFile(
    join(next, "006_next.sql"),
    "CREATE TABLE next_example (id INT PRIMARY KEY) ENGINE=InnoDB;",
  );
  const pending = await readSchemaStatus(pool, next);
  assert.equal(pending.state, "complete");
  assert.equal(pending.ready, false);
  assert.equal((await migrate(pool, next)).version, 6);
  assert.equal((await readSchemaStatus(pool, next)).ready, true);
});
test("schema status reports empty/complete/dirty history with exact packaged names and hashes", async (t) => {
  const { readSchemaStatus } = await import("../dist/db/status.js");
  const { migrate } = await import("../dist/db/migrate.js");
  const { pool } = await createDatabaseFixture(t);
  const directory = fileURLToPath(new URL("../migrations", import.meta.url));
  assert.deepEqual(await readSchemaStatus(pool, directory), {
    version: 0,
    state: "empty",
    migrationChecksums: {},
    ready: false,
  });
  await migrate(pool, directory);
  const status = await readSchemaStatus(pool, directory);
  assert.equal(status.ready, true);
  assert.equal(status.state, "complete");
  assert.equal(status.version, 5);
  assert.equal(Object.keys(status.migrationChecksums).length, 5);
  assert.match(status.migrationChecksums["001_identity.sql"], /^[a-f0-9]{64}$/);
  await pool.query("UPDATE schema_migrations SET state='dirty' WHERE version=4");
  assert.equal((await readSchemaStatus(pool, directory)).state, "dirty");
  await pool.query(
    "UPDATE schema_migrations SET state='complete',checksum=REPEAT('a',64) WHERE version=4",
  );
  assert.equal((await readSchemaStatus(pool, directory)).ready, false);
});
