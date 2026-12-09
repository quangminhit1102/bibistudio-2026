import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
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

test(
  "previous backend stays ready and reads the compatible fallback after designer migration",
  {
    skip:
      !process.env.BIBI_DESIGN_PREVIOUS_BACKEND &&
      "Set BIBI_DESIGN_PREVIOUS_BACKEND to main-3c3b822 backend",
  },
  async (t) => {
    const f = await createAuthFixture(t, { visitorHistory: false });
    await migrateContent(f.pool, resolve("backend/content-migrations"));
    const previous = process.env.BIBI_DESIGN_PREVIOUS_BACKEND;
    const oldSchema = await import(pathToFileURL(resolve(previous, "dist/content/schema.js")));
    const oldPublic = await import(
      pathToFileURL(resolve(previous, "dist/homepage/public-service.js"))
    );
    const oldSeed = await import(pathToFileURL(resolve(previous, "dist/content/seed.js")));
    const settings = {
      layout: "fullwidth",
      arrows: true,
      dots: true,
      autoplay: false,
      delayMs: 5000,
      effect: "fade",
      alignH: "left",
      alignV: "center",
    };
    const id = "00000000-0000-4000-8000-000000000001";
    await f.pool.execute(
      "INSERT INTO page_blocks(id,page_key,block_type,settings,enabled,custom_layout_revision,created_at,updated_at) VALUES (?,'/','hero_slider',?,1,1,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))",
      [id, JSON.stringify(settings)],
    );
    await f.pool.execute(
      "INSERT INTO hero_slides(id,block_id,title,image_desktop,active,design,created_at,updated_at) VALUES ('10000000-0000-4000-8000-000000000001',?,'Old copy','/image.jpg',1,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))",
      [
        id,
        JSON.stringify({
          v: 1,
          overlay: { color: "#000000", opacity: 0.5 },
          contentWidth: "md",
          padding: "md",
          elements: [],
        }),
      ],
    );
    await oldSchema.assertContentReady(f.pool);
    assert.equal(
      (await oldSchema.contentSchemaStatus(f.pool, resolve(previous, "content-migrations"))).state,
      "complete",
    );
    const publicData = await oldPublic
      .createHomepagePublicService({
        pool: f.pool,
        clock: f.clock,
        resolveImage: async () => ({
          url: "/image.jpg",
          width: 1920,
          height: 900,
          mime: "image/jpeg",
        }),
      })
      .getHomepage();
    assert.equal(publicData.blocks[0].settings.layout, "fullwidth");
    assert.equal(publicData.blocks[0].slides[0].title, "Old copy");
    assert.equal(publicData.blocks[0].slides[0].design, undefined);
    await oldSeed.seedContent(f.pool, {
      posts: [],
      products: [],
      productCategories: [],
      contentCategories: [],
    });
    const [[row]] = await f.pool.query("SELECT design FROM hero_slides LIMIT 1");
    assert.ok(row.design);
    const currentPublic = await import("../dist/homepage/public-service.js");
    const current = currentPublic.createHomepagePublicService({
      pool: f.pool,
      clock: f.clock,
      resolveImage: async () => ({
        url: "/image.jpg",
        width: 1920,
        height: 900,
        mime: "image/jpeg",
      }),
    });
    assert.equal((await current.getHomepage()).blocks[0].settings.layout, "custom");
    const oldService = await import(pathToFileURL(resolve(previous, "dist/homepage/service.js")));
    const admin = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
    const actor = await f.auth.authenticate(admin.accessToken);
    await oldService
      .createHomepageService({ pool: f.pool, clock: f.clock })
      .updateBlock(id, { settings, enabled: true, position: 0 }, 1, actor);
    assert.equal(
      (await current.getHomepage()).blocks[0].settings.layout,
      "fullwidth",
      "a legacy writer's explicit layout choice survives roll-forward",
    );
  },
);
