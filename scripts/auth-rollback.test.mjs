import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readlink, cp, rm, readFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { createAuthFixture } from "../backend/test/helpers/auth.mjs";
import { createDatabaseFixture } from "../backend/test/helpers/database.mjs";
import { bridge } from "../backend/test/helpers/native-backup.mjs";
const require = createRequire(import.meta.url);
const deploy = require("../ops/deploy.cjs");
const { createDatabaseMetadata } = require("../ops/database-metadata.cjs");

test("first v5 activation refuses a v4 recovery target before any lifecycle writes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bibi-login-security-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = { root, site: join(root, "site"), environment: "production" };
  await mkdir(config.site);
  const v5 = await createDatabaseMetadata(resolve("backend"));
  const v4 = {
    ...v5,
    requiredMin: 4,
    compatibleMax: 4,
    migrationChecksums: Object.fromEntries(Object.entries(v5.migrationChecksums).slice(0, 4)),
  };
  const ids = ["a".repeat(40) + "-1", "b".repeat(40) + "-2"];
  for (const [index, database] of [v4, v5].entries()) {
    const releaseId = ids[index];
    const dir = join(root, "releases", releaseId);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, ".successful"), "verified");
    await writeFile(
      join(dir, "manifest.json"),
      JSON.stringify({
        schemaVersion: 2,
        releaseId,
        sourceSha: releaseId.slice(0, 40),
        ciRunId: String(index + 1),
        database,
      }),
    );
  }
  const current = join(root, "current");
  await symlink(
    join(root, "releases", ids[0]),
    current,
    process.platform === "win32" ? "junction" : "dir",
  );
  await assert.rejects(
    deploy.activateRelease(config, ids[1], {
      install: () => assert.fail("preflight must run before install"),
    }),
    /login security migration is one-way/i,
  );
  assert.ok((await readlink(current)).endsWith(ids[0]));

  const baseline = join(root, "releases", "baseline");
  await mkdir(baseline);
  await writeFile(
    join(baseline, "manifest.json"),
    JSON.stringify({ isBaseline: true, releaseId: "baseline" }),
  );
  config.preAuthRollbackReleaseId = "baseline";
  await assert.rejects(
    deploy.rollbackRelease(config, "baseline", {
      databaseStatus: async () => ({ version: 5, state: "dirty" }),
      restart: () => assert.fail("rollback must stop before restart"),
    }),
    /login security/,
  );
  assert.ok((await readlink(current)).endsWith(ids[0]));
});

