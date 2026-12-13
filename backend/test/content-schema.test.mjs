import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { readFile, cp, mkdtemp, rm, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { createDatabaseFixture } from "./helpers/database.mjs";
import { createAuthFixture } from "./helpers/auth.mjs";

const directory = resolve("backend/content-migrations");
const digest = (text) => createHash("sha256").update(text).digest("hex");

async function columnsOf(pool, table) {
  const [rows] = await pool.query(
    "SELECT COLUMN_NAME FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name=? ORDER BY ORDINAL_POSITION",
    [table],
  );
  return rows.map((r) => r.COLUMN_NAME);
}

/** Applies one migration file the way a release packaged with it recorded it. */
async function applyByHand(pool, version, name, targets) {
  const sql = await readFile(resolve(directory, name), "utf8");
  const statements = sql
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  const hashes = {};
  for (let i = 0; i < targets.length; i++) {
    await pool.query(statements[i]);
    const [[ddl]] = await pool.query(`SHOW CREATE TABLE \`${targets[i]}\``);
    hashes[targets[i]] = digest(String(ddl["Create Table"]));
  }
  await pool.query(
    "CREATE TABLE IF NOT EXISTS content_schema_migrations (version INT UNSIGNED PRIMARY KEY,checksum CHAR(64) NOT NULL,state VARCHAR(20) NOT NULL,completed_steps INT UNSIGNED NOT NULL DEFAULT 0,ddl_hashes JSON NOT NULL,applied_at DATETIME(3) NULL) ENGINE=InnoDB",
  );
  await pool.execute(
    "INSERT INTO content_schema_migrations(version,checksum,state,completed_steps,ddl_hashes,applied_at) VALUES(?,?,'complete',?,?,UTC_TIMESTAMP(3))",
    [version, digest(sql), targets.length, JSON.stringify(hashes)],
  );
}

test("content schema reports empty before migration and complete after migrateContent", async (t) => {
  const f = await createAuthFixture(t, { visitorHistory: false });
  const { contentSchemaStatus, migrateContent, assertContentReady } =
    await import("../dist/content/schema.js");
  const empty = await contentSchemaStatus(f.pool, directory);
  assert.equal(empty.state, "empty");
  assert.equal(empty.version, 8);
  assert.deepEqual(empty.migrationChecksums, {});
  await assert.rejects(assertContentReady(f.pool), { status: 503, code: "CONTENT_NOT_READY" });
  await migrateContent(f.pool, directory);
  await migrateContent(f.pool, directory);
  const complete = await contentSchemaStatus(f.pool, directory);
  assert.equal(complete.state, "complete");
  assert.equal(complete.version, 8);
  assert.match(complete.migrationChecksums["001_content.sql"], /^[a-f0-9]{64}$/);
  assert.match(complete.migrationChecksums["002_content_v9.sql"], /^[a-f0-9]{64}$/);
  await assert.doesNotReject(assertContentReady(f.pool));
  const [[media]] = await f.pool.query(
    "SELECT COUNT(*) n FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='media'",
  );
  assert.equal(media.n, 1);
  const [columns] = await f.pool.query(
    "SELECT COLUMN_NAME FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='products' AND COLUMN_NAME IN ('name_en','description_en','featured','sort_order','image_alt_en')",
  );
  assert.deepEqual(
    new Set(columns.map((c) => c.COLUMN_NAME)),
    new Set(["name_en", "description_en", "featured", "sort_order", "image_alt_en"]),
  );
  const [postColumns] = await f.pool.query(
    "SELECT COLUMN_NAME FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='posts' AND COLUMN_NAME IN ('read_time','cover_image_id')",
  );
  assert.deepEqual(
    new Set(postColumns.map((c) => c.COLUMN_NAME)),
    new Set(["read_time", "cover_image_id"]),
  );
  assert.match(complete.migrationChecksums["003_content_catalogue.sql"], /^[a-f0-9]{64}$/);
  assert.match(complete.migrationChecksums["004_customers_inventory.sql"], /^[a-f0-9]{64}$/);
  assert.deepEqual((await columnsOf(f.pool, "customers")).slice(-2), ["representative", "extra"]);
  assert.deepEqual(await columnsOf(f.pool, "stock_movements"), [
    "id", "product_id", "product_name", "delta", "stock_before", "stock_after",
    "reason", "source", "actor_id", "actor_name", "created_at",
  ]);
  const [[v4]] = await f.pool.query(
    "SELECT state,completed_steps FROM content_schema_migrations WHERE version=4",
  );
  assert.deepEqual({ ...v4 }, { state: "complete", completed_steps: 2 });
  const [indexes] = await f.pool.query("SHOW INDEX FROM stock_movements");
  assert.ok(indexes.some((r) => r.Column_name === "product_id" && r.Seq_in_index === 1));
  assert.ok(indexes.some((r) => r.Column_name === "created_at" && r.Seq_in_index === 2));
  assert.ok(indexes.some((r) => r.Column_name === "created_at" && r.Seq_in_index === 1));
  const [[foreignKeys]] = await f.pool.query(
    "SELECT COUNT(*) n FROM information_schema.key_column_usage WHERE table_schema=DATABASE() AND table_name='stock_movements' AND referenced_table_name IS NOT NULL",
  );
  assert.equal(foreignKeys.n, 0);
  assert.deepEqual(await columnsOf(f.pool, "product_types"), [
    "id",
    "code",
    "name",
    "slug",
    "description",
    "position",
    "active",
    "translations",
    "image",
    "created_at",
    "updated_at",
    "revision",
  ]);
  assert.deepEqual((await columnsOf(f.pool, "product_categories")).slice(-2), [
    "translations",
    "image",
  ]);
  assert.deepEqual((await columnsOf(f.pool, "products")).slice(-3), [
    "attributes", "seo_title_en", "seo_description_en",
  ]);
  assert.match(complete.migrationChecksums["005_product_seo_en.sql"], /^[a-f0-9]{64}$/);
  const [seoColumns] = await f.pool.query(
    "SHOW COLUMNS FROM products WHERE Field IN ('seo_title_en','seo_description_en')",
  );
  assert.deepEqual(seoColumns.map(({ Field, Type, Null, Default }) => ({ Field, Type, Null, Default })), [
    { Field: "seo_title_en", Type: "varchar(100)", Null: "NO", Default: "" },
    { Field: "seo_description_en", Type: "varchar(320)", Null: "NO", Default: "" },
  ]);
});

test("content schema upgrades a v8 ledger to v9 without touching version 1", async (t) => {
  const f = await createAuthFixture(t, { visitorHistory: false });
  const { contentSchemaStatus, migrateContent, assertContentReady } =
    await import("../dist/content/schema.js");
  const sql = await readFile(resolve(directory, "001_content.sql"), "utf8");
  const statements = sql
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  const tables = ["product_categories", "content_categories", "posts", "products", "customers"];
  const hashes = {};
  for (let i = 0; i < tables.length; i++) {
    await f.pool.query(statements[i]);
    const [[ddl]] = await f.pool.query(`SHOW CREATE TABLE \`${tables[i]}\``);
    hashes[tables[i]] = digest(String(ddl["Create Table"]));
  }
  await f.pool.query(
    "CREATE TABLE content_schema_migrations (version INT UNSIGNED PRIMARY KEY,checksum CHAR(64) NOT NULL,state VARCHAR(20) NOT NULL,completed_steps INT UNSIGNED NOT NULL DEFAULT 0,ddl_hashes JSON NOT NULL,applied_at DATETIME(3) NULL) ENGINE=InnoDB",
  );
  await f.pool.execute(
    "INSERT INTO content_schema_migrations(version,checksum,state,completed_steps,ddl_hashes) VALUES(1,?,'complete',?,?)",
    [digest(sql), 5, JSON.stringify(hashes)],
  );
  const before = await contentSchemaStatus(f.pool, directory);
  assert.equal(before.state, "dirty");
  assert.deepEqual(before.migrationChecksums, { "001_content.sql": digest(sql) });
  await assert.rejects(assertContentReady(f.pool), { status: 503, code: "CONTENT_NOT_READY" });

  await migrateContent(f.pool, directory);

  const [[v1]] = await f.pool.query(
    "SELECT version,state,completed_steps,checksum FROM content_schema_migrations WHERE version=1",
  );
  assert.equal(v1.state, "complete");
  assert.equal(v1.completed_steps, 5);
  assert.equal(v1.checksum, digest(sql));
  const [[v2]] = await f.pool.query(
    "SELECT version,state,completed_steps FROM content_schema_migrations WHERE version=2",
  );
  assert.equal(v2.state, "complete");
  assert.equal(v2.completed_steps, 3);
  const [[v3]] = await f.pool.query(
    "SELECT version,state,completed_steps FROM content_schema_migrations WHERE version=3",
  );
  assert.equal(v3.state, "complete");
  assert.equal(v3.completed_steps, 3);

  const complete = await contentSchemaStatus(f.pool, directory);
  assert.equal(complete.state, "complete");
  assert.match(complete.migrationChecksums["001_content.sql"], /^[a-f0-9]{64}$/);
  assert.match(complete.migrationChecksums["002_content_v9.sql"], /^[a-f0-9]{64}$/);
  await assert.doesNotReject(assertContentReady(f.pool));
  const [[media]] = await f.pool.query(
    "SELECT COUNT(*) n FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='media'",
  );
  assert.equal(media.n, 1);
  const [columns] = await f.pool.query(
    "SELECT COLUMN_NAME FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='products' AND COLUMN_NAME='featured'",
  );
  assert.equal(columns.length, 1);
});

test("content schema reports dirty when only some tables exist", async (t) => {
  const f = await createDatabaseFixture(t);
  const { contentSchemaStatus } = await import("../dist/content/schema.js");
  await f.pool.query(
    "CREATE TABLE customers (id VARCHAR(36) PRIMARY KEY, name VARCHAR(255) NOT NULL, kind VARCHAR(16) NOT NULL) ENGINE=InnoDB",
  );
  const status = await contentSchemaStatus(f.pool, directory);
  assert.equal(status.state, "dirty");
  assert.equal(status.version, 8);
});

async function migratedWithNewerRow(t, state) {
  const f = await createAuthFixture(t, { visitorHistory: false });
  const schema = await import("../dist/content/schema.js");
  await schema.migrateContent(f.pool, directory);
  await f.pool.query(
    "INSERT INTO content_schema_migrations(version,checksum,state,completed_steps,ddl_hashes,applied_at) VALUES(10,REPEAT('a',64),?,1,'{}',UTC_TIMESTAMP(3))",
    [state],
  );
  await f.pool.query("ALTER TABLE products ADD COLUMN later_column VARCHAR(10) NULL");
  return { pool: f.pool, ...schema };
}

test("an unpinned newer complete schema version is incompatible", async (t) => {
  const f = await migratedWithNewerRow(t, "complete");
  await assert.rejects(f.assertContentReady(f.pool), { code: "CONTENT_NOT_READY" });
  const status = await f.contentSchemaStatus(f.pool, directory);
  assert.equal(status.state, "incompatible");
  assert.equal(status.installedVersion, 10);
  assert.deepEqual(Object.keys(status.migrationChecksums).sort(), [
    "001_content.sql",
    "002_content_v9.sql",
    "003_content_catalogue.sql",
    "004_customers_inventory.sql",
    "005_product_seo_en.sql",
    "006_blog_en.sql",
    "007_homepage_hero.sql",
    "008_hero_design.sql",
  ]);
  await assert.rejects(f.migrateContent(f.pool, directory), /newer/i);
});

test("a newer incomplete schema version is not ready", async (t) => {
  const f = await migratedWithNewerRow(t, "dirty");
  await assert.rejects(f.assertContentReady(f.pool), { status: 503, code: "CONTENT_NOT_READY" });
  assert.equal((await f.contentSchemaStatus(f.pool, directory)).state, "incompatible");
});

test("a newer complete version does not hide a dirty packaged version", async (t) => {
  const f = await migratedWithNewerRow(t, "complete");
  await f.pool.query("UPDATE content_schema_migrations SET state='dirty' WHERE version=2");
  await assert.rejects(f.assertContentReady(f.pool), { status: 503, code: "CONTENT_NOT_READY" });
  assert.equal((await f.contentSchemaStatus(f.pool, directory)).state, "incompatible");
});

test("a database at version 2 upgrades to version 6 and keeps its rows", async (t) => {
  const f = await createAuthFixture(t, { visitorHistory: false });
  const { contentSchemaStatus, migrateContent, assertContentReady } =
    await import("../dist/content/schema.js");
  await applyByHand(f.pool, 1, "001_content.sql", [
    "product_categories",
    "content_categories",
    "posts",
    "products",
    "customers",
  ]);
  await applyByHand(f.pool, 2, "002_content_v9.sql", ["products", "posts", "media"]);
  await f.pool.query(
    "INSERT INTO product_categories (id,name,slug,created_at,updated_at) VALUES('c1','Áo dài','ao-dai',NOW(3),NOW(3))",
  );
  await f.pool.query(
    "INSERT INTO products (id,product_code,name,slug,description,product_type,collection,image_ids,tags,occasion,created_at,updated_at) VALUES('p1','P1','Thiệp','thiep','','greeting-card','ao-dai','[]','[]','tet',NOW(3),NOW(3))",
  );
  assert.equal((await contentSchemaStatus(f.pool, directory)).state, "dirty");
  await assert.rejects(assertContentReady(f.pool), { status: 503, code: "CONTENT_NOT_READY" });

  await migrateContent(f.pool, directory);

  assert.equal((await contentSchemaStatus(f.pool, directory)).state, "complete");
  await assert.doesNotReject(assertContentReady(f.pool));
  const [[product]] = await f.pool.query(
    "SELECT product_type,collection,occasion,attributes FROM products WHERE id='p1'",
  );
  assert.deepEqual(
    { ...product },
    { product_type: "greeting-card", collection: "ao-dai", occasion: "tet", attributes: null },
  );
  const [[category]] = await f.pool.query(
    "SELECT name,translations,image FROM product_categories WHERE id='c1'",
  );
  assert.deepEqual({ ...category }, { name: "Áo dài", translations: null, image: null });
});

test("version 3 customers survive migration 4 and customer DDL drift is detected", async (t) => {
  const f = await createAuthFixture(t, { visitorHistory: false });
  const { migrateContent, contentSchemaStatus, assertContentReady } =
    await import("../dist/content/schema.js");
  await applyByHand(f.pool, 1, "001_content.sql", [
    "product_categories", "content_categories", "posts", "products", "customers",
  ]);
  await applyByHand(f.pool, 2, "002_content_v9.sql", ["products", "posts", "media"]);
  await applyByHand(f.pool, 3, "003_content_catalogue.sql", [
    "product_types", "product_categories", "products",
  ]);
  await f.pool.query(
    "INSERT INTO customers (id,name,kind,phone,created_at,updated_at) VALUES ('c1','Existing','company','0123456789',NOW(3),NOW(3))",
  );
  await migrateContent(f.pool, directory);
  await migrateContent(f.pool, directory);
  assert.equal((await contentSchemaStatus(f.pool, directory)).state, "complete");
  await assert.doesNotReject(assertContentReady(f.pool));
  const [[customer]] = await f.pool.query(
    "SELECT name,phone,representative,extra,revision FROM customers WHERE id='c1'",
  );
  assert.deepEqual({ ...customer }, {
    name: "Existing", phone: "0123456789", representative: null, extra: null, revision: 1,
  });
  await f.pool.query("ALTER TABLE customers DROP COLUMN representative");
  assert.equal((await contentSchemaStatus(f.pool, directory)).state, "dirty");
});

test("version 4 stopped after its first step resumes only on request", async (t) => {
  const f = await createAuthFixture(t, { visitorHistory: false });
  const { migrateContent, contentSchemaStatus, assertContentReady } =
    await import("../dist/content/schema.js");
  await applyFour(f.pool);
  await f.pool.query("DROP TABLE stock_movements");
  await f.pool.query(
    "UPDATE content_schema_migrations SET state='dirty',completed_steps=1,ddl_hashes=JSON_REMOVE(ddl_hashes,'$.stock_movements') WHERE version=4",
  );
  assert.equal((await contentSchemaStatus(f.pool, directory)).state, "dirty");
  await assert.rejects(assertContentReady(f.pool), { status: 503, code: "CONTENT_NOT_READY" });
  await assert.rejects(migrateContent(f.pool, directory), /Dirty content schema/);
  await migrateContent(f.pool, directory, { resumeDirty: true });
  assert.equal((await contentSchemaStatus(f.pool, directory)).state, "complete");
  await assert.doesNotReject(assertContentReady(f.pool));
});

test("version 3 stopped after its first step is dirty and resumes only on request", async (t) => {
  const f = await createAuthFixture(t, { visitorHistory: false });
  const { contentSchemaStatus, migrateContent, assertContentReady } =
    await import("../dist/content/schema.js");
  await applyByHand(f.pool, 1, "001_content.sql", [
    "product_categories", "content_categories", "posts", "products", "customers",
  ]);
  await applyByHand(f.pool, 2, "002_content_v9.sql", ["products", "posts", "media"]);
  await applyByHand(f.pool, 3, "003_content_catalogue.sql", [
    "product_types", "product_categories", "products",
  ]);
  await f.pool.query("ALTER TABLE products DROP COLUMN attributes");
  await f.pool.query("ALTER TABLE product_categories DROP COLUMN translations, DROP COLUMN image");
  await f.pool.query(
    "UPDATE content_schema_migrations SET state='dirty',completed_steps=1 WHERE version=3",
  );
  assert.equal((await contentSchemaStatus(f.pool, directory)).state, "dirty");
  await assert.rejects(assertContentReady(f.pool), { status: 503, code: "CONTENT_NOT_READY" });
  await assert.rejects(migrateContent(f.pool, directory), /Dirty content schema/);

  await migrateContent(f.pool, directory, { resumeDirty: true });

  assert.equal((await contentSchemaStatus(f.pool, directory)).state, "complete");
  assert.deepEqual((await columnsOf(f.pool, "products")).slice(-3), [
    "attributes", "seo_title_en", "seo_description_en",
  ]);
});

async function applyFour(pool) {
  await applyByHand(pool, 1, "001_content.sql", [
    "product_categories", "content_categories", "posts", "products", "customers",
  ]);
  await applyByHand(pool, 2, "002_content_v9.sql", ["products", "posts", "media"]);
  await applyByHand(pool, 3, "003_content_catalogue.sql", [
    "product_types", "product_categories", "products",
  ]);
  await applyByHand(pool, 4, "004_customers_inventory.sql", ["customers", "stock_movements"]);
}

async function insertProduct(pool, id) {
  await pool.execute(
    "INSERT INTO products (id,product_code,name,slug,description,product_type,collection,stock,reserved,seo_title,seo_description,image_ids,tags,attributes,created_at,updated_at,revision) VALUES(?,?,?,?,'Mô tả tiếng Việt','notebook','existing',19,7,'Tiêu đề cũ','Mô tả SEO cũ','[]','[]','{\"paper\":\"Giấy\"}','2026-12-01 00:00:00.000','2026-12-01 01:00:00.000',4)",
    [id, id, "Sổ tay tiếng Việt", id],
  );
}

test("version 4 products gain empty EN SEO without changing VI, inventory, customers or historical hashes", async (t) => {
  const f = await createAuthFixture(t, { visitorHistory: false });
  const schema = await import("../dist/content/schema.js");
  await applyFour(f.pool);
  await insertProduct(f.pool, "existing");
  await f.pool.query("INSERT INTO customers(id,name,kind,representative,extra,created_at,updated_at) VALUES('c1','Existing','company','Đại diện','{\"region\":\"Miền Nam\"}',NOW(3),NOW(3))");
  await f.pool.query("INSERT INTO stock_movements(id,product_id,product_name,delta,stock_before,stock_after,reason,source,created_at) VALUES('s1','existing','Sổ tay',3,16,19,'Nhập kho','admin',NOW(3))");
  const [products] = await f.pool.query("SELECT * FROM products");
  const [customers] = await f.pool.query("SELECT * FROM customers");
  const [stock] = await f.pool.query("SELECT * FROM stock_movements");
  const [history] = await f.pool.query("SELECT * FROM content_schema_migrations ORDER BY version");
  assert.equal((await schema.contentSchemaStatus(f.pool, directory)).state, "dirty");
  await assert.rejects(schema.assertContentReady(f.pool), { code: "CONTENT_NOT_READY" });
  await schema.migrateContent(f.pool, directory);
  const [[product]] = await f.pool.query("SELECT * FROM products WHERE id='existing'");
  const { seo_title_en, seo_description_en, ...unchanged } = product;
  assert.equal(seo_title_en, "");
  assert.equal(seo_description_en, "");
  assert.deepEqual(unchanged, { ...products[0] });
  assert.deepEqual((await f.pool.query("SELECT * FROM customers"))[0], customers);
  assert.deepEqual((await f.pool.query("SELECT * FROM stock_movements"))[0], stock);
  const [complete] = await f.pool.query("SELECT * FROM content_schema_migrations ORDER BY version");
  assert.equal(complete.length, 8);
  assert.deepEqual(complete.slice(0, 4), history);
  assert.equal(complete[4].completed_steps, 1);
  assert.equal(complete[4].state, "complete");
  const parse = (value) => typeof value === "string" ? JSON.parse(value) : value;
  assert.notEqual(parse(complete[2].ddl_hashes).products, parse(complete[4].ddl_hashes).products);
  const status = await schema.contentSchemaStatus(f.pool, directory);
  assert.equal(status.version, 8);
  assert.equal(status.state, "complete");
  await assert.doesNotReject(schema.assertContentReady(f.pool));
  await schema.migrateContent(f.pool, directory);
  assert.deepEqual((await f.pool.query("SELECT * FROM content_schema_migrations ORDER BY version"))[0], complete);
  await insertProduct(f.pool, "new");
  const [[inserted]] = await f.pool.query("SELECT seo_title_en,seo_description_en FROM products WHERE id='new'");
  assert.deepEqual({ ...inserted }, { seo_title_en: "", seo_description_en: "" });
});

test("version 5 owns product DDL drift and rejects invalid completed step counts", async (t) => {
  const f = await createAuthFixture(t, { visitorHistory: false });
  const schema = await import("../dist/content/schema.js");
  await schema.migrateContent(f.pool, directory);
  const [[row]] = await f.pool.query("SELECT * FROM content_schema_migrations WHERE version=5");
  assert.ok(row, "migration 005 must be recorded");
  for (const steps of [0, 2]) {
    await f.pool.execute("UPDATE content_schema_migrations SET completed_steps=? WHERE version=5", [steps]);
    assert.equal((await schema.contentSchemaStatus(f.pool, directory)).state, "dirty");
    await assert.rejects(schema.assertContentReady(f.pool), { code: "CONTENT_NOT_READY" });
  }
  await f.pool.query("UPDATE content_schema_migrations SET completed_steps=1 WHERE version=5");
  await f.pool.query("ALTER TABLE products MODIFY COLUMN seo_title_en VARCHAR(101) NOT NULL DEFAULT ''");
  assert.equal((await schema.contentSchemaStatus(f.pool, directory)).state, "dirty");
});

test("migration 5 cannot adopt pre-existing products DDL drift as its new fingerprint", async (t) => {
  const f = await createAuthFixture(t, { visitorHistory: false });
  const schema = await import("../dist/content/schema.js");
  await applyFour(f.pool);
  await f.pool.query("ALTER TABLE products MODIFY COLUMN seo_title VARCHAR(101) NOT NULL DEFAULT ''");
  await assert.rejects(schema.migrateContent(f.pool, directory), /Dirty content DDL drift/);
  assert.equal((await schema.contentSchemaStatus(f.pool, directory)).state, "dirty");
  assert.equal((await columnsOf(f.pool, "products")).includes("seo_title_en"), false);
});

test("a dirty fifth migration resumes only by explicit request before or after its ALTER", async (t) => {
  for (const steps of [0, 1]) await t.test(String(steps), async (t) => {
    const f = await createAuthFixture(t, { visitorHistory: false });
    const schema = await import("../dist/content/schema.js");
    await applyFour(f.pool);
    const sql = await readFile(resolve(directory, "005_product_seo_en.sql"), "utf8");
    const hashes = {};
    if (steps === 1) {
      await f.pool.query(sql);
      const [[ddl]] = await f.pool.query("SHOW CREATE TABLE products");
      hashes.products = digest(ddl["Create Table"]);
    }
    await f.pool.execute("INSERT INTO content_schema_migrations(version,checksum,state,completed_steps,ddl_hashes) VALUES(5,?,'dirty',?,?)", [digest(sql), steps, JSON.stringify(hashes)]);
    assert.equal((await schema.contentSchemaStatus(f.pool, directory)).state, "dirty");
    await assert.rejects(schema.assertContentReady(f.pool), { code: "CONTENT_NOT_READY" });
    await assert.rejects(schema.migrateContent(f.pool, directory), /Dirty content schema/);
    await schema.migrateContent(f.pool, directory, { resumeDirty: true });
    assert.equal((await schema.contentSchemaStatus(f.pool, directory)).state, "complete");
    await assert.doesNotReject(schema.assertContentReady(f.pool));
  });
});

test("a partially applied fifth ALTER is never silently repaired or replayed", async (t) => {
  const f = await createAuthFixture(t, { visitorHistory: false });
  const schema = await import("../dist/content/schema.js");
  await applyFour(f.pool);
  const sql = await readFile(resolve(directory, "005_product_seo_en.sql"), "utf8");
  await f.pool.query("ALTER TABLE products ADD COLUMN seo_title_en VARCHAR(100) NOT NULL DEFAULT ''");
  await f.pool.execute("INSERT INTO content_schema_migrations(version,checksum,state,completed_steps,ddl_hashes) VALUES(5,?,'dirty',0,'{}')", [digest(sql)]);
  await assert.rejects(schema.migrateContent(f.pool, directory), /Dirty content schema/);
  await assert.rejects(schema.migrateContent(f.pool, directory, { resumeDirty: true }), /Dirty content DDL drift/);
  assert.equal((await schema.contentSchemaStatus(f.pool, directory)).state, "dirty");
  const [[row]] = await f.pool.query("SELECT state,completed_steps FROM content_schema_migrations WHERE version=5");
  assert.deepEqual({ ...row }, { state: "dirty", completed_steps: 0 });
  assert.equal((await columnsOf(f.pool, "products")).includes("seo_description_en"), false);
});

test("changed fifth ledger checksum prevents migration even with explicit dirty recovery", async (t) => {
  const f = await createAuthFixture(t, { visitorHistory: false });
  const schema = await import("../dist/content/schema.js");
  await schema.migrateContent(f.pool, directory);
  const [changed] = await f.pool.query("UPDATE content_schema_migrations SET checksum=REPEAT('a',64) WHERE version=5");
  assert.equal(changed.affectedRows, 1);
  assert.equal((await schema.contentSchemaStatus(f.pool, directory)).state, "incompatible");
  for (const resumeDirty of [false, true]) {
    await assert.rejects(schema.migrateContent(f.pool, directory, { resumeDirty }), /checksum mismatch/);
  }
});

test("content assets reject a gap, wrong name, unknown future file and malformed ALTER before DDL", async (t) => {
  const f = await createDatabaseFixture(t);
  const { migrateContent } = await import("../dist/content/schema.js");
  for (const mutate of [
    (dir) => rm(resolve(dir, "004_customers_inventory.sql")),
    (dir) => rename(resolve(dir, "005_product_seo_en.sql"), resolve(dir, "005_wrong.sql")),
    (dir) => writeFile(resolve(dir, "006_future.sql"), "SELECT 1;"),
    (dir) => writeFile(resolve(dir, "005_product_seo_en.sql"), ""),
    (dir) => writeFile(resolve(dir, "005_product_seo_en.sql"), "ALTER TABLE customers ADD COLUMN bad INT;"),
    (dir) => writeFile(resolve(dir, "005_product_seo_en.sql"), "ALTER TABLE products ADD COLUMN bad INT;SELECT 1;"),
    (dir) => rm(resolve(dir, "006_blog_en.sql")),
    (dir) => rename(resolve(dir, "006_blog_en.sql"), resolve(dir, "006_wrong.sql")),
    (dir) => writeFile(resolve(dir, "006_blog_en.sql"), ""),
    (dir) => writeFile(resolve(dir, "006_blog_en.sql"), "ALTER TABLE posts ADD COLUMN bad INT;"),
    (dir) => writeFile(resolve(dir, "006_blog_en.sql"), "ALTER TABLE customers ADD COLUMN bad INT;ALTER TABLE content_categories ADD COLUMN name_en INT;"),
    (dir) => writeFile(resolve(dir, "006_blog_en.sql"), "ALTER TABLE posts ADD COLUMN bad INT;ALTER TABLE content_categories ADD COLUMN name_en INT;SELECT 1;"),
  ]) {
    const dir = await mkdtemp(resolve(tmpdir(), "content-assets-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    await cp(directory, dir, { recursive: true });
    await mutate(dir);
    await assert.rejects(migrateContent(f.pool, dir), /Unknown content migration assets|Invalid content DDL assets/);
    const [[tables]] = await f.pool.query("SELECT COUNT(*) n FROM information_schema.tables WHERE table_schema=DATABASE()");
    assert.equal(tables.n, 0);
  }
});

async function applyFive(pool) {
  await applyFour(pool);
  await applyByHand(pool, 5, "005_product_seo_en.sql", ["products"]);
}

test("sixth migration adds blank optional fields without changing existing rows, columns or history", async (t) => {
  const f = await createAuthFixture(t, { visitorHistory: false });
  const schema = await import("../dist/content/schema.js");
  await applyFive(f.pool);
  await f.pool.query("INSERT INTO content_categories(id,name,slug,created_at,updated_at) VALUES('cat','Cảm hứng','inspiration',NOW(3),NOW(3))");
  await f.pool.query("INSERT INTO posts(id,slug,title,excerpt,content,category_id,author_id,status,publish_at,created_at,updated_at) SELECT 'post','story','Câu chuyện','Tóm tắt','Nội dung','cat',id,'published','2026-01-01',NOW(3),NOW(3) FROM users LIMIT 1");
  await insertProduct(f.pool, "existing");
  const [columns] = await f.pool.query("SELECT TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT FROM information_schema.columns WHERE table_schema=DATABASE() ORDER BY TABLE_NAME,ORDINAL_POSITION");
  const [history] = await f.pool.query("SELECT * FROM content_schema_migrations ORDER BY version");
  const [posts] = await f.pool.query("SELECT * FROM posts");
  const [categories] = await f.pool.query("SELECT * FROM content_categories");
  const [products] = await f.pool.query("SELECT * FROM products");
  assert.equal(posts.length, 1);
  await schema.migrateContent(f.pool, directory);
  const [complete] = await f.pool.query("SELECT * FROM content_schema_migrations ORDER BY version");
  assert.equal(complete.length, 8);
  assert.deepEqual(complete.slice(0, 5), history);
  assert.equal(complete[5].completed_steps, 2);
  const [[post]] = await f.pool.query("SELECT * FROM posts");
  const { title_en, excerpt_en, content_en, seo_title_en, seo_description_en, ...vi } = post;
  assert.deepEqual({ title_en, excerpt_en, content_en, seo_title_en, seo_description_en }, { title_en: "", excerpt_en: null, content_en: null, seo_title_en: "", seo_description_en: "" });
  assert.deepEqual(vi, { ...posts[0] });
  const [[category]] = await f.pool.query("SELECT * FROM content_categories");
  const { name_en, ...categoryVi } = category;
  assert.equal(name_en, "");
  assert.deepEqual(categoryVi, { ...categories[0] });
  assert.deepEqual((await f.pool.query("SELECT * FROM products"))[0], products);
  const [afterColumns] = await f.pool.query("SELECT TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT FROM information_schema.columns WHERE table_schema=DATABASE() ORDER BY TABLE_NAME,ORDINAL_POSITION");
  const oldColumns = new Set(columns.map((c) => `${c.TABLE_NAME}.${c.COLUMN_NAME}`));
  const oldTables = new Set(columns.map((c) => c.TABLE_NAME));
  assert.deepEqual(afterColumns.filter((c) => oldColumns.has(`${c.TABLE_NAME}.${c.COLUMN_NAME}`)), columns);
  assert.deepEqual(afterColumns.filter((c) => oldTables.has(c.TABLE_NAME) && !oldColumns.has(`${c.TABLE_NAME}.${c.COLUMN_NAME}`)).map((c) => [`${c.TABLE_NAME}.${c.COLUMN_NAME}`, c.COLUMN_TYPE, c.IS_NULLABLE]), [
    ["content_categories.name_en", "varchar(191)", "NO"],
    ["posts.title_en", "varchar(255)", "NO"],
    ["posts.excerpt_en", "text", "YES"],
    ["posts.content_en", "longtext", "YES"],
    ["posts.seo_title_en", "varchar(100)", "NO"],
    ["posts.seo_description_en", "varchar(320)", "NO"],
  ]);
  assert.equal((await schema.contentSchemaStatus(f.pool, directory)).state, "complete");
  await schema.assertContentReady(f.pool);
  await schema.migrateContent(f.pool, directory);
  assert.deepEqual((await f.pool.query("SELECT * FROM content_schema_migrations ORDER BY version"))[0], complete);
  await f.pool.query("INSERT INTO content_categories(id,name,slug,created_at,updated_at) VALUES('old-writer','Danh mục','old-writer',NOW(3),NOW(3))");
  await f.pool.query("INSERT INTO posts(id,slug,title,content,author_id,created_at,updated_at) SELECT 'old-writer','old-writer','Bài mới','Nội dung',id,NOW(3),NOW(3) FROM users LIMIT 1");
  const [[oldPost]] = await f.pool.query("SELECT title_en,excerpt_en,content_en FROM posts WHERE id='old-writer'");
  assert.deepEqual({ ...oldPost }, { title_en: "", excerpt_en: null, content_en: null });
  const [[oldCategory]] = await f.pool.query("SELECT name_en FROM content_categories WHERE id='old-writer'");
  assert.equal(oldCategory.name_en, "");
});

test("sixth migration never adopts drift in either prior owner", async (t) => {
  for (const table of ["posts", "content_categories"]) await t.test(table, async (t) => {
    const f = await createAuthFixture(t, { visitorHistory: false });
    const schema = await import("../dist/content/schema.js");
    await applyFive(f.pool);
    await f.pool.query(`ALTER TABLE ${table} ADD COLUMN unexpected INT NULL`);
    await assert.rejects(schema.migrateContent(f.pool, directory), /Dirty content DDL drift/);
    assert.equal((await columnsOf(f.pool, "posts")).includes("title_en"), false);
    assert.equal((await columnsOf(f.pool, "content_categories")).includes("name_en"), false);
  });
});

test("dirty sixth migration resumes explicitly at zero, one or two completed steps", async (t) => {
  for (const completed of [0, 1, 2]) await t.test(String(completed), async (t) => {
    const f = await createAuthFixture(t, { visitorHistory: false });
    const schema = await import("../dist/content/schema.js");
    await applyFive(f.pool);
    const sql = await readFile(resolve(directory, "006_blog_en.sql"), "utf8");
    const steps = sql.split(";").map((s) => s.trim()).filter(Boolean);
    const hashes = {};
    for (let i = 0; i < completed; i++) {
      await f.pool.query(steps[i]);
      const target = ["posts", "content_categories"][i];
      const [[ddl]] = await f.pool.query(`SHOW CREATE TABLE ${target}`);
      hashes[target] = digest(ddl["Create Table"]);
    }
    await f.pool.execute("INSERT INTO content_schema_migrations(version,checksum,state,completed_steps,ddl_hashes) VALUES(6,?,'dirty',?,?)", [digest(sql), completed, JSON.stringify(hashes)]);
    assert.equal((await schema.contentSchemaStatus(f.pool, directory)).state, "dirty");
    await assert.rejects(schema.assertContentReady(f.pool), { code: "CONTENT_NOT_READY" });
    await assert.rejects(schema.migrateContent(f.pool, directory), /Dirty content schema/);
    await schema.migrateContent(f.pool, directory, { resumeDirty: true });
    assert.equal((await schema.contentSchemaStatus(f.pool, directory)).state, "complete");
    await schema.assertContentReady(f.pool);
  });
});

test("partial sixth ALTER is not adopted during dirty recovery", async (t) => {
  const f = await createAuthFixture(t, { visitorHistory: false });
  const schema = await import("../dist/content/schema.js");
  await applyFive(f.pool);
  const sql = await readFile(resolve(directory, "006_blog_en.sql"), "utf8");
  await f.pool.query("ALTER TABLE posts ADD COLUMN title_en VARCHAR(255) NOT NULL DEFAULT ''");
  await f.pool.execute("INSERT INTO content_schema_migrations(version,checksum,state,completed_steps,ddl_hashes) VALUES(6,?,'dirty',0,'{}')", [digest(sql)]);
  await assert.rejects(schema.migrateContent(f.pool, directory, { resumeDirty: true }), /Dirty content DDL drift/);
  assert.equal((await columnsOf(f.pool, "content_categories")).includes("name_en"), false);
});

test("sixth owner detects DDL drift, invalid step counts and checksum tampering", async (t) => {
  const f = await createAuthFixture(t, { visitorHistory: false });
  const schema = await import("../dist/content/schema.js");
  await schema.migrateContent(f.pool, directory);
  for (const steps of [0, 1, 3]) {
    await f.pool.execute("UPDATE content_schema_migrations SET completed_steps=? WHERE version=6", [steps]);
    assert.equal((await schema.contentSchemaStatus(f.pool, directory)).state, "dirty");
    await assert.rejects(schema.assertContentReady(f.pool), { code: "CONTENT_NOT_READY" });
  }
  await f.pool.query("UPDATE content_schema_migrations SET completed_steps=2 WHERE version=6");
  for (const table of ["posts", "content_categories"]) {
    await f.pool.query(`ALTER TABLE ${table} ADD COLUMN unexpected INT NULL`);
    assert.equal((await schema.contentSchemaStatus(f.pool, directory)).state, "dirty");
    await f.pool.query(`ALTER TABLE ${table} DROP COLUMN unexpected`);
  }
  await f.pool.query("UPDATE content_schema_migrations SET checksum=REPEAT('a',64) WHERE version=6");
  assert.equal((await schema.contentSchemaStatus(f.pool, directory)).state, "incompatible");
  await assert.rejects(schema.migrateContent(f.pool, directory, { resumeDirty: true }), /checksum mismatch/);
});

async function applySix(pool) {
  await applyFive(pool);
  await applyByHand(pool, 6, "006_blog_en.sql", ["posts", "content_categories"]);
}

test("seventh migration is additive, preserves all old DDL/ledger/markers and seeds no hero data", async (t) => {
  const f = await createAuthFixture(t, { visitorHistory: false });
  const schema = await import("../dist/content/schema.js");
  await applySix(f.pool);
  await insertProduct(f.pool, "preserved");
  await f.pool.query(
    "UPDATE content_schema_migrations SET ddl_hashes=JSON_SET(ddl_hashes,'$._englishBackfill',JSON_OBJECT('payload','kept')) WHERE version=6",
  );
  const [tables] = await f.pool.query("SHOW TABLES");
  const oldDdl = {};
  for (const row of tables) {
    const name = Object.values(row)[0];
    const [[ddl]] = await f.pool.query(`SHOW CREATE TABLE \`${name}\``);
    oldDdl[name] = ddl["Create Table"];
  }
  const [oldRows] = await f.pool.query("SELECT * FROM content_schema_migrations ORDER BY version");
  const [products] = await f.pool.query("SELECT * FROM products");
  assert.equal((await schema.contentSchemaStatus(f.pool, directory)).state, "dirty");
  await schema.migrateContent(f.pool, directory);
  const [rows] = await f.pool.query("SELECT * FROM content_schema_migrations ORDER BY version");
  assert.equal(rows.length, 8);
  assert.deepEqual(rows.slice(0, 6), oldRows);
  assert.equal(rows[6].completed_steps, 2);
  assert.equal(rows[6].state, "complete");
  for (const [name, sql] of Object.entries(oldDdl)) {
    const [[ddl]] = await f.pool.query(`SHOW CREATE TABLE \`${name}\``);
    assert.equal(ddl["Create Table"], sql, name);
  }
  assert.deepEqual((await f.pool.query("SELECT * FROM products"))[0], products);
  for (const name of ["page_blocks", "hero_slides"])
    assert.equal((await f.pool.query(`SELECT COUNT(*) n FROM ${name}`))[0][0].n, 0);
  const status = await schema.contentSchemaStatus(f.pool, directory);
  assert.equal(status.version, 8);
  assert.equal(status.state, "complete");
  assert.equal(Object.keys(status.migrationChecksums).length, 8);
  await schema.assertContentReady(f.pool);
  await schema.migrateContent(f.pool, directory);
  assert.deepEqual(
    (await f.pool.query("SELECT * FROM content_schema_migrations ORDER BY version"))[0],
    rows,
  );
});

test("seventh schema has JSON settings, UTC precision, focal points, indexes and safe actor/block FKs", async (t) => {
  const f = await createAuthFixture(t, { visitorHistory: false });
  const schema = await import("../dist/content/schema.js");
  await schema.migrateContent(f.pool, directory);
  const { heroDefaults, HOME_HERO_BLOCK_ID } = await import("../dist/homepage/definitions.js");
  await f.pool.query(
    "INSERT INTO users(id,username,display_name,password_hash) VALUES('hero-actor','hero-actor','Actor','test-hash')",
  );
  await f.pool.execute(
    "INSERT INTO page_blocks(id,page_key,block_type,settings,created_at,updated_at,created_by,updated_by) VALUES(?,'/','hero_slider',?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3),'hero-actor','hero-actor')",
    [HOME_HERO_BLOCK_ID, JSON.stringify(heroDefaults)],
  );
  await f.pool.execute(
    "INSERT INTO hero_slides(id,block_id,title,image_desktop,focal_x,focal_y,created_at,updated_at,created_by,updated_by) VALUES('slide',?,'Tiêu đề','/hero.webp',0,100,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3),'hero-actor','hero-actor')",
    [HOME_HERO_BLOCK_ID],
  );
  const [[block]] = await f.pool.query("SELECT * FROM page_blocks"),
    [[slide]] = await f.pool.query("SELECT * FROM hero_slides");
  assert.equal(block.revision, 1);
  assert.equal(block.enabled, 0);
  assert.equal(slide.revision, 1);
  assert.equal(slide.active, 0);
  assert.equal(Number(slide.focal_x), 0);
  assert.equal(Number(slide.focal_y), 100);
  assert.equal(slide.archived_at, null);
  assert.equal(slide.publish_at, null);
  assert.equal(slide.expire_at, null);
  assert.equal(slide.title_en, "");
  assert.equal(slide.image_tablet, null);
  assert.equal(slide.image_mobile, null);
  await assert.rejects(f.pool.query("DELETE FROM page_blocks"), { code: "ER_ROW_IS_REFERENCED_2" });
  await assert.rejects(f.pool.query("UPDATE page_blocks SET settings='invalid-json'"));
  await assert.rejects(f.pool.query("UPDATE hero_slides SET focal_x=101"));
  await assert.rejects(
    f.pool.query("UPDATE hero_slides SET publish_at='2026-12-07',expire_at='2026-12-06'"),
  );
  const [cols] = await f.pool.query(
    "SELECT COLUMN_NAME,COLUMN_TYPE,DATETIME_PRECISION FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name IN ('page_blocks','hero_slides')",
  );
  assert(cols.filter((c) => c.COLUMN_NAME === "id").every((c) => c.COLUMN_TYPE === "varchar(36)"));
  assert.equal(cols.find((c) => c.COLUMN_NAME === "block_type").COLUMN_TYPE, "varchar(64)");
  assert(
    cols.filter((c) => /_at$/.test(c.COLUMN_NAME)).every((c) => Number(c.DATETIME_PRECISION) === 3),
  );
  const [indexes] = await f.pool.query(
    "SELECT TABLE_NAME,INDEX_NAME,GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) cols FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name IN ('page_blocks','hero_slides') GROUP BY TABLE_NAME,INDEX_NAME",
  );
  assert(indexes.some((i) => i.cols === "page_key,enabled,position,id"));
  assert(
    indexes.some((i) => i.cols === "block_id,archived_at,active,publish_at,expire_at,position,id"),
  );
  assert(indexes.some((i) => i.cols === "block_id,position,id"));
  await f.pool.query("DELETE FROM users WHERE id='hero-actor'");
  for (const name of ["page_blocks", "hero_slides"]) {
    const [[row]] = await f.pool.query(`SELECT created_by,updated_by FROM ${name}`);
    assert.equal(row.created_by, null);
    assert.equal(row.updated_by, null);
  }
});

test("dirty seventh migration resumes only explicitly at recorded steps 0/1/2", async (t) => {
  for (const completed of [0, 1, 2])
    await t.test(String(completed), async (t) => {
      const f = await createAuthFixture(t, { visitorHistory: false });
      const schema = await import("../dist/content/schema.js");
      await applySix(f.pool);
      const sql = await readFile(resolve(directory, "007_homepage_hero.sql"), "utf8"),
        steps = sql
          .split(";")
          .map((s) => s.trim())
          .filter(Boolean),
        hashes = {};
      for (let i = 0; i < completed; i++) {
        await f.pool.query(steps[i]);
        const name = ["page_blocks", "hero_slides"][i],
          [[ddl]] = await f.pool.query(`SHOW CREATE TABLE ${name}`);
        hashes[name] = digest(ddl["Create Table"]);
      }
      await f.pool.execute(
        "INSERT INTO content_schema_migrations(version,checksum,state,completed_steps,ddl_hashes) VALUES(7,?,'dirty',?,?)",
        [digest(sql), completed, JSON.stringify(hashes)],
      );
      assert.equal((await schema.contentSchemaStatus(f.pool, directory)).state, "dirty");
      await assert.rejects(schema.assertContentReady(f.pool), { code: "CONTENT_NOT_READY" });
      await assert.rejects(schema.migrateContent(f.pool, directory), /Dirty content schema/);
      await schema.migrateContent(f.pool, directory, { resumeDirty: true });
      assert.equal((await schema.contentSchemaStatus(f.pool, directory)).state, "complete");
      await schema.assertContentReady(f.pool);
    });
});

test("seventh assets reject missing, renamed, non-additive or extra DDL before executing", async (t) => {
  const f = await createDatabaseFixture(t),
    schema = await import("../dist/content/schema.js");
  for (const mutate of [
    (dir) => rm(resolve(dir, "007_homepage_hero.sql")),
    (dir) => rename(resolve(dir, "007_homepage_hero.sql"), resolve(dir, "007_wrong.sql")),
    (dir) =>
      writeFile(
        resolve(dir, "007_homepage_hero.sql"),
        "ALTER TABLE products ADD COLUMN changed INT;",
      ),
    (dir) => writeFile(resolve(dir, "007_homepage_hero.sql"), "CREATE TABLE page_blocks (id INT);"),
    (dir) =>
      writeFile(
        resolve(dir, "007_homepage_hero.sql"),
        "CREATE TABLE page_blocks (id INT);CREATE TABLE other (id INT);",
      ),
    async (dir) =>
      writeFile(
        resolve(dir, "007_homepage_hero.sql"),
        (await readFile(resolve(dir, "007_homepage_hero.sql"), "utf8")) +
          ";ALTER TABLE posts ADD COLUMN changed INT;",
      ),
  ]) {
    const dir = await mkdtemp(resolve(tmpdir(), "hero-assets-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    await cp(directory, dir, { recursive: true });
    await mutate(dir);
    await assert.rejects(
      schema.migrateContent(f.pool, dir),
      /Unknown content migration assets|Invalid content DDL assets/,
    );
    assert.equal((await f.pool.query("SHOW TABLES"))[0].length, 0);
  }
});

test("untracked new tables and unrecorded CREATEs are not adopted", async (t) => {
  for (const name of ["page_blocks", "hero_slides"])
    await t.test(name, async (t) => {
      const f = await createDatabaseFixture(t),
        schema = await import("../dist/content/schema.js");
      await f.pool.query(`CREATE TABLE ${name} (id INT)`);
      assert.equal((await schema.contentSchemaStatus(f.pool, directory)).state, "dirty");
      await assert.rejects(
        schema.migrateContent(f.pool, directory, { resumeDirty: true }),
        /Untracked content DDL/,
      );
    });
  await t.test("partial seventh CREATE", async (t) => {
    const f = await createAuthFixture(t, { visitorHistory: false }),
      schema = await import("../dist/content/schema.js");
    await applySix(f.pool);
    const sql = await readFile(resolve(directory, "007_homepage_hero.sql"), "utf8");
    await f.pool.query(sql.split(";")[0]);
    await f.pool.execute(
      "INSERT INTO content_schema_migrations(version,checksum,state,completed_steps,ddl_hashes) VALUES(7,?,'dirty',0,'{}')",
      [digest(sql)],
    );
    await assert.rejects(
      schema.migrateContent(f.pool, directory, { resumeDirty: true }),
      /Unrecorded content DDL/,
    );
  });
});

test("seventh owner detects fingerprint drift, bad steps and changed checksum", async (t) => {
  const f = await createAuthFixture(t, { visitorHistory: false }),
    schema = await import("../dist/content/schema.js");
  await schema.migrateContent(f.pool, directory);
  for (const step of [0, 1, 3]) {
    await f.pool.execute("UPDATE content_schema_migrations SET completed_steps=? WHERE version=7", [
      step,
    ]);
    assert.equal((await schema.contentSchemaStatus(f.pool, directory)).state, "dirty");
    await assert.rejects(schema.assertContentReady(f.pool), { code: "CONTENT_NOT_READY" });
  }
  await f.pool.query("UPDATE content_schema_migrations SET completed_steps=2 WHERE version=7");
  for (const name of ["page_blocks", "hero_slides"]) {
    await f.pool.query(`ALTER TABLE ${name} ADD COLUMN unexpected INT NULL`);
    assert.equal((await schema.contentSchemaStatus(f.pool, directory)).state, "dirty");
    await f.pool.query(`ALTER TABLE ${name} DROP COLUMN unexpected`);
  }
  await f.pool.query(
    "UPDATE content_schema_migrations SET checksum=REPEAT('a',64) WHERE version=7",
  );
  assert.equal((await schema.contentSchemaStatus(f.pool, directory)).state, "incompatible");
  await assert.rejects(
    schema.migrateContent(f.pool, directory, { resumeDirty: true }),
    /checksum mismatch/,
  );
});
