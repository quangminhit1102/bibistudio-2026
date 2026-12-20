import { createDbPool } from "../../dist/db/pool.js";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createAuthFixture } from "./auth.mjs";

export const erpCapability = {
  requiredMin: 9,
  compatibleMax: 9,
  migrateTarget: 9,
  erpWrites: true,
};

export async function createErpFixture(t, { erp = true, content = true } = {}) {
  const f = await createAuthFixture(t, { content, visitorHistory: false });
  const pool = createDbPool({
    ...f.dbConfig,
    connectionLimit: 5,
  });
  t.after(() => pool.end());
  const schema = await import("../../dist/content/schema.js");
  const assets = await schema.readContentMigrationAssets(
    fileURLToPath(new URL("../../content-migrations", import.meta.url)),
  );
  const migrate = (options = {}) =>
    schema.migrateContentAssets(pool, assets, erpCapability, options);
  if (erp) await migrate();
  const login = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
  const actor = await f.auth.authenticate(login.accessToken);
  const rows = async (sql, params = []) => (await pool.query(sql, params))[0];
  const scalar = async (sql, params = []) => String(Object.values((await rows(sql, params))[0])[0]);
  const ids = { customer: randomUUID(), sku: "1" };
  async function seed(name, source = "erp_native") {
    if (name !== "masters") throw new Error(`Unknown ERP fixture: ${name}`);
    await pool.execute(
      "INSERT INTO customers(id,code,name,kind,vat_enabled,code_provenance,created_at,updated_at) VALUES(?,?,'ERP customer','individual',1,?,NOW(3),NOW(3))",
      [ids.customer, `TEST-${ids.customer}`, source],
    );
    await pool.execute(
      "INSERT INTO sales_items(id,public_id,name,name_search,default_price,active) VALUES(?,?,'Sổ tay','so tay','19',1)",
      [ids.sku, randomUUID()],
    );
    await pool.execute(
      "INSERT INTO erp_report_keys(public_id,raw_identity,sales_item_id) VALUES(?,'fixture-sku',?)",
      [randomUUID(), ids.sku],
    );
    await pool.execute(
      "INSERT INTO erp_stock_balances(generation_id,sales_item_id,on_hand,data_revision) VALUES(1,?,'10',0)",
      [ids.sku],
    );
  }
  async function counts() {
    const tables = await rows(
      "SELECT TABLE_NAME name FROM information_schema.tables WHERE table_schema=DATABASE() ORDER BY TABLE_NAME",
    );
    const result = {};
    for (const { name } of tables)
      result[name] = Number(await scalar(`SELECT COUNT(*) FROM \`${name}\``));
    return result;
  }
  return {
    ...f,
    pool,
    actor,
    assets,
    schema,
    migrate,
    scalar,
    rows,
    counts,
    seed,
    ids,
    contentCapability: erpCapability,
  };
}
