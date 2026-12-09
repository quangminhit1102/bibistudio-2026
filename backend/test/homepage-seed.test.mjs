import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createAuthFixture } from "./helpers/auth.mjs";
import seed from "../dist/content/seed.js";
import definitions from "../dist/homepage/definitions.js";

import heroSeed from "../dist/content/homepage-hero.generated.js";

const data = JSON.parse(await readFile(new URL("../content-seed.json", import.meta.url), "utf8"));
data.homepageHero = heroSeed.default ?? heroSeed;
const snapshot = async (pool) => {
  const [blocks] = await pool.query("SELECT * FROM page_blocks ORDER BY id");
  const [slides] = await pool.query("SELECT * FROM hero_slides ORDER BY position,id");
  return { blocks, slides };
};
test("custom seed designs use rollback-compatible layout storage and serialized JSON", async (t) => {
  const f = await createAuthFixture(t, { content: true, visitorHistory: false });
  const value = structuredClone(data);
  value.homepageHero.settings.layout = "custom";
  value.homepageHero.slides[0].design = {
    v: 1,
    overlay: { color: "#000", opacity: 0.4 },
    contentWidth: "md",
    padding: "md",
    elements: [],
  };
  await seed.seedContent(f.pool, value);
  const rows = await snapshot(f.pool);
  const settings =
    typeof rows.blocks[0].settings === "string"
      ? JSON.parse(rows.blocks[0].settings)
      : rows.blocks[0].settings;
  assert.equal(settings.layout, "fullwidth");
  assert.equal(rows.blocks[0].custom_layout_revision, rows.blocks[0].revision);
  const design =
    typeof rows.slides[0].design === "string"
      ? JSON.parse(rows.slides[0].design)
      : rows.slides[0].design;
  assert.deepEqual(design, value.homepageHero.slides[0].design);
});
test("site hero first run, replay, edits, deleted slides and concurrent seeds are one-shot", async (t) => {
  const f = await createAuthFixture(t, { content: true, visitorHistory: false });
  assert.deepEqual(await snapshot(f.pool), { blocks: [], slides: [] });
  const results = await Promise.all(
    Array.from({ length: 3 }, () => seed.seedContent(f.pool, data)),
  );
  assert.equal(
    results.reduce((sum, count) => sum + count, 0),
    6,
  );
  const first = await snapshot(f.pool);
  assert.equal(first.blocks.length, 1);
  assert.equal(first.blocks[0].id, definitions.HOME_HERO_BLOCK_ID);
  assert.equal(first.blocks[0].enabled, 1);
  const settings =
    typeof first.blocks[0].settings === "string"
      ? JSON.parse(first.blocks[0].settings)
      : first.blocks[0].settings;
  assert.deepEqual(settings, data.homepageHero.settings);
  assert.equal(settings.arrows, true);
  assert.equal(first.slides.length, 5);
  assert.deepEqual(
    first.slides.map((slide) => slide.image_desktop),
    data.homepageHero.slides.map((slide) => slide.imageDesktop),
  );
  assert(
    first.slides.every(
      (slide) =>
        slide.active === 1 &&
        slide.alt_en &&
        slide.title_en &&
        slide.primary_url === "/collections" &&
        slide.secondary_url === "/products",
    ),
  );
  assert.equal(await seed.seedContent(f.pool, data), 0);
  assert.deepEqual(await snapshot(f.pool), first);
  await f.pool.query("UPDATE hero_slides SET title='Minh edit' WHERE position=0");
  const edited = await snapshot(f.pool);
  await seed.seedContent(f.pool, data);
  assert.deepEqual(await snapshot(f.pool), edited);
  await f.pool.query("DELETE FROM hero_slides");
  await seed.seedContent(f.pool, data);
  assert.deepEqual((await snapshot(f.pool)).slides, []);
  assert.deepEqual((await snapshot(f.pool)).blocks, first.blocks);
});
test("existing canonical block, including an empty disabled block, is never updated", async (t) => {
  const f = await createAuthFixture(t, { content: true, visitorHistory: false });
  await f.pool.execute(
    "INSERT INTO page_blocks(id,page_key,block_type,enabled,settings,created_at,updated_at) VALUES(?,'/','hero_slider',0,?,NOW(3),NOW(3))",
    [definitions.HOME_HERO_BLOCK_ID, JSON.stringify(definitions.heroDefaults)],
  );
  const before = await snapshot(f.pool);
  assert.equal(await seed.seedContent(f.pool, data), 0);
  assert.deepEqual(await snapshot(f.pool), before);
});
test("blank site without a hero payload creates no block or slides", async (t) => {
  const f = await createAuthFixture(t, { content: true, visitorHistory: false });
  const { homepageHero: _hero, ...blank } = data;
  await seed.seedContent(f.pool, blank);
  assert.deepEqual(await snapshot(f.pool), { blocks: [], slides: [] });
});
test("invalid hero seed rolls back the whole block/slide transaction", async (t) => {
  const f = await createAuthFixture(t, { content: true, visitorHistory: false });
  const invalid = structuredClone(data);
  invalid.homepageHero.slides[4].imageDesktop = "//unsafe.example/file.jpg";
  await assert.rejects(seed.seedContent(f.pool, invalid));
  assert.deepEqual(await snapshot(f.pool), { blocks: [], slides: [] });
});
