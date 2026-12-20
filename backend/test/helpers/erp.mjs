import { createDbPool } from "../../dist/db/pool.js";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { serve } from "./http.mjs";
import { fileURLToPath, pathToFileURL } from "node:url";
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
  async function http({ erp = true, siteDir = "tests/fixtures/site-blank", marker } = {}) {
    // createApp reads its packaged capability. Never switch the checkout or another test to ERP9.
    const root = fileURLToPath(new URL("../../", import.meta.url));
    const dir = await mkdtemp(join(root, ".customer-http-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    for (const name of ["dist", "content-migrations"])
      await cp(join(root, name), join(dir, name), { recursive: true });
    const { writeContentProfile } = await import("../../../scripts/build.mjs");
    await writeContentProfile(dir, erp ? "erp9" : "r0", siteDir);
    if (marker === null) await rm(join(dir, "erp-module.json"), { force: true });
    else if (marker !== undefined) await writeFile(join(dir, "erp-module.json"), marker);
    const { createApp } = await import(pathToFileURL(join(dir, "dist/app.js")));
    const app = createApp(
      { releaseId: "test", sourceSha: "test" },
      {
        db: pool,
        clock: f.clock,
        config: f.config,
        content: { schemaDirectory: join(dir, "content-migrations") },
      },
    );
    const url = await serve(t, app);
    const client =
      (token) =>
      async (
        path,
        {
          body,
          rawBody,
          contentType = "application/json",
          binary = false,
          method = body ? "POST" : "GET",
          status = 200,
          origin = f.config.allowedOrigins[0],
        } = {},
      ) => {
        const response = await fetch(url + path, {
          method,
          headers: {
            Origin: origin,
            "Content-Type": contentType,
            "X-Bibi-Request": "1",
            ...(token && { Authorization: "Bearer " + token }),
          },
          body: rawBody ?? JSON.stringify(body),
        });
        if (path.startsWith("/api/erp/customers"))
          assert.match(response.headers.get("cache-control"), /private, no-store/);
        if (binary && response.ok) {
          assert.equal(response.status, status);
          assert.equal(
            response.headers.get("content-type"),
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          );
          return Buffer.from(await response.arrayBuffer());
        }
        const data = await response.json();
        if (status === null) return { status: response.status, data };
        assert.equal(
          response.status,
          status,
          method + " " + path.split("?")[0] + ": " + (data.error?.code ?? response.status),
        );
        return data;
      };
    const anonymous = client();
    async function login(username, password) {
      const grant = await anonymous("/api/auth/login", { body: { username, password } });
      assert.ok(grant.accessToken);
      return client(grant.accessToken);
    }
    return {
      anonymous,
      admin: await login("admin", f.secrets.masterPassword),
      user: await login("user01", f.secrets.userPassword),
    };
  }
  return {
    ...f,
    http,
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
