import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { writeFile, readFile, lstat, open, realpath, rename } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import type { Pool, PoolConnection, RowDataPacket, ResultSetHeader } from "mysql2/promise";
import mysql from "mysql2/promise";
import { createProfileBackup } from "../profile/backup";
import { createAvatarStore } from "../profile/avatar-store";
import {
  readContentMigrationAssets,
  verifyContentSchema,
  migrateContentAssets,
  ERP_009_SHA256,
  assertErp009Preflight,
} from "./schema";
import { readContentCapability } from "./capability";

type Connection = Pool | PoolConnection;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const isoDate = (value: string | Date) =>
  value instanceof Date
    ? value.toISOString()
    : new Date(value.replace(" ", "T") + "Z").toISOString();
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item,
  );
const r0 = { requiredMin: 8, compatibleMax: 9, migrateTarget: 8, erpWrites: false } as const;

export async function readContentDeploymentStatus(
  connection: Connection,
  directory = resolve(__dirname, "../../content-migrations"),
) {
  return verifyContentSchema(connection, await readContentMigrationAssets(directory), r0);
}

async function databaseIdentity(connection: Connection): Promise<string> {
  const [[row]] = await connection.query<RowDataPacket[]>(
    "SELECT SHA2(CONCAT(@@hostname,':',@@port,':',DATABASE()),256) identity_hash",
  );
  return String(row.identity_hash);
}
async function dataRevision(connection: Connection, schemaVersion: number): Promise<string | null> {
  if (schemaVersion !== 9) return null;
  const [[row]] = await connection.query<RowDataPacket[]>(
    "SELECT CAST(data_revision AS CHAR) revision FROM erp_aggregate_control WHERE id=1 FOR UPDATE",
  );
  if (!row) throw new Error("Missing ERP revision control");
  return String(row.revision);
}

interface ContentBackupProof {
  version: 1;
  databaseIdentity: string;
  schemaVersion: number;
  migrationChecksums: Record<string, string>;
  erp009: string;
  dataRevision: string | null;
  inventoryHash: string;
  backupSha256: string;
  assetsSha256: string;
  backupFile: string;
  manifestFile: string;
  restoreProofHash: string;
  releaseId: string;
  createdAt: string;
  expiresAt: string;
}

async function fileHash(path: string) {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error("Invalid private backup artifact");
  const digest = createHash("sha256");
  for await (const bytes of createReadStream(path)) digest.update(bytes);
  return digest.digest("hex");
}
async function verifyArtifacts(proof: ContentBackupProof) {
  if (
    !/^[a-f0-9]{64}$/.test(proof.inventoryHash) ||
    (await fileHash(proof.backupFile)) !== proof.backupSha256 ||
    (await fileHash(proof.manifestFile)) !== proof.assetsSha256
  )
    throw new Error("Backup artifact checksum mismatch");
  const manifest = JSON.parse(await readFile(proof.manifestFile, "utf8"));
  if (manifest.releaseId !== proof.releaseId || manifest.database.sha256 !== proof.backupSha256)
    throw new Error("Backup artifact identity mismatch");
  const snapshot = createAvatarStore({ root: resolve(dirname(proof.manifestFile), "assets") });
  for (const asset of manifest.assets) await snapshot.read(asset);
}

const allocationLineKeys = new Map([
  ["sale_movement_allocations", "sales_line_version_id"],
  ["receipt_movement_allocations", "receipt_line_version_id"],
  ["adjustment_movement_allocations", "adjustment_line_version_id"],
]);

async function allocationDigest(connection: Connection, table: string, line: string) {
  const digest = createHash("sha256");
  let cursor: [string, string] | null = null;
  for (;;) {
    const after: string = cursor
      ? `WHERE movement_id>? OR (movement_id=? AND \`${line}\`>CAST(? AS UNSIGNED))`
      : "";
    const params: string[] = cursor ? [cursor[0], cursor[0], cursor[1]] : [];
    const [rows]: [RowDataPacket[], unknown] = await connection.execute<RowDataPacket[]>(
      `SELECT * FROM \`${table}\` ${after} ORDER BY movement_id,\`${line}\` LIMIT 500`,
      params,
    );
    for (const row of rows) digest.update(canonical(row) + "\n");
    if (rows.length < 500) return digest.digest("hex");
    const last: RowDataPacket = rows[rows.length - 1];
    cursor = [last.movement_id, String(last[line])];
  }
}

