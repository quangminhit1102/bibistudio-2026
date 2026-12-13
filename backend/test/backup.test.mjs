import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
  unlink,
  mkdir,
  cp,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { createAuthFixture } from "./helpers/auth.mjs";
import { createDatabaseFixture } from "./helpers/database.mjs";
import { bridge } from "./helpers/native-backup.mjs";
import { createErpFixture } from "./helpers/erp.mjs";
import { serve } from "./helpers/http.mjs";

test("paired profile backup accepts exact string lock success and releases on failed work", async () => {
  const { withProfileAssetLock } = await import("../dist/profile/backup.js");
  for (const acquired of [1, "1", 0, "0", null, "01", true]) {
    let released = 0,
      returned = 0;
    const c = {
      query: async (sql) => {
        if (sql.includes("RELEASE_LOCK")) {
          released++;
          return [[{ released: "1" }]];
        }
        return [[{ acquired }]];
      },
      release: () => returned++,
    };
    await assert.rejects(
      withProfileAssetLock({ getConnection: async () => c }, async () => {
        throw new Error("failed work");
      }),
      acquired === 1 || acquired === "1" ? /failed work/ : /unavailable/,
    );
    assert.equal(released, acquired === 1 || acquired === "1" ? 1 : 0);
    assert.equal(returned, 1);
  }
});

