import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import type { PoolConnection, Pool, RowDataPacket } from "mysql2/promise";

// This interim backend must never treat a missing MFA table on v6 as a legacy account.
const expected = [
  "dce785eb8954e5d72d41751b9e570430bafbfbd49b7f2720c17fb812fe508414",
  "3ed339b68850960de92d45f18af2de1dc9c85b5b29bbe82d2838aa2fe9601f75",
  "8476fc03c503724450028540cde5b0384ffcc6bffc046fcd4df042308362b381",
  "5d52c68e930a2d5ed7be0852299402fbe97d2a4f4355e55265a8cf96a4d0bf77",
  "7e0449e504e44c4cbee86c804572d357c3e7df264002e9d0aa4e71398cf8123e",
  "ef8758a0218c6b15b015dd76d5fb7ac8e4e5f564d3335fc40407adae07020176",
];
export async function identityVersion(db: PoolConnection | Pool, lock = false) {
  const [rows] = await db.query<RowDataPacket[]>(
    "SELECT version,state,checksum FROM schema_migrations ORDER BY version" +
      (lock ? " LOCK IN SHARE MODE" : ""),
  );
  if (
    (rows.length !== 5 && rows.length !== 6) ||
    rows.some(
      (row, i) => row.version !== i + 1 || row.state !== "complete" || row.checksum !== expected[i],
    )
  )
    throw new Error("Unknown identity history");
  const [[tables]] = await db.query<RowDataPacket[]>(
    "SELECT COUNT(*) n FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='user_authenticators'",
  );
  if (Number(tables.n) !== rows.length - 5) throw new Error("Inconsistent MFA store");
  return rows.length;
}

// Only the separately packaged recovery release has this read-only SQL asset.
const proof = resolve(__dirname, "../../identity-bridge.sql");
export const identityBridge = existsSync(proof);
if (
  identityBridge &&
  createHash("sha256").update(readFileSync(proof)).digest("hex") !== expected[5]
)
  throw new Error("Invalid identity bridge proof");