async function inventory(connection: Connection) {
  const [tables] = await connection.query<RowDataPacket[]>(
    "SELECT TABLE_NAME name,TABLE_TYPE kind,ENGINE engine FROM information_schema.tables WHERE TABLE_SCHEMA=DATABASE() ORDER BY TABLE_NAME",
  );
  const result = [];
  for (const table of tables) {
    if (
      !/^[a-zA-Z0-9_]{1,64}$/.test(table.name) ||
      table.kind !== "BASE TABLE" ||
      table.engine !== "InnoDB"
    )
      throw new Error("Unsupported source inventory");
    const [[ddl]] = await connection.query<RowDataPacket[]>(`SHOW CREATE TABLE \`${table.name}\``);
    const line = allocationLineKeys.get(table.name);
    let checksum: string;
    if (line) {
      // MariaDB EXTENDED hashes storage record bytes; restored allocation rows can be logically identical with different checksums.
      checksum = await allocationDigest(connection, table.name, line);
    } else {
      const [[row]] = await connection.query<RowDataPacket[]>(
        `CHECKSUM TABLE \`${table.name}\` EXTENDED`,
      );
      if (row.Checksum === null || row.Checksum === undefined)
        throw new Error("Source table checksum unavailable");
      checksum = String(row.Checksum);
    }
    result.push({
      name: table.name,
      ddl: hash(
        String(ddl["Create Table"]).replace(/(\n\) ENGINE=\w+) AUTO_INCREMENT=\d+(?=\s|$)/, "$1"),
      ),
      checksum,
    });
  }
  return hash(canonical(result));
}

async function releaseUpgradeConnection(connection: PoolConnection) {
  try {
    const [[lock]] = await connection.query<RowDataPacket[]>(
      "SELECT RELEASE_LOCK(CONCAT('bibi-content-migrate:',LEFT(SHA2(DATABASE(),256),32))) released",
    );
    if (lock.released === 1 || lock.released === "1") {
      connection.release();
      return;
    }
  } catch {
    // An uncertain named lock must never return to the pool.
  }
  connection.destroy();
}

export async function createContentBackup(options: Parameters<typeof createProfileBackup>[0]) {
  const source = mysql.createPool({
    ...options.database,
    connectionLimit: 3,
    timezone: "Z",
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
  });
  try {
    if ((await databaseIdentity(source)) !== (await databaseIdentity(options.pool)))
      throw new Error("Backup source database identity mismatch");
    return await createBoundContentBackup({ ...options, pool: source }, options.pool);
  } finally {
    await source.end();
  }
}

