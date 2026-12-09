import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir, mkdtemp, copyFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createDatabaseFixture } from "./helpers/database.mjs";
import { migrate } from "../dist/db/migrate.js";

test("hero migration maps every legacy grant additively, preserves full access and is idempotent", async (t) => {
  const { pool } = await createDatabaseFixture(t);
  const directory = resolve("backend/migrations");
  const previous = await mkdtemp(join(tmpdir(), "hero-identity-prefix-"));
  t.after(() => rm(previous, { recursive: true, force: true }));
  for (const name of await readdir(directory))
    if (/^00[1-5]_/.test(name)) await copyFile(join(directory, name), join(previous, name));
  await migrate(pool, previous);
  const mapping = {
    view: ["view"],
    create: ["create"],
    update: ["update", "design", "publish"],
    delete: ["delete"],
  };
  for (const action of Object.keys(mapping)) {
    await pool.execute("INSERT INTO permissions(id,code,description) VALUES (?,?,?)", [
      "old-" + action,
      "homepage." + action,
      action,
    ]);
    await pool.execute("INSERT INTO roles(id,name) VALUES (?,?)", [action, action]);
    await pool.execute("INSERT INTO role_permissions(role_id,permission_id) VALUES (?,?)", [
      action,
      "old-" + action,
    ]);
  }
  await pool.query(
    "INSERT INTO roles(id,name,full_access) VALUES ('full','Full',1),('empty','Empty',0)",
  );
  await pool.query(
    "INSERT INTO role_permissions(role_id,permission_id) VALUES ('full','old-update')",
  );
  assert.deepEqual(await migrate(pool, directory), { version: 6, applied: [6] });
  const grants = async () =>
    (
      await pool.query(
        "SELECT role_id,permission_id FROM role_permissions ORDER BY role_id,permission_id",
      )
    )[0];
  const first = await grants();
  for (const [role, actions] of Object.entries(mapping)) {
    assert.deepEqual(
      first
        .filter((row) => row.role_id === role)
        .map((row) => row.permission_id)
        .sort(),
      [...actions.map((action) => "hero." + action), "old-" + role].sort(),
    );
  }
  assert.deepEqual(
    first.filter((row) => row.role_id === "full").map((row) => row.permission_id),
    ["old-update"],
  );
  assert.equal(first.filter((row) => row.role_id === "empty").length, 0);
  const sql = await readFile(join(directory, "006_hero_permissions.sql"), "utf8");
  for (const statement of sql
    .split(";")
    .map((value) => value.trim())
    .filter(Boolean))
    await pool.query(statement);
  assert.deepEqual(await grants(), first);
  assert.deepEqual(await migrate(pool, directory), { version: 6, applied: [] });
  await pool.query("UPDATE schema_migrations SET state='dirty' WHERE version=6");
  await assert.rejects(migrate(pool, directory), /Dirty schema/);
  assert.deepEqual(await migrate(pool, directory, { resumeDirty: true }), {
    version: 6,
    applied: [6],
  });
  assert.deepEqual(await grants(), first);
});
