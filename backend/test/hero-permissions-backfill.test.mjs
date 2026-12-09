import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createAuthFixture } from "./helpers/auth.mjs";
import { serve } from "./helpers/http.mjs";
import { migrateContent, contentSchemaStatus } from "../dist/content/schema.js";
import { seedContent } from "../dist/content/seed.js";
import { seedIdentity } from "../dist/db/seed.js";
import { readSchemaStatus } from "../dist/db/status.js";
import metadata from "../../ops/database-metadata.cjs";
import lifecycle from "../../ops/database-lifecycle.cjs";
import { createRoleService } from "../dist/roles/service.js";
import { prepareLocalContent } from "../../scripts/local-database.mjs";

const empty = { posts: [], products: [], productCategories: [], contentCategories: [] };
const directory = resolve("backend/content-migrations");
test("local setup migrates and seeds content, translating legacy grants once without undoing revocation", async (t) => {
  const f = await createAuthFixture(t, { visitorHistory: false });
  await f.pool.query("INSERT INTO roles(id,name) VALUES ('local-editor','Local editor')");
  await f.pool.query(
    "INSERT INTO role_permissions(role_id,permission_id) VALUES ('local-editor','homepage.update')",
  );
  await prepareLocalContent(f.pool);
  const grants = async () =>
    (
      await f.pool.query(
        "SELECT permission_id FROM role_permissions WHERE role_id='local-editor' ORDER BY permission_id",
      )
    )[0].map((row) => row.permission_id);
  assert.deepEqual(await grants(), [
    "hero.design",
    "hero.publish",
    "hero.update",
    "homepage.update",
  ]);
  assert.equal((await contentSchemaStatus(f.pool, directory)).state, "complete");
  assert.ok((await f.pool.query("SELECT id FROM products LIMIT 1"))[0].length);
  await f.pool.query(
    "DELETE FROM role_permissions WHERE role_id='local-editor' AND permission_id='hero.publish'",
  );
  await prepareLocalContent(f.pool);
  assert.deepEqual(await grants(), ["hero.design", "hero.update", "homepage.update"]);
  const [[role]] = await f.pool.query("SELECT revision FROM roles WHERE id='local-editor'");
  assert.equal(role.revision, 2);
});

async function fixture(t) {
  const f = await createAuthFixture(t, { visitorHistory: false });
  await migrateContent(f.pool, directory);
  for (const action of ["view", "create", "update", "delete"]) {
    await f.pool.execute("INSERT INTO roles(id,name) VALUES (?,?)", [action, action]);
    await f.pool.execute("INSERT INTO role_permissions(role_id,permission_id) VALUES (?,?)", [
      action,
      "homepage." + action,
    ]);
  }
  await f.pool.query(
    "INSERT INTO roles(id,name,full_access) VALUES ('full','Full',1),('empty','Empty',0)",
  );
  await f.pool.query(
    "INSERT INTO role_permissions(role_id,permission_id) VALUES ('full','homepage.update')",
  );
  const grants = async () =>
    (
      await f.pool.query(
        "SELECT role_id,permission_id FROM role_permissions ORDER BY role_id,permission_id",
      )
    )[0];
  const hashes = async () => {
    const [[row]] = await f.pool.query(
      "SELECT ddl_hashes FROM content_schema_migrations WHERE version=7",
    );
    return typeof row.ddl_hashes === "string" ? JSON.parse(row.ddl_hashes) : row.ddl_hashes;
  };
  return { ...f, grants, hashes };
}

test("one-shot content seed maps legacy grants without moving identity 5 or changing content checksums", async (t) => {
  const f = await fixture(t);
  const before = await contentSchemaStatus(f.pool, directory);
  const beforeHashes = await f.hashes();
  await seedContent(f.pool, empty);
  const grants = await f.grants();
  for (const [role, actions] of Object.entries({
    view: ["view"],
    create: ["create"],
    update: ["update", "design", "publish"],
    delete: ["delete"],
  })) {
    assert.deepEqual(
      grants
        .filter((r) => r.role_id === role)
        .map((r) => r.permission_id)
        .sort(),
      ["homepage." + role, ...actions.map((a) => "hero." + a)].sort(),
    );
  }
  assert.deepEqual(
    grants.filter((r) => r.role_id === "full").map((r) => r.permission_id),
    ["homepage.update"],
  );
  assert.equal(grants.filter((r) => r.role_id === "empty").length, 0);
  assert.deepEqual(await f.hashes(), { ...beforeHashes, _heroPermissionsBackfill: { schema: 1 } });
  assert.deepEqual(await contentSchemaStatus(f.pool, directory), before);
  const status = await readSchemaStatus(f.pool, resolve("backend/migrations"));
  const database = await metadata.createDatabaseMetadata(resolve("backend"));
  assert.equal(database.requiredMin, 5);
  assert.equal(database.compatibleMax, 5);
  assert.equal(status.version, 5);
  assert.equal(status.ready, true);
  lifecycle.assertRollbackCompatible({ database }, status);
  await f.pool.query(
    "DELETE FROM role_permissions WHERE role_id='update' AND permission_id='hero.publish'",
  );
  const revoked = await f.grants();
  await seedIdentity(f.pool, f.secrets);
  await Promise.all([seedContent(f.pool, empty), seedContent(f.pool, empty)]);
  assert.deepEqual(await f.grants(), revoked);
});