async function createBoundContentBackup(
  options: Parameters<typeof createProfileBackup>[0],
  persistPool: Pool,
) {
  const before = await readContentDeploymentStatus(options.pool);
  if (before.state !== "complete" || ![8, 9].includes(before.installedVersion))
    throw new Error("A complete schema8 or schema9 is required before ERP backup");
  const identity = await databaseIdentity(options.pool);
  const revision = await dataRevision(options.pool, before.installedVersion);
  const sourceInventory = await inventory(options.pool);
  let restoredVerified = false;
  const receipt = await createProfileBackup({
    ...options,
    verifyRestored: async (connection, database) => {
      const restored = mysql.createPool({
        ...options.database,
        database,
        connectionLimit: 2,
        timezone: "Z",
        dateStrings: true,
        supportBigNumbers: true,
        bigNumberStrings: true,
      });
      try {
        const status = await readContentDeploymentStatus(restored);
        if (
          canonical(status) !== canonical(before) ||
          (await inventory(restored)) !== sourceInventory ||
          (await dataRevision(restored, before.installedVersion)) !== revision
        )
          throw new Error("Restored ERP source schema inventory checksum or revision mismatch");
        await options.verifyRestored?.(connection, database);
        restoredVerified = true;
      } finally {
        await restored.end();
      }
    },
  });
  const after = await readContentDeploymentStatus(options.pool);
  if (
    JSON.stringify(before) !== JSON.stringify(after) ||
    revision !== (await dataRevision(options.pool, before.installedVersion)) ||
    !restoredVerified ||
    sourceInventory !== (await inventory(options.pool))
  )
    throw new Error("ERP schema/data changed during backup; retry in maintenance");
  const now = new Date();
  const proof: ContentBackupProof = Object.freeze({
    version: 1,
    databaseIdentity: identity,
    schemaVersion: before.installedVersion,
    migrationChecksums: before.migrationChecksums,
    erp009: ERP_009_SHA256,
    dataRevision: revision,
    inventoryHash: sourceInventory,
    backupSha256: receipt.sha256,
    assetsSha256: receipt.manifestSha256,
    backupFile: receipt.path,
    manifestFile: receipt.manifestPath,
    releaseId: options.releaseId,
    restoreProofHash: hash(
      JSON.stringify({
        verified: receipt.verified,
        tableCount: receipt.tableCount,
        sha256: receipt.sha256,
        assets: receipt.manifestSha256,
      }),
    ),
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 3600000).toISOString(),
  });
  const evidence = canonical(proof);
  const receiptHash = hash(evidence);
  await writeFile(receipt.manifestPath + ".content-proof.json", evidence + "\n", {
    flag: "wx",
    mode: 0o600,
    flush: true,
  });
  let persisted = false;
  return {
    receiptHash,
    schemaVersion: proof.schemaVersion,
    verified: receipt.verified,
    profiles: receipt.profiles,
    sha256: receipt.sha256,
    bytes: receipt.bytes,
    manifestSha256: receipt.manifestSha256,
    async prepareUpgrade({ replaceUnstartedEvidence = false } = {}) {
      if (proof.schemaVersion !== 8) throw new Error("Schema8 migration backup required");
      const connection = await persistPool.getConnection();
      try {
        const [[lock]] = await connection.query<RowDataPacket[]>(
          "SELECT GET_LOCK(CONCAT('bibi-content-migrate:',LEFT(SHA2(DATABASE(),256),32)),10) acquired",
        );
        if (lock.acquired !== 1 && lock.acquired !== "1")
          throw new Error("Content migration backup lock unavailable");
        const status = await readContentDeploymentStatus(connection);
        if (
          status.state !== "complete" ||
          status.installedVersion !== 8 ||
          (await inventory(connection)) !== proof.inventoryHash
        )
          throw new Error("Source8 changed before durable migration backup evidence");
        await assertErp009Preflight(connection);
        const [[previous]] = await connection.query<RowDataPacket[]>(
          "SELECT JSON_UNQUOTE(JSON_EXTRACT(ddl_hashes,'$.erp_upgrade_backup')) proof_hash FROM content_schema_migrations WHERE version=8 AND state='complete'",
        );
        if (!previous || (previous.proof_hash !== null && !replaceUnstartedEvidence))
          throw new Error("Existing or invalid pre-DDL backup evidence; inspect explicitly");
        const marker = resolve(options.directory, `erp-upgrade-${identity}.json`);
        if (replaceUnstartedEvidence) {
          const tables = await readContentMigrationAssets(
            resolve(__dirname, "../../content-migrations"),
          );
          const targets = tables
            .find((asset) => asset.version === 9)!
            .steps.filter((step) => step.create)
            .map((step) => step.target);
          const [[started]] = await connection.query<RowDataPacket[]>(
            "SELECT (SELECT COUNT(*) FROM content_schema_migrations WHERE version>=9)+(SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN (" +
              targets.map(() => "?").join(",") +
              ")) n",
            targets,
          );
          if (String(started.n) !== "0")
            throw new Error("ERP009 already started; cannot replace migration evidence");
          try {
            const info = await lstat(marker);
            if (!info.isFile() || info.isSymbolicLink())
              throw new Error("Invalid migration evidence path");
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          }
          const temporary = marker + "." + randomUUID();
          await writeFile(temporary, evidence + "\n", { flag: "wx", mode: 0o600, flush: true });
          await rename(temporary, marker);
        } else await writeFile(marker, evidence + "\n", { flag: "wx", mode: 0o600, flush: true });
        if (process.platform !== "win32") {
          const directory = await open(options.directory, "r");
          try {
            await directory.sync();
          } finally {
            await directory.close();
          }
        }
        const [updated] = await connection.execute<ResultSetHeader>(
          "UPDATE content_schema_migrations SET ddl_hashes=JSON_SET(ddl_hashes,'$.erp_upgrade_backup',?) WHERE version=8 AND state='complete' AND JSON_UNQUOTE(JSON_EXTRACT(ddl_hashes,'$.erp_upgrade_backup')) <=> ?",
          [receiptHash, previous.proof_hash],
        );
        if (updated.affectedRows !== 1)
          throw new Error("Pre-DDL backup evidence changed; inspect explicitly");
      } finally {
        await releaseUpgradeConnection(connection);
      }
    },
    async persist() {
      if (persisted) return;
      await persistProof(persistPool, proof);
      persisted = true;
    },
  };
}

