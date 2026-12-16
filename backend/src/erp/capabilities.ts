import { randomUUID } from "node:crypto";
import type { Pool, RowDataPacket } from "mysql2/promise";
export async function probeErpDatabase(pool: Pool) {
  const c = await pool.getConnection(),
    unverified = [
      "privileges",
      "root",
      "performance_schema",
      "slow_query_log",
      "online_alter",
      "cron",
      "hosting_quota",
    ],
    name = "erp_probe_" + randomUUID().replaceAll("-", "");
  let checksEnforced = false,
    created = false;
  try {
    const [[v]] = await c.query<RowDataPacket[]>("SELECT VERSION() version");
    const version = String(v.version),
      engine = /mariadb/i.test(version) ? "mariadb" : /^8\./.test(version) ? "mysql" : "unknown";
    const [[base]] = await c.query<RowDataPacket[]>(
      "SELECT @@SESSION.sql_mode sqlMode,@@collation_database collation,@@max_allowed_packet maxPacket",
    );
    let isolation = "unknown",
      maxUserConnections: number | null = null;
    try {
      const [[r]] = await c.query<RowDataPacket[]>(
        engine === "mariadb"
          ? "SELECT @@SESSION.tx_isolation isolation"
          : "SELECT @@SESSION.transaction_isolation isolation",
      );
      isolation = String(r.isolation);
    } catch {
      unverified.push("isolation");
    }
    try {
      const [[r]] = await c.query<RowDataPacket[]>("SELECT @@max_user_connections value");
      maxUserConnections = Number(r.value);
      if (!maxUserConnections) unverified.push("connection_quota");
    } catch {
      unverified.push("max_user_connections");
    }
    try {
      await c.query(`CREATE TEMPORARY TABLE ${name}(n INT NOT NULL CHECK(n>0))`);
      created = true;
      await c.query(`INSERT INTO ${name}(n) VALUES(1)`);
      try {
        await c.query(`INSERT INTO ${name}(n) VALUES(-1)`);
      } catch (error) {
        const errno = (error as { errno?: number }).errno;
        checksEnforced =
          engine === "mariadb" ? errno === 4025 : engine === "mysql" && errno === 3819;
      }
    } catch {
      unverified.push("check_probe_privilege");
    }
    if (!checksEnforced) unverified.push("check_enforcement");
    if (engine === "unknown") unverified.push("engine");
    let skuSearchEligibility: "ready" | "inconsistent" | "unverified" = "unverified";
    try {
      const [conflicts] = await c.query<RowDataPacket[]>(
        "SELECT 1 FROM sales_items WHERE active=1 AND (archived_at IS NOT NULL OR deleted_at IS NOT NULL) LIMIT 1",
      );
      skuSearchEligibility = conflicts.length ? "inconsistent" : "ready";
    } catch {
      unverified.push("sku_search_eligibility");
    }
    return {
      engine,
      version,
      checksEnforced,
      collation: String(base.collation),
      maxPacket: Number(base.maxPacket),
      maxUserConnections,
      isolation,
      sqlMode: String(base.sqlMode),
      skuSearchEligibility,
      unverified,
    };
  } finally {
    let reusable = true;
    try {
      if (created) await c.query(`DROP TEMPORARY TABLE ${name}`);
    } catch {
      unverified.push("temporary_cleanup");
      reusable = false;
    }
    if (reusable) c.release();
    else c.destroy();
  }
}
