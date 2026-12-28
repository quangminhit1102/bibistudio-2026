import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, cp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { makeManifest, validateManifest } from "./release-manifest.mjs";
import { validateBundle } from "./build.mjs";
const require = createRequire(import.meta.url);

test("schema 6 cannot be declared compatible with a release that requires legacy login behavior", async () => {
  const {
    createDatabaseMetadata,
    validateDatabaseMetadata,
  } = require("../ops/database-metadata.cjs");
  const v6 = await createDatabaseMetadata(join(process.cwd(), "backend"));
  assert.equal(v6.requiredMin, 6);
  for (const requiredMin of [4, 5])
    assert.throws(
      () => validateDatabaseMetadata({ ...v6, requiredMin }),
      /database release metadata/i,
    );
});

test("the configured pre-auth exception cannot bypass login security", () => {
  const { assertRollbackCompatible } = require("../ops/database-lifecycle.cjs");
  const options = { allowPreAuth: true };
  assert.deepEqual(assertRollbackCompatible({}, { version: 4, state: "complete" }, options), {
    degradedAdmin: true,
  });
  for (const schema of [{ version: 5, state: "complete" }, { version: 5, state: "dirty" }, null]) {
    assert.throws(() => assertRollbackCompatible({}, schema, options), /login security/i);
  }
});

test("database manifests reject invalid ranges/checksums and preserve pre-auth compatibility", async (t) => {
  const {
    createDatabaseMetadata,
    checkDatabaseCompatibility,
  } = require("../ops/database-metadata.cjs");
  const database = await createDatabaseMetadata(join(process.cwd(), "backend"));
  assert.equal(
    makeManifest("a".repeat(40), null, database).schemaVersion,
    2,
    "Old receivers must refuse auth artifacts rather than skip DB preparation",
  );
  const manifest = makeManifest("a".repeat(40), null, database);
  assert.deepEqual(validateManifest(manifest).database, database);
  assert.equal(validateManifest(makeManifest("b".repeat(40))).database, undefined);
  const schema = {
    version: database.requiredMin,
    state: "complete",
    migrationChecksums: database.migrationChecksums,
  };
  assert.doesNotThrow(() => checkDatabaseCompatibility(manifest, schema));
  for (const patch of [
    { version: database.compatibleMax + 1 },
    { version: database.requiredMin - 1 },
    { state: "dirty" },
    { migrationChecksums: {} },
  ])
    assert.throws(() => checkDatabaseCompatibility(manifest, { ...schema, ...patch }));
  for (const patch of [
    { requiredMin: database.compatibleMax + 1 },
    { compatibleMax: 0 },
    { migrationChecksums: { "../outside.sql": "a".repeat(64) } },
    { catalogueChecksum: "not-a-checksum" },
  ])
    assert.throws(() => validateManifest({ ...manifest, database: { ...database, ...patch } }));
});

test("auth bundle requires exact migration/catalogue assets and rejects tampering", async (t) => {
  const { createDatabaseMetadata } = require("../ops/database-metadata.cjs");
  const dir = await mkdtemp(join(tmpdir(), "bibi-auth-release-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "frontend/assets"), { recursive: true });
  await mkdir(join(dir, "backend/dist"), { recursive: true });
  const database = await createDatabaseMetadata(join(process.cwd(), "backend"));
  const manifest = makeManifest("a".repeat(40), null, database);
  await writeFile(join(dir, "manifest.json"), JSON.stringify(manifest));
  await writeFile(join(dir, "frontend/version.json"), JSON.stringify(makeManifest("a".repeat(40))));
  for (const name of [
    "frontend/index.html",
    "backend/dist/server.js",
    "backend/dist/runtime.js",
    "backend/package.json",
    "backend/package-lock.json",
  ])
    await writeFile(join(dir, name), "{}");
  await assert.rejects(validateBundle(dir), /database|migration|catalogue/i);
  await cp("backend/migrations", join(dir, "backend/migrations"), {
    recursive: true,
  });
  await cp("backend/analytics-catalogue.json", join(dir, "backend/analytics-catalogue.json"));
  await validateBundle(dir);
  await writeFile(join(dir, "backend/migrations/001_identity.sql"), "tampered");
  await assert.rejects(validateBundle(dir), /checksum/i);
});

test("identity recovery bundle requires the exact v6 proof and never ships 006 as active DDL", async (t) => {
  const db = require("../ops/database-metadata.cjs");
  const full = await db.createDatabaseMetadata("backend");
  const database = db.bridgeMetadata(full);
  const dir = await mkdtemp(join(tmpdir(), "identity-bridge-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp("backend/migrations", join(dir, "migrations"), {
    recursive: true,
    filter: (path) => !path.endsWith("006_authenticator.sql"),
  });
  await cp("backend/analytics-catalogue.json", join(dir, "analytics-catalogue.json"));
  await mkdir(join(dir, "dist/db"), { recursive: true });
  await writeFile(join(dir, "dist/db/identity-bridge.js"), "fixture");
  await assert.rejects(db.verifyDatabaseAssets(dir, database));
  await cp("backend/migrations/006_authenticator.sql", join(dir, "identity-bridge.sql"));
  await db.verifyDatabaseAssets(dir, database);
  assert.throws(() => db.validateDatabaseMetadata({ ...database, identityBridge: undefined }));
  assert.throws(() => db.validateDatabaseMetadata({ ...database, compatibleMax: 7 }));
  const before = { version: 5, state: "complete", migrationChecksums: database.migrationChecksums };
  const after = { version: 6, state: "complete", migrationChecksums: full.migrationChecksums };
  db.checkDatabaseCompatibility({ database }, before);
  db.checkDatabaseCompatibility({ database }, after);
  assert.throws(() => db.checkDatabaseCompatibility({ database }, { ...before, version: 6 }));
  assert.throws(() => db.checkDatabaseCompatibility({ database: full }, before));
  await writeFile(join(dir, "identity-bridge.sql"), "changed");
  await assert.rejects(db.verifyDatabaseAssets(dir, database));
});