async function persistProof(pool: Pool, proof: ContentBackupProof) {
  const status = await readContentDeploymentStatus(pool);
  if (
    status.state !== "complete" ||
    status.installedVersion !== 9 ||
    proof.databaseIdentity !== (await databaseIdentity(pool))
  )
    throw new Error("Backup receipt persistence requires the same complete schema9 database");
  if (proof.dataRevision !== null && proof.dataRevision !== (await dataRevision(pool, 9)))
    throw new Error("Stale ERP backup receipt");
  await verifyArtifacts(proof);
  const evidence = canonical(proof),
    receiptHash = hash(evidence);
  const [existing] = await pool.execute<RowDataPacket[]>(
    "SELECT * FROM erp_backup_receipts WHERE receipt_hash=?",
    [receiptHash],
  );
  if (existing.length) {
    const row = existing[0];
    if (
      canonical(typeof row.evidence === "string" ? JSON.parse(row.evidence) : row.evidence) !==
        evidence ||
      row.database_identity !== proof.databaseIdentity ||
      row.schema_version !== proof.schemaVersion ||
      row.backup_sha256 !== proof.backupSha256 ||
      row.assets_sha256 !== proof.assetsSha256 ||
      row.restore_proof_hash !== proof.restoreProofHash ||
      isoDate(row.created_at) !== proof.createdAt ||
      isoDate(row.expires_at) !== proof.expiresAt
    )
      throw new Error("Invalid persisted migration backup evidence");
    return;
  }
  await pool.execute(
    "INSERT INTO erp_backup_receipts(public_id,receipt_hash,database_identity,schema_version,backup_sha256,assets_sha256,restore_proof_hash,created_at,expires_at,evidence) VALUES(?,?,?,?,?,?,?,?,?,?)",
    [
      randomUUID(),
      receiptHash,
      proof.databaseIdentity,
      proof.schemaVersion,
      proof.backupSha256,
      proof.assetsSha256,
      proof.restoreProofHash,
      new Date(proof.createdAt),
      new Date(proof.expiresAt),
      evidence,
    ],
  );
}

async function recoverUpgradeProof(pool: Pool, options: Parameters<typeof createContentBackup>[0]) {
  const identity = await databaseIdentity(pool),
    directory = resolve(options.directory);
  const info = await lstat(directory);
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    (await realpath(directory)) !== directory ||
    (process.platform !== "win32" && ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()))
  )
    throw new Error("Invalid private migration evidence directory");
  const marker = resolve(directory, `erp-upgrade-${identity}.json`);
  await fileHash(marker);
  const proof = JSON.parse(await readFile(marker, "utf8")) as ContentBackupProof;
  const receiptHash = hash(canonical(proof));
  const [[record]] = await pool.query<RowDataPacket[]>(
    "SELECT JSON_UNQUOTE(JSON_EXTRACT(ddl_hashes,'$.erp_upgrade_backup')) proof_hash FROM content_schema_migrations WHERE version=8 AND state='complete'",
  );
  const assets = await readContentMigrationAssets(resolve(__dirname, "../../content-migrations"));
  const checksums = Object.fromEntries(
    assets.filter((asset) => asset.version <= 8).map((asset) => [asset.name, asset.checksum]),
  );
  if (
    record?.proof_hash !== receiptHash ||
    proof.version !== 1 ||
    proof.schemaVersion !== 8 ||
    proof.dataRevision !== null ||
    proof.databaseIdentity !== identity ||
    proof.erp009 !== ERP_009_SHA256 ||
    !/^[a-f0-9]{64}$/.test(proof.inventoryHash) ||
    canonical(proof.migrationChecksums) !== canonical(checksums)
  )
    throw new Error("Missing or invalid durable pre-DDL migration backup evidence");
  await persistProof(pool, proof);
  return {
    receiptHash,
    schemaVersion: 8,
    verified: true,
    profiles: true,
    sha256: proof.backupSha256,
    manifestSha256: proof.assetsSha256,
    bytes: (await lstat(proof.backupFile)).size,
  };
}