test("verified database backup accepts string lock success and releases on failed dump", async (t) => {
  const { omitInheritedColumnCollations } = await import("../dist/db/ddl.js");
  const ddl =
    "CREATE TABLE `fixture` (\n  `name` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL,\n  `override` text CHARACTER SET utf8mb4 COLLATE utf8mb4_bin,\n  `explicit_same` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,\n  `kind` enum('one','two') COLLATE utf8mb4_unicode_ci\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci";
  const normalized = omitInheritedColumnCollations(ddl);
  assert.equal(
    normalized,
    ddl
      .replace("varchar(100) COLLATE utf8mb4_unicode_ci", "varchar(100)")
      .replace("enum('one','two') COLLATE utf8mb4_unicode_ci", "enum('one','two')"),
  );
  assert.equal(omitInheritedColumnCollations(normalized), normalized);
  assert.ok(
    normalized.includes(
      "`explicit_same` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci",
    ),
  );
  const data = "INSERT INTO fixture VALUES ('CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');";
  assert.equal(omitInheritedColumnCollations(data), data);
  const otherDefault = ddl.replace(
    "DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
    "DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin",
  );
  assert.ok(
    omitInheritedColumnCollations(otherDefault).includes(
      "`name` varchar(100) COLLATE utf8mb4_unicode_ci",
    ),
  );
  const { createVerifiedBackup } = await import("../dist/db/backup.js");
  const directory = await mkdtemp(join(tmpdir(), "string-backup-lock-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let released = 0,
    returned = 0;
  const c = {
    execute: async (sql) => {
      if (sql.includes("GET_LOCK")) return [[{ acquired: "1" }]];
      if (sql.includes("RELEASE_LOCK")) {
        released++;
        return [[{ released: "1" }]];
      }
      if (sql.includes("COUNT(*)")) return [[{ n: 0 }]];
      if (sql.includes("schemata")) return [[{ schema_name: "bibi_test_0123456789abcdef" }]];
      return [[]];
    },
    release: () => returned++,
  };
  await assert.rejects(
    createVerifiedBackup({
      pool: { getConnection: async () => c },
      database: {
        host: "127.0.0.1",
        port: 3306,
        user: "fixture",
        password: "local-fixture",
        database: "bibi_test_123456789abcdef0",
      },
      verifyDatabase: "bibi_test_0123456789abcdef",
      directory,
      releaseId: "a".repeat(40) + "-1",
      flavor: "mariadb",
      runTool: async () => {
        throw new Error("failed dump");
      },
    }),
    /failed dump/,
  );
  assert.equal(released, 1);
  assert.equal(returned, 1);
});

test("ERP backup proof is restore-verified persisted database-bound expiring and connection-aware", async (t) => {
  const f = await createErpFixture(t, { erp: false, content: false });
  const verifier = await createDatabaseFixture(t);
  const directory = await mkdtemp(join(tmpdir(), "bibi-erp-backup-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const assets = join(directory, "profile-assets");
  await mkdir(assets, { mode: 0o700 });
  const { createDbPool } = await import("../dist/db/pool.js");
  const { migrateProfiles } = await import("../dist/profile/schema.js");
  const legacy = createDbPool(f.dbConfig);
  try {
    await migrateProfiles(legacy, resolve("backend/profile-migrations"));
  } finally {
    await legacy.end();
  }
  await mkdir(join(directory, "private"), { mode: 0o700 });
  const file = join(directory, "private/maintenance.env");
  await writeFile(
    file,
    Object.entries({
      DB_HOST: f.dbConfig.host,
      DB_PORT: String(f.dbConfig.port),
      DB_USER: f.dbConfig.user,
      DB_PASSWORD: f.dbConfig.password,
      DB_NAME: f.dbConfig.database,
    })
      .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
      .join("\n"),
    { mode: 0o600 },
  );
  const cli = async (command) =>
    JSON.parse(
      (
        await promisify(execFile)(
          process.execPath,
          [resolve("backend/dist/content/cli.js"), command],
          { env: { ...process.env, NODE_ENV: "production", BIBI_PRIVATE_ENV_FILE: file } },
        )
      ).stdout,
    );
  const builtR0 = await cli("migrate");
  assert.equal(builtR0.installedVersion, 8);
  assert.equal(builtR0.erpWrites, false);
  const backend = join(directory, "artifact");
  const migrations = join(backend, "content-migrations");
  await cp("backend/content-migrations", migrations, { recursive: true });
  const { writeContentProfile } = await import("../../scripts/build.mjs");
  await writeContentProfile(backend, "r0");
  const { createContentBackup, verifyContentBackupReceipt, migrateContentForDeployment } =
    await import("../dist/content/backup-proof.js");
  const afterR0 = await migrateContentForDeployment(f.pool, migrations);
  assert.equal(afterR0.installedVersion, 8);
  assert.equal(afterR0.erpWrites, false);
  const sql009 = await readFile(join(migrations, "009_erp_foundation.sql"));
  await writeFile(
    join(migrations, "009_erp_foundation.sql"),
    Buffer.concat([sql009, Buffer.from("\n")]),
  );
  await assert.rejects(migrateContentForDeployment(f.pool, migrations));
  await writeFile(join(migrations, "009_erp_foundation.sql"), sql009);
  await writeContentProfile(backend, "erp9");
  await assert.rejects(migrateContentForDeployment(f.pool, migrations), /backup/);
  const { runNativeTool } = await import("../dist/db/backup.js");
  const options = {
    pool: f.pool,
    database: f.dbConfig,
    verifyDatabase: verifier.config.database,
    directory,
    assetDirectory: assets,
    releaseId: "d".repeat(40) + "-4",
    flavor: process.env.BIBI_TEST_DB_FLAVOR || "mariadb",
    runTool: (kind, args, io) => bridge(kind, args, io, runNativeTool),
  };
  await assert.rejects(
    migrateContentForDeployment(f.pool, migrations, {
      ...options,
      runTool: async () => {
        throw new Error("failed dump");
      },
    }),
    /failed dump/,
  );
  assert.equal(
    await f.scalar("SELECT COUNT(*) FROM content_schema_migrations WHERE version=9"),
    "0",
  );
  const foreign = await createDatabaseFixture(t);
  let foreignDumps = 0;
  await assert.rejects(
    createContentBackup({
      ...options,
      database: foreign.config,
      runTool: async (...args) => {
        foreignDumps++;
        return options.runTool(...args);
      },
    }),
    /source|identity|database/i,
  );
  assert.equal(foreignDumps, 0);
  const vatCustomer = "00000000-0000-4000-8000-000000000099";
  await f.pool.execute(
    "INSERT INTO customers(id,name,kind,vat_rate,created_at,updated_at) VALUES(?,'VAT retry','individual',10,NOW(3),NOW(3))",
    [vatCustomer],
  );
  const orphanMovement = "00000000-0000-4000-8000-000000000098";
  await f.pool.execute(
    "INSERT INTO stock_movements(id,product_id,product_name,delta,stock_before,stock_after,reason,source,created_at) VALUES(?,'missing','orphan',1,0,1,'test','manual',NOW(3))",
    [orphanMovement],
  );
  await assert.rejects(migrateContentForDeployment(f.pool, migrations, options), /orphan/);
  assert.equal(
    (await readdir(directory)).some((name) => name.startsWith("erp-upgrade-")),
    false,
  );
  assert.equal(
    await f.scalar("SELECT COUNT(*) FROM content_schema_migrations WHERE version=9"),
    "0",
  );
  await f.pool.execute("DELETE FROM stock_movements WHERE id=?", [orphanMovement]);
  const staleProof = await createContentBackup(options);
  await staleProof.prepareUpgrade();
  await f.pool.execute("UPDATE customers SET name='VAT corrected' WHERE id=?", [vatCustomer]);
  await assert.rejects(
    migrateContentForDeployment(f.pool, migrations, options),
    /existing|evidence/i,
  );
  let discarded = 0;
  const uncertainPool = {
    query: f.pool.query.bind(f.pool),
    execute: f.pool.execute.bind(f.pool),
    getConnection: async () => {
      const c = await f.pool.getConnection();
      const query = c.query.bind(c);
      const destroy = c.destroy.bind(c);
      c.query = (sql, ...args) =>
        sql.includes("RELEASE_LOCK") ? Promise.resolve([[{ released: 0 }]]) : query(sql, ...args);
      c.destroy = () => {
        discarded++;
        destroy();
      };
      return c;
    },
  };
  const uncertainProof = await createContentBackup({ ...options, pool: uncertainPool });
  await assert.rejects(uncertainProof.prepareUpgrade(), /Existing or invalid pre-DDL/);
  assert.equal(discarded, 1);
  const failedReceiptPool = {
    query: f.pool.query.bind(f.pool),
    getConnection: f.pool.getConnection.bind(f.pool),
    execute: async (sql, params) => {
      if (sql.startsWith("INSERT INTO erp_backup_receipts"))
        throw new Error("forced receipt persistence failure");
      return f.pool.execute(sql, params);
    },
  };
  await assert.rejects(
    migrateContentForDeployment(
      failedReceiptPool,
      migrations,
      { ...options, pool: failedReceiptPool },
      { replaceUnstartedEvidence: true },
    ),
    /forced receipt/,
  );
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_backup_receipts"), "0");
  await assert.rejects(migrateContentForDeployment(f.pool, migrations), /proof|backup|evidence/i);
  const marker = join(
    directory,
    (await readdir(directory)).find((name) => name.startsWith("erp-upgrade-")),
  );
  const savedEvidence = await readFile(marker, "utf8");
  await writeFile(
    marker,
    JSON.stringify({ ...JSON.parse(savedEvidence), inventoryHash: "a".repeat(64) }),
  );
  await assert.rejects(migrateContentForDeployment(f.pool, migrations, options), /evidence/i);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_backup_receipts"), "0");
  await writeFile(marker, savedEvidence);
  const afterExplicitUpgrade = await migrateContentForDeployment(f.pool, migrations, options);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_backup_receipts"), "1");
  const beforeUpgrade = afterExplicitUpgrade.contentBackup;
  assert.equal(beforeUpgrade.schemaVersion, 8);
  assert.equal(afterExplicitUpgrade.installedVersion, 9);
  await assert.rejects(verifyContentBackupReceipt(f.pool, beforeUpgrade.receiptHash));
  await f.seed("masters");
  await f.pool.query("UPDATE sales_items SET default_price='12345678901234.1234'");
  await f.pool.execute(
    "INSERT INTO stock_receipts(public_id,code,source) VALUES(?,'backup-cycle',0)",
    ["00000000-0000-4000-8000-000000000004"],
  );
  await f.pool.query(
    'INSERT INTO receipt_versions(public_id,receipt_id,revision,status,occurred_at,field_provenance,reason) VALUES(\'00000000-0000-4000-8000-000000000005\',1,1,0,NOW(3),\'{"barcode":"00123","vat":"0.08"}\',\'backup\')',
  );
  await f.pool.query("UPDATE stock_receipts SET current_version_id=1 WHERE id=1");
  let restoredErpDigestsMatch = false;
  const proof = await createContentBackup({
    ...options,
    verifyRestored: async (c, db) => {
      const [[row]] = await c.query(`SELECT default_price FROM \`${db}\`.sales_items WHERE id=1`);
      assert.equal(row.default_price, "12345678901234.1234");
      const [[version]] = await c.query(
        `SELECT field_provenance FROM \`${db}\`.receipt_versions WHERE id=1`,
      );
      assert.deepEqual(
        typeof version.field_provenance === "string"
          ? JSON.parse(version.field_provenance)
          : version.field_provenance,
        { barcode: "00123", vat: "0.08" },
      );
      const [[cycle]] = await c.query(
        `SELECT r.id FROM \`${db}\`.stock_receipts r JOIN \`${db}\`.receipt_versions v ON v.id=r.current_version_id AND v.receipt_id=r.id WHERE r.id=1`,
      );
      assert.equal(String(cycle.id), "1");
      const [[stock]] = await c.query(
        `SELECT on_hand FROM \`${db}\`.erp_stock_balances WHERE generation_id=1 AND sales_item_id=1`,
      );
      assert.equal(stock.on_hand, "10.0000");
      restoredErpDigestsMatch = true;
    },
  });
  assert.equal(restoredErpDigestsMatch, true);
  await proof.persist();
  await proof.persist();
  await assert.rejects(verifyContentBackupReceipt(f.pool, "a".repeat(64)));
  const verified = await verifyContentBackupReceipt(f.pool, proof.receiptHash);
  assert.equal(verified.schemaVersion, 9);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_backup_receipts"), "2");
  const erpBefore = await f.counts();
  await writeContentProfile(backend, "r0");
  assert.equal((await migrateContentForDeployment(f.pool, migrations)).erpWrites, false);
  const rollbackR0 = await cli("status");
  assert.equal(rollbackR0.installedVersion, 9);
  assert.equal(rollbackR0.ready, true);
  assert.equal(rollbackR0.erpWrites, false);
  const { seedContentWithReport } = await import("../dist/content/seed.js");
  await seedContentWithReport(
    f.pool,
    JSON.parse(await readFile("backend/content-seed.json", "utf8")),
  );
  const erpAfter = await f.counts();
  for (const name of f.assets[8].steps
    .filter((step) => step.sql.startsWith("CREATE TABLE"))
    .map((step) => step.target))
    assert.equal(erpAfter[name], erpBefore[name]);
  const c = await f.pool.getConnection();
  try {
    await c.beginTransaction();
    await verifyContentBackupReceipt(c, proof.receiptHash);
    await c.rollback();
  } finally {
    c.release();
  }
  await assert.rejects(verifyContentBackupReceipt(verifier.pool, proof.receiptHash));
  await assert.rejects(
    verifyContentBackupReceipt(f.pool, proof.receiptHash, { now: new Date(Date.now() + 86400000) }),
  );
  await f.pool.query("UPDATE erp_aggregate_control SET data_revision=data_revision+1 WHERE id=1");
  await assert.rejects(verifyContentBackupReceipt(f.pool, proof.receiptHash), /stale/i);
  await f.pool.query("UPDATE erp_aggregate_control SET data_revision=data_revision-1 WHERE id=1");
  const artifacts = await readdir(directory, { recursive: true });
  const evidenceFiles = artifacts.filter((path) => path.endsWith(".content-proof.json"));
  const evidence = (
    await Promise.all(
      evidenceFiles.map(async (path) => JSON.parse(await readFile(join(directory, path), "utf8"))),
    )
  ).find((proof) => proof.schemaVersion === 9);
  const dump = await readFile(evidence.backupFile);
  await writeFile(evidence.backupFile, "tampered dump");
  await assert.rejects(verifyContentBackupReceipt(f.pool, proof.receiptHash), /checksum/);
  await writeFile(evidence.backupFile, dump);
  await f.pool.execute(
    "UPDATE erp_backup_receipts SET backup_sha256=REPEAT('f',64) WHERE receipt_hash=?",
    [proof.receiptHash],
  );
  await assert.rejects(verifyContentBackupReceipt(f.pool, proof.receiptHash));
  assert.equal((await verifier.pool.query("SHOW TABLES"))[0].length, 0);
});
test("first deployment backs up and restore-verifies a completely empty application database", async (t) => {
  const source = await createDatabaseFixture(t);
  const verifier = await createDatabaseFixture(t);
  const directory = await mkdtemp(join(tmpdir(), "bibi-empty-backup-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { createVerifiedBackup, runNativeTool } = await import("../dist/db/backup.js");
  const receipt = await createVerifiedBackup({
    pool: source.pool,
    database: source.config,
    verifyDatabase: verifier.config.database,
    directory,
    releaseId: "c".repeat(40) + "-123",
    flavor: process.env.BIBI_TEST_DB_FLAVOR || "mariadb",
    runTool: (kind, args, io) => bridge(kind, args, io, runNativeTool),
  });
  assert.equal(receipt.verified, true);
  assert.equal(receipt.tableCount, 0);
  assert.equal((await source.pool.query("SHOW TABLES"))[0].length, 0);
  assert.equal((await verifier.pool.query("SHOW TABLES"))[0].length, 0);
});
test("real native backup restores inherited collations and preserves overrides data and newer source writes/revocations", async (t) => {
  const f = await createAuthFixture(t, { visitorControls: true, content: true });
  const checks = [
    ["profile/schema", "migrateProfiles", "profileSchemaStatus", "profile-migrations"],
    [
      "visitors/schema",
      "migrateVisitorHistory",
      "visitorHistorySchemaStatus",
      "visitor-migrations",
    ],
    [
      "visitors/context-schema",
      "migrateVisitorContext",
      "visitorContextSchemaStatus",
      "visitor-context-migrations",
    ],
    [
      "visitors/controls-schema",
      "migrateVisitorControls",
      "visitorControlsSchemaStatus",
      "visitor-controls-migrations",
    ],
    ["access-logs/schema", "migrateAccessLogs", "readAccessLogSchema", "access-log-migrations"],
    ["content/schema", "migrateContent", "contentSchemaStatus", "content-migrations"],
  ];
  for (const [file, migrate, , directory] of checks)
    await (await import(`../dist/${file}.js`))[migrate](f.pool, resolve("backend", directory));
  await f.pool.query(
    "CREATE TABLE backup_collations(id INT PRIMARY KEY, inherited VARCHAR(100), explicit_override VARCHAR(100) COLLATE utf8mb4_bin, note VARCHAR(255), explicit_same VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  );
  const [[sourceDefinition]] = await f.pool.query("SHOW CREATE TABLE backup_collations");
  const note = "CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci — Tiếng Việt";
  await f.pool.execute("INSERT INTO backup_collations VALUES(1,'Giấy','Đỏ',?,'Giống')", [note]);
  const verify = await createDatabaseFixture(t);
  const directory = await mkdtemp(join(tmpdir(), "bibi-backup-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { createVerifiedBackup, runNativeTool } = await import("../dist/db/backup.js");
  const grant = await f.auth.login({ username: "user01", password: f.secrets.userPassword });
  let changed = false;
  const receipt = await createVerifiedBackup({
    pool: f.pool,
    database: f.dbConfig,
    verifyDatabase: verify.config.database,
    directory,
    releaseId: "a".repeat(40) + "-123",
    flavor: process.env.BIBI_TEST_DB_FLAVOR || "mariadb",
    verifyRestored: async (connection, database) => {
      const [[restoredDefinition]] = await verify.pool.query("SHOW CREATE TABLE backup_collations");
      assert.equal(restoredDefinition["Create Table"], sourceDefinition["Create Table"]);
      for (const [file, , status, directory] of checks)
        assert.equal(
          (
            await (
              await import(`../dist/${file}.js`)
            )[status](verify.pool, resolve("backend", directory))
          ).state,
          "complete",
          file,
        );
      const { createApp } = await import("../dist/app.js");
      const base = await serve(
        t,
        createApp(
          { releaseId: "restored", sourceSha: "restored" },
          {
            db: verify.pool,
            config: f.config,
            clock: f.clock,
            profiles: {
              schemaDirectory: resolve("backend/profile-migrations"),
              assetDirectory: directory,
            },
            visitorHistory: { schemaDirectory: resolve("backend/visitor-migrations") },
            visitorContext: { schemaDirectory: resolve("backend/visitor-context-migrations") },
            visitorControls: { schemaDirectory: resolve("backend/visitor-controls-migrations") },
            content: { schemaDirectory: resolve("backend/content-migrations") },
          },
        ),
      );
      assert.equal((await fetch(base + "/api/ready")).status, 200);
      const [rows] = await connection.query(
        `SELECT inherited,explicit_override,note,explicit_same FROM \`${database}\`.backup_collations`,
      );
      assert.deepEqual(
        rows.map((row) => ({ ...row })),
        [{ inherited: "Giấy", explicit_override: "Đỏ", note, explicit_same: "Giống" }],
      );
      const [columns] = await connection.execute(
        "SELECT COLUMN_NAME name,COLLATION_NAME collation_name FROM information_schema.columns WHERE table_schema=? AND table_name='backup_collations' AND COLUMN_NAME IN ('inherited','explicit_override') ORDER BY COLUMN_NAME",
        [database],
      );
      assert.deepEqual(
        columns.map((row) => ({ ...row })),
        [
          { name: "explicit_override", collation_name: "utf8mb4_bin" },
          { name: "inherited", collation_name: "utf8mb4_unicode_ci" },
        ],
      );
    },
    runTool: async (kind, args, io) => {
      await bridge(kind, args, io, runNativeTool);
      if (kind === "dump" && args.at(-1) === f.dbConfig.database && !changed) {
        changed = true;
        await f.pool.query(
          "UPDATE users SET display_name='edited-after-backup' WHERE username='user01'",
        );
        await f.auth.logout(grant.refreshToken);
      }
    },
  });
  assert.equal(receipt.verified, true);
  const bytes = await readFile(receipt.path);
  if (process.env.BIBI_TEST_DB_FLAVOR === "mysql")
    assert.doesNotMatch(bytes.toString("utf8"), /^  `inherited`[^\n]*(?:CHARACTER SET|COLLATE)/m);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), receipt.sha256);
  assert.ok(receipt.bytes > 0);
  for (const secret of [f.dbConfig.password, f.secrets.userPassword, grant.refreshToken])
    assert.ok(!bytes.includes(Buffer.from(secret)));
  const [[user]] = await f.pool.query("SELECT display_name FROM users WHERE username='user01'");
  assert.equal(user.display_name, "edited-after-backup");
  const [[session]] = await f.pool.query("SELECT revoked_at FROM refresh_token_sessions");
  assert.ok(session.revoked_at);
  const [[remaining]] = await verify.pool.query(
    "SELECT COUNT(*) n FROM information_schema.tables WHERE table_schema=DATABASE()",
  );
  assert.equal(remaining.n, 0);
  assert.equal(
    (await readdir(directory)).some((name) => name.endsWith(".cnf")),
    false,
  );
  if (process.platform !== "win32") assert.equal((await stat(receipt.path)).mode & 0o777, 0o600);
});

test("native backup preserves real access-log fingerprints on an ascii_bin default database", async (t) => {
  const f = await createAuthFixture(t);
  await f.pool.query(
    `ALTER DATABASE \`${f.dbConfig.database}\` CHARACTER SET ascii COLLATE ascii_bin`,
  );
  const { migrateAccessLogs, readAccessLogSchema } = await import("../dist/access-logs/schema.js");
  const schemaDirectory = resolve("backend/access-log-migrations");
  await migrateAccessLogs(f.pool, schemaDirectory);
  assert.equal((await readAccessLogSchema(f.pool, schemaDirectory)).state, "complete");
  const verify = await createDatabaseFixture(t);
  const directory = await mkdtemp(join(tmpdir(), "bibi-ascii-backup-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { createVerifiedBackup, runNativeTool } = await import("../dist/db/backup.js");
  const receipt = await createVerifiedBackup({
    pool: f.pool,
    database: f.dbConfig,
    verifyDatabase: verify.config.database,
    directory,
    releaseId: "a".repeat(40) + "-124",
    flavor: process.env.BIBI_TEST_DB_FLAVOR || "mariadb",
    verifyRestored: async () =>
      assert.equal((await readAccessLogSchema(verify.pool, schemaDirectory)).state, "complete"),
    runTool: (kind, args, io) => bridge(kind, args, io, runNativeTool),
  });
  assert.equal(receipt.verified, true);
});

test("backup refuses production as restore target and refuses nonempty verification DB without mutation", async (t) => {
  const f = await createAuthFixture(t);
  const verify = await createDatabaseFixture(t);
  const directory = await mkdtemp(join(tmpdir(), "bibi-backup-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { createVerifiedBackup } = await import("../dist/db/backup.js");
  let calls = 0;
  const input = {
    pool: f.pool,
    database: f.dbConfig,
    verifyDatabase: f.dbConfig.database,
    directory,
    releaseId: "a".repeat(40) + "-123",
    flavor: process.env.BIBI_TEST_DB_FLAVOR || "mariadb",
    runTool: async () => {
      calls++;
    },
  };
  await assert.rejects(createVerifiedBackup(input), /verification|restore target/i);
  await verify.pool.query("CREATE TABLE sentinel(id INT PRIMARY KEY) ENGINE=InnoDB");
  await verify.pool.query("INSERT INTO sentinel VALUES(7)");
  await assert.rejects(
    createVerifiedBackup({ ...input, verifyDatabase: verify.config.database }),
    /empty/i,
  );
  assert.equal(calls, 0);
  const [[row]] = await verify.pool.query("SELECT id FROM sentinel");
  assert.equal(row.id, 7);
});
test("native restore failure stops verification, cleans partial verifier and retains private source backup", async (t) => {
  const f = await createAuthFixture(t),
    verify = await createDatabaseFixture(t);
  const directory = await mkdtemp(join(tmpdir(), "bibi-backup-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { createVerifiedBackup, runNativeTool } = await import("../dist/db/backup.js");
  await assert.rejects(
    createVerifiedBackup({
      pool: f.pool,
      database: f.dbConfig,
      verifyDatabase: verify.config.database,
      directory,
      releaseId: "b".repeat(40) + "-124",
      flavor: process.env.BIBI_TEST_DB_FLAVOR || "mariadb",
      runTool: async (kind, args, io) => {
        if (kind !== "restore") return bridge(kind, args, io, runNativeTool);
        const corrupt = io.inputFile + ".invalid";
        await writeFile(
          corrupt,
          Buffer.concat([
            await readFile(io.inputFile),
            Buffer.from("\nTHIS_IS_CONTROLLED_INVALID_SQL;\n"),
          ]),
          { mode: 0o600 },
        );
        try {
          await bridge(kind, args, { ...io, inputFile: corrupt }, runNativeTool);
        } finally {
          await unlink(corrupt);
        }
      },
    }),
    /backup\/restore client failed/,
  );
  const [[source]] = await f.pool.query("SELECT COUNT(*) n FROM users");
  assert.equal(source.n, 2);
  const [[remaining]] = await verify.pool.query(
    "SELECT COUNT(*) n FROM information_schema.tables WHERE table_schema=DATABASE()",
  );
  assert.equal(remaining.n, 0);
  const files = await readdir(directory);
  assert.equal(files.filter((name) => name.endsWith(".sql")).length, 1);
  assert.equal(
    files.some((name) => name.endsWith(".cnf")),
    false,
  );
});