test("crossing the login security boundary rotates the probe after activation and before verification", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bibi-login-security-rotate-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = {
    root,
    site: join(root, "site"),
    environment: "production",
    loginSecurityMigration: true,
  };
  await mkdir(config.site);
  const v5 = await createDatabaseMetadata(resolve("backend"));
  const v4 = {
    ...v5,
    requiredMin: 4,
    compatibleMax: 4,
    migrationChecksums: Object.fromEntries(Object.entries(v5.migrationChecksums).slice(0, 4)),
  };
  const ids = ["a".repeat(40) + "-1", "b".repeat(40) + "-2"];
  for (const [index, database] of [v4, v5].entries()) {
    const releaseId = ids[index];
    const dir = join(root, "releases", releaseId);
    await mkdir(join(dir, "frontend/assets"), { recursive: true });
    await cp("backend/migrations", join(dir, "backend/migrations"), {
      recursive: true,
    });
    await cp("backend/analytics-catalogue.json", join(dir, "backend/analytics-catalogue.json"));
    await writeFile(join(dir, "frontend/index.html"), "test");
    await writeFile(join(dir, ".successful"), "verified");
    await writeFile(
      join(dir, "manifest.json"),
      JSON.stringify({
        schemaVersion: 2,
        releaseId,
        sourceSha: releaseId.slice(0, 40),
        ciRunId: String(index + 1),
        database,
      }),
    );
  }
  await symlink(
    join(root, "releases", ids[0]),
    join(root, "current"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const order = [];
  const hooks = {
    install: async () => {},
    restart: async () => {},
    verify: async () => {},
    prepareDatabase: async () => ({
      verified: true,
      sha256: "a".repeat(64),
      bytes: 1,
      schemaVersion: 5,
    }),
    rotateLegacyReleaseProbe: async () => {
      order.push("rotate");
      return { probeCredentialChanged: true };
    },
    verifyReleaseProbe: async () => {
      order.push("verify");
      return { ok: true };
    },
  };
  await deploy.activateRelease(config, ids[1], hooks);
  assert.deepEqual(order, ["rotate", "verify"]);
  assert.ok((await readlink(join(root, "current"))).endsWith(ids[1]));
});

test("failed post-activation probe rolls app back while keeping DB writes and logout after actual verified backup", async (t) => {
  const f = await createAuthFixture(t);
  const verifier = await createDatabaseFixture(t);
  const { createVerifiedBackup, runNativeTool } = await import("../backend/dist/db/backup.js");
  const { readSchemaStatus } = await import("../backend/dist/db/status.js");
  const root = await mkdtemp(join(tmpdir(), "bibi-auth-rollback-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = { root, site: join(root, "site"), environment: "staging" };
  await mkdir(config.site);
  await writeFile(join(config.site, ".htaccess"), "original");
  const database = await createDatabaseMetadata(resolve("backend"));
  const first = "a".repeat(40) + "-1",
    second = "b".repeat(40) + "-2";
  for (const id of [first, second]) {
    const dir = join(root, "releases", id);
    await mkdir(join(dir, "frontend/assets"), { recursive: true });
    await cp("backend/migrations", join(dir, "backend/migrations"), {
      recursive: true,
    });
    await cp("backend/analytics-catalogue.json", join(dir, "backend/analytics-catalogue.json"));
    await writeFile(join(dir, "frontend/index.html"), "test");
    await writeFile(
      join(dir, "manifest.json"),
      JSON.stringify({
        schemaVersion: 2,
        releaseId: id,
        sourceSha: id.slice(0, 40),
        ciRunId: id.slice(-1),
        database,
      }),
    );
  }
  const hooks = {
    install: async () => {},
    restart: async () => {},
    verify: async () => {},
    databaseStatus: () => readSchemaStatus(f.pool, resolve("backend/migrations")),
    prepareDatabase: async (_config, release) =>
      createVerifiedBackup({
        pool: f.pool,
        database: f.dbConfig,
        verifyDatabase: verifier.config.database,
        directory: join(root, "backups"),
        releaseId: release.manifest.releaseId,
        flavor: process.env.BIBI_TEST_DB_FLAVOR || "mariadb",
        runTool: (kind, args, io) => bridge(kind, args, io, runNativeTool),
      }),
    verifyReleaseProbe: async () => ({ ok: true }),
  };
  await deploy.activateRelease(config, first, hooks);
  const grant = await f.auth.login({
    username: "user01",
    password: f.secrets.userPassword,
  });
  await assert.rejects(
    deploy.activateRelease(config, second, {
      ...hooks,
      verifyReleaseProbe: async (_c, release) => {
        if (release.manifest.releaseId !== second) return { ok: true };
        await f.pool.execute(
          "UPDATE users SET display_name='Saved after backup' WHERE username='user01'",
        );
        await f.auth.logout(grant.refreshToken);
        throw new Error("release probe rejected");
      },
    }),
    /release probe rejected; previous release restored/,
  );
  assert.ok((await readlink(join(root, "current"))).endsWith(first));
  const [[user]] = await f.pool.query("SELECT display_name FROM users WHERE username='user01'");
  assert.equal(user.display_name, "Saved after backup");
  await assert.rejects(f.auth.refresh(grant.refreshToken));
  const [[audits]] = await f.pool.query(
    "SELECT COUNT(*) n FROM audit_logs WHERE action='auth.logout'",
  );
  assert.ok(audits.n >= 1);
  await assert.rejects(readFile(join(root, "releases", second, ".successful")), { code: "ENOENT" });
  const before = await readlink(join(root, "current"));
  await assert.rejects(
    deploy.rollbackRelease(config, first, {
      ...hooks,
      databaseStatus: async () => ({
        version: database.compatibleMax + 1,
        state: "complete",
      }),
    }),
    /Incompatible database schema/,
  );
  assert.equal(await readlink(join(root, "current")), before);
});