export async function verifyContentBackupReceipt(
  connection: Connection,
  receiptHash: string,
  { now = new Date() } = {},
) {
  if (!/^[a-f0-9]{64}$/.test(receiptHash)) throw new Error("Invalid ERP backup receipt");
  const revision = await dataRevision(connection, 9);
  const [rows] = await connection.execute<RowDataPacket[]>(
    "SELECT * FROM erp_backup_receipts WHERE receipt_hash=? FOR UPDATE",
    [receiptHash],
  );
  if (rows.length !== 1) throw new Error("Missing ERP backup receipt");
  const row = rows[0];
  const proof = (
    typeof row.evidence === "string" ? JSON.parse(row.evidence) : row.evidence
  ) as ContentBackupProof;
  if (
    hash(canonical(proof)) !== receiptHash ||
    proof.version !== 1 ||
    proof.schemaVersion !== 9 ||
    row.schema_version !== proof.schemaVersion ||
    proof.erp009 !== ERP_009_SHA256 ||
    proof.databaseIdentity !== (await databaseIdentity(connection)) ||
    row.database_identity !== proof.databaseIdentity ||
    row.backup_sha256 !== proof.backupSha256 ||
    row.assets_sha256 !== proof.assetsSha256 ||
    row.restore_proof_hash !== proof.restoreProofHash ||
    isoDate(row.created_at) !== proof.createdAt ||
    isoDate(row.expires_at) !== proof.expiresAt ||
    !(
      new Date(proof.createdAt).getTime() <= now.getTime() &&
      now.getTime() < new Date(proof.expiresAt).getTime()
    )
  )
    throw new Error("Invalid expired or foreign ERP backup receipt");
  const status = await readContentDeploymentStatus(connection);
  if (
    status.state !== "complete" ||
    status.installedVersion !== 9 ||
    canonical(status.migrationChecksums) !== canonical(proof.migrationChecksums) ||
    proof.dataRevision !== revision
  )
    throw new Error("Stale ERP backup receipt");
  await verifyArtifacts(proof);
  return { receiptHash, schemaVersion: proof.schemaVersion, dataRevision: proof.dataRevision };
}

export async function migrateContentForDeployment(
  pool: Pool,
  directory: string,
  backupOptions?: Parameters<typeof createContentBackup>[0],
  { replaceUnstartedEvidence = false } = {},
) {
  const capability = await readContentCapability(resolve(directory, ".."));
  const before = await readContentDeploymentStatus(pool, directory);
  let contentBackup;
  if (capability.erpWrites && before.installedVersion < 9) {
    if (
      before.state !== "complete" ||
      before.installedVersion !== 8 ||
      !backupOptions ||
      backupOptions.pool !== pool
    )
      throw new Error("Explicit ERP profile requires complete schema8 and paired verified backup");
    await assertErp009Preflight(pool);
    const proof = await createContentBackup(backupOptions);
    await proof.prepareUpgrade({ replaceUnstartedEvidence });
    await migrateContentAssets(pool, await readContentMigrationAssets(directory), capability);
    await proof.persist();
    const { persist: _persist, prepareUpgrade: _prepareUpgrade, ...summary } = proof;
    contentBackup = summary;
  } else if (capability.erpWrites) {
    if (
      before.state !== "complete" ||
      before.installedVersion !== 9 ||
      !backupOptions ||
      backupOptions.pool !== pool
    )
      throw new Error("Durable schema8 migration backup proof required before writer activation");
    contentBackup = await recoverUpgradeProof(pool, backupOptions);
  } else await migrateContentAssets(pool, await readContentMigrationAssets(directory), capability);
  return {
    ...(await readContentDeploymentStatus(pool, directory)),
    capability,
    erpWrites: capability.erpWrites,
    contentBackup,
  };
}
