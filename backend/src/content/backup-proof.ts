import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { writeFile, readFile, lstat } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { createProfileBackup } from "../profile/backup";
import { createAvatarStore } from "../profile/avatar-store";
import {
  readContentMigrationAssets,
  verifyContentSchema,
  migrateContentAssets,
  ERP_009_SHA256,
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

export async function createContentBackup(options: Parameters<typeof createProfileBackup>[0]) {
  const before = await readContentDeploymentStatus(options.pool);
  if (before.state !== "complete" || ![8, 9].includes(before.installedVersion))
    throw new Error("A complete schema8 or schema9 is required before ERP backup");
  const identity = await databaseIdentity(options.pool);
  const revision = await dataRevision(options.pool, before.installedVersion);
  const receipt = await createProfileBackup(options);
  const after = await readContentDeploymentStatus(options.pool);
  if (
    JSON.stringify(before) !== JSON.stringify(after) ||
    revision !== (await dataRevision(options.pool, before.installedVersion))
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
    async persist() {
      if (persisted) return;
      const status = await readContentDeploymentStatus(options.pool);
      if (
        status.state !== "complete" ||
        status.installedVersion !== 9 ||
        identity !== (await databaseIdentity(options.pool))
      )
        throw new Error("Backup receipt persistence requires the same complete schema9 database");
      if (
        proof.dataRevision !== null &&
        proof.dataRevision !== (await dataRevision(options.pool, 9))
      )
        throw new Error("Stale ERP backup receipt");
      await verifyArtifacts(proof);
      await options.pool.execute(
        "INSERT INTO erp_backup_receipts(public_id,receipt_hash,database_identity,schema_version,backup_sha256,assets_sha256,restore_proof_hash,created_at,expires_at,evidence) VALUES(?,?,?,?,?,?,?,?,?,?)",
        [
          randomUUID(),
          receiptHash,
          identity,
          proof.schemaVersion,
          proof.backupSha256,
          proof.assetsSha256,
          proof.restoreProofHash,
          new Date(proof.createdAt),
          new Date(proof.expiresAt),
          evidence,
        ],
      );
      persisted = true;
    },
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
    const proof = await createContentBackup(backupOptions);
    await migrateContentAssets(pool, await readContentMigrationAssets(directory), capability);
    await proof.persist();
    const { persist: _persist, ...summary } = proof;
    contentBackup = summary;
  } else await migrateContentAssets(pool, await readContentMigrationAssets(directory), capability);
  return {
    ...(await readContentDeploymentStatus(pool, directory)),
    capability,
    erpWrites: capability.erpWrites,
    contentBackup,
  };
}
