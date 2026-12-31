import { readDbConfig } from "../../config";
import { readPrivateEnvironment } from "../../db/private-env";
import { createDbPool } from "../../db/pool";
import { migrateExcel } from "./schema";

async function main() {
  const env = readPrivateEnvironment(process.env.BIBI_PRIVATE_ENV_FILE);
  const db = readDbConfig(env);
  if (!/(^|_)test(_|$)/i.test(db.database) || !["localhost", "127.0.0.1", "::1"].includes(db.host))
    throw new Error("Local test database required");
  const pool = createDbPool(db);
  try {
    const c = await pool.getConnection();
    try {
      await migrateExcel(c);
    } finally {
      c.release();
    }
  } finally {
    await pool.end();
  }
}
main().catch(() => {
  console.error("Excel migration failed");
  process.exitCode = 1;
});
