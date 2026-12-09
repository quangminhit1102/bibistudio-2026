import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { createAuthFixture } from "./helpers/auth.mjs";
import { migrateContent, contentSchemaStatus } from "../dist/content/schema.js";
test("designer migration is additive and idempotent with nullable design and legacy layout storage", async (t) => {
  const f = await createAuthFixture(t, { visitorHistory: false });
  const directory = resolve("backend/content-migrations");
  await migrateContent(f.pool, directory);
  const [columns] = await f.pool.query(
    "SELECT IS_NULLABLE FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='hero_slides' AND column_name='design'",
  );
  assert.equal(columns.length, 1);
  assert.equal(columns[0].IS_NULLABLE, "YES");
  await migrateContent(f.pool, directory);
  assert.equal((await contentSchemaStatus(f.pool, directory)).state, "complete");
  const [[count]] = await f.pool.query(
    "SELECT COUNT(*) n FROM content_schema_migrations WHERE version=8 AND state='complete'",
  );
  assert.equal(count.n, 1);
});
