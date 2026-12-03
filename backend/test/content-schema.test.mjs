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
    "INSERT INTO content_schema_migrations(version,checksum,state,completed_steps,ddl_hashes,applied_at) VALUES(6,REPEAT('a',64),?,1,'{}',UTC_TIMESTAMP(3))",
    [state],
  );
  await f.pool.query("ALTER TABLE products ADD COLUMN later_column VARCHAR(10) NULL");
  return { pool: f.pool, ...schema };
}

test("a newer complete schema version keeps the packaged release ready", async (t) => {
  const f = await migratedWithNewerRow(t, "complete");
  await assert.doesNotReject(f.assertContentReady(f.pool));
  const status = await f.contentSchemaStatus(f.pool, directory);
  assert.equal(status.state, "complete");
  assert.equal(status.version, 8);
  assert.deepEqual(Object.keys(status.migrationChecksums).sort(), [
    "001_content.sql",
    "002_content_v9.sql",
    "003_content_catalogue.sql",
    "004_customers_inventory.sql",
    "005_product_seo_en.sql",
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
  assert.equal((await f.contentSchemaStatus(f.pool, directory)).state, "dirty");
});

test("a database at version 2 upgrades to version 5 and keeps its rows", async (t) => {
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
  await migrateContent(f.pool, directory);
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
  assert.equal(complete.length, 5);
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
  const f = await createAuthFixture(t, { visitorHistory: false });
  const schema = await import("../dist/content/schema.js");
  await applyFour(f.pool);
  const sql = await readFile(resolve(directory, "005_product_seo_en.sql"), "utf8");
  await f.pool.execute("INSERT INTO content_schema_migrations(version,checksum,state,completed_steps,ddl_hashes) VALUES(5,?,'dirty',0,'{}')", [digest(sql)]);
  for (const steps of [0, 1]) {
    await f.pool.execute("UPDATE content_schema_migrations SET state='dirty',completed_steps=? WHERE version=5", [steps]);
    assert.equal((await schema.contentSchemaStatus(f.pool, directory)).state, "dirty");
    await assert.rejects(schema.assertContentReady(f.pool), { code: "CONTENT_NOT_READY" });
    await assert.rejects(schema.migrateContent(f.pool, directory), /Dirty content schema/);
    await schema.migrateContent(f.pool, directory, { resumeDirty: true });
    assert.equal((await schema.contentSchemaStatus(f.pool, directory)).state, "complete");
    await assert.doesNotReject(schema.assertContentReady(f.pool));
  }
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

test("fifth assets reject a gap, wrong name, unknown future file and malformed ALTER before DDL", async (t) => {
  const f = await createDatabaseFixture(t);
  const { migrateContent } = await import("../dist/content/schema.js");
  for (const mutate of [
    (dir) => rm(resolve(dir, "004_customers_inventory.sql")),
    (dir) => rename(resolve(dir, "005_product_seo_en.sql"), resolve(dir, "005_wrong.sql")),
    (dir) => writeFile(resolve(dir, "006_future.sql"), "SELECT 1;"),
    (dir) => writeFile(resolve(dir, "005_product_seo_en.sql"), ""),
    (dir) => writeFile(resolve(dir, "005_product_seo_en.sql"), "ALTER TABLE customers ADD COLUMN bad INT;"),
    (dir) => writeFile(resolve(dir, "005_product_seo_en.sql"), "ALTER TABLE products ADD COLUMN bad INT;SELECT 1;"),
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