test("backfill invalidates pre-upgrade role editors and only bumps roles receiving grants once", async (t) => {
  const f = await fixture(t);
  const grant = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
  const actor = await f.auth.authenticate(grant.accessToken);
  const revisions = async () =>
    (await f.pool.query("SELECT id,revision FROM roles ORDER BY id"))[0];
  const before = await revisions();
  await Promise.all([seedContent(f.pool, empty), seedContent(f.pool, empty)]);
  const after = await revisions();
  for (const row of before)
    assert.equal(
      after.find((r) => r.id === row.id).revision,
      row.revision + (["view", "create", "update", "delete"].includes(row.id) ? 1 : 0),
    );
  const roles = createRoleService({ pool: f.pool, clock: f.clock });
  await assert.rejects(
    roles.setPermissions(
      "update",
      ["homepage.update"],
      before.find((r) => r.id === "update").revision,
      actor,
    ),
    (error) => error.code === "REVISION_CONFLICT" && error.status === 409,
  );
  assert(
    (await f.grants()).some((r) => r.role_id === "update" && r.permission_id === "hero.publish"),
  );
  await roles.setPermissions(
    "update",
    ["homepage.update"],
    after.find((r) => r.id === "update").revision,
    actor,
  );
  const revokedRevision = await revisions();
  await seedContent(f.pool, empty);
  assert.deepEqual(await revisions(), revokedRevision);
  assert.equal(
    (await f.grants()).filter((r) => r.role_id === "update" && r.permission_id.startsWith("hero."))
      .length,
    0,
  );
});

test("grant inserts and marker roll back with a failed content seed and retry once", async (t) => {
  const f = await fixture(t);
  const before = await f.grants(),
    hashes = await f.hashes();
  await assert.rejects(
    seedContent(f.pool, { ...empty, posts: [{ slug: "broken", title: null, content: "x" }] }),
  );
  assert.deepEqual(await f.grants(), before);
  assert.deepEqual(await f.hashes(), hashes);
  await Promise.all([seedContent(f.pool, empty), seedContent(f.pool, empty)]);
  assert.equal(
    (await f.grants()).filter((r) => r.role_id === "update" && r.permission_id === "hero.publish")
      .length,
    1,
  );
});

test("dirty content history and malformed one-shot markers fail closed", async (t) => {
  const f = await fixture(t),
    hashes = await f.hashes(),
    before = await f.grants();
  for (const marker of [null, [], {}, { schema: 2 }]) {
    await f.pool.execute("UPDATE content_schema_migrations SET ddl_hashes=? WHERE version=7", [
      JSON.stringify({ ...hashes, _heroPermissionsBackfill: marker }),
    ]);
    await assert.rejects(seedContent(f.pool, empty), /Invalid Hero permissions backfill marker/);
    assert.deepEqual(await f.grants(), before);
  }
  await f.pool.execute(
    "UPDATE content_schema_migrations SET state='dirty',ddl_hashes=? WHERE version=7",
    [JSON.stringify(hashes)],
  );
  await assert.rejects(seedContent(f.pool, empty), /completed content migration 007/);
});

test(
  "actual main release remains ready and preserves revocations and marker across rollback/forward seed",
  {
    skip:
      !process.env.BIBI_HERO_PERMISSIONS_ROLLBACK_RELEASE &&
      "Set BIBI_HERO_PERMISSIONS_ROLLBACK_RELEASE to built main 52c8e96",
  },
  async (t) => {
    const release = resolve(process.env.BIBI_HERO_PERMISSIONS_ROLLBACK_RELEASE);
    const manifest = JSON.parse(await readFile(join(release, "manifest.json"), "utf8"));
    assert.equal(manifest.sourceSha, "52c8e96a214d264bf9ba984ece0dc932fe6522d1");
    assert.equal(manifest.database.compatibleMax, 5);
    const load = async (name) =>
      (await import(pathToFileURL(join(release, "backend/dist", name)))).default;
    const [oldStatus, oldSeed, oldIdentity, oldApp] = await Promise.all(
      ["db/status.js", "content/seed.js", "db/seed.js", "app.js"].map(load),
    );
    const f = await fixture(t);
    await seedContent(f.pool, empty);
    await f.pool.query(
      "DELETE FROM role_permissions WHERE role_id='update' AND permission_id='hero.publish'",
    );
    const revoked = await f.grants(),
      hashes = await f.hashes();
    const status = await oldStatus.readSchemaStatus(f.pool, join(release, "backend/migrations"));
    lifecycle.assertRollbackCompatible(manifest, status);
    const base = await serve(
      t,
      oldApp.createApp(
        { releaseId: manifest.releaseId, sourceSha: manifest.sourceSha },
        { db: f.pool, config: f.config, clock: f.clock },
      ),
    );
    assert.equal((await fetch(base + "/api/ready")).status, 200);
    await oldIdentity.seedIdentity(f.pool, f.secrets);
    await oldSeed.seedContent(f.pool, empty);
    await seedIdentity(f.pool, f.secrets);
    await seedContent(f.pool, empty);
    assert.deepEqual(await f.grants(), revoked);
    assert.deepEqual(await f.hashes(), hashes);
  },
);
