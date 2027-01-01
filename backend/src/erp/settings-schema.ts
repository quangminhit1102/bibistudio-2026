import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Pool, RowDataPacket } from "mysql2/promise";

// Additive ERP9 extension. Old writers ignore this table on application rollback.
export async function installBusinessSettings(pool: Pool) {
  const sql = await readFile(
    resolve(__dirname, "../../erp-extensions/001_business_settings.sql"),
    "utf8",
  );
  if (
    createHash("sha256").update(sql).digest("hex") !==
    "315d3c819e19814bb69ede771d89a84177c844eb0c54e80ce52bb1f006221f19"
  )
    throw new Error("VAT migration checksum mismatch");
  const [existing] = await pool.query<RowDataPacket[]>(
    "SELECT ENGINE engine FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='erp_business_settings'",
  );
  if (!existing.length) await pool.query(sql);
  const [columns] = await pool.query<RowDataPacket[]>(
    "SELECT COLUMN_NAME name, COLUMN_TYPE kind, IS_NULLABLE nullable, COLUMN_KEY keyType, COLUMN_DEFAULT defaultValue FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='erp_business_settings' ORDER BY ORDINAL_POSITION",
  );
  const [revision, rate, actor, changed] = columns;
  if (
    (existing.length && existing[0].engine !== "InnoDB") ||
    columns.map((c) => c.name).join() !== "revision,vat_rate,actor_id,changed_at" ||
    columns.some((c) => c.nullable !== "NO") ||
    !/^int(?:\(\d+\))? unsigned$/i.test(revision.kind) ||
    revision.keyType !== "PRI" ||
    !/^tinyint(?:\(\d+\))? unsigned$/i.test(rate.kind) ||
    actor.kind !== "varchar(64)" ||
    changed.kind !== "datetime(3)" ||
    !/^current_timestamp\(3\)$/i.test(changed.defaultValue)
  )
    throw new Error("Incompatible VAT settings schema");
}
