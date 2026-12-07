import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile, mkdtemp, rm, symlink } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { createAuthFixture } from "./helpers/auth.mjs";
import { serve } from "./helpers/http.mjs";
import { pngImage, jpegImage } from "./helpers/avatar-images.mjs";
import sharp from "sharp";
import { migrateContent } from "../dist/content/schema.js";
import { createHomepageService } from "../dist/homepage/service.js";
import {
  createHomepagePublicService,
  createHeroImageResolver,
} from "../dist/homepage/public-service.js";
import { HOME_HERO_BLOCK_ID as blockId, heroDefaults } from "../dist/homepage/definitions.js";

async function fixture(t) {
  const f = await createAuthFixture(t, { visitorHistory: false });
  await migrateContent(f.pool, resolve("backend/content-migrations"));
  const root = await mkdtemp(join(tmpdir(), "hero-public-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "catalogue"));
  await writeFile(join(root, "catalogue/hero.png"), pngImage(40, 60));
  await writeFile(join(root, "catalogue/tablet.jpg"), jpegImage(60, 40));
  const grant = await f.auth.login({ username: "admin", password: f.secrets.masterPassword }),
    actor = await f.auth.authenticate(grant.accessToken);
  const admin = createHomepageService({ pool: f.pool, clock: f.clock });
  const resolveImage = createHeroImageResolver({ pool: f.pool, publicImageRoot: root });
  const service = createHomepagePublicService({ pool: f.pool, clock: f.clock, resolveImage });
  const create = (extra = {}) =>
    admin.createSlide(
      {
        blockId,
        title: "Việt",
        titleEn: "  ",
        imageDesktop: "/catalogue/hero.png",
        active: true,
        ...extra,
      },
      actor,
    );
  return { ...f, root, actor, admin, service, create, resolveImage };
}

test("public resolver validates packaged WebP and recognizes uploaded WebP metadata", async (t) => {
  const f = await fixture(t),
    bytes = await sharp({ create: { width: 40, height: 60, channels: 3, background: "red" } })
      .webp()
      .toBuffer();
  await writeFile(join(f.root, "hero.webp"), bytes);
  await writeFile(join(f.root, "broken.webp"), bytes.subarray(0, bytes.length - 1));
  assert.deepEqual(await f.resolveImage("/hero.webp"), {
    url: "/hero.webp",
    width: 40,
    height: 60,
    mime: "image/webp",
  });
  assert.equal(await f.resolveImage("/broken.webp"), null);
  const id = randomUUID();
  await f.pool.execute(
    "INSERT INTO media(id,mime,size,width,height,path,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
    [id, "image/webp", bytes.length, 40, 60, "private-path", f.clock.now(), f.clock.now()],
  );
  assert.equal((await f.resolveImage(id)).mime, "image/webp");
});
test("public homepage is read-only and filters disabled, ineffective and unusable slides at exact UTC boundaries", async (t) => {
  const f = await fixture(t);
  assert.deepEqual((await f.service.getHomepage()).blocks, []);
  assert.equal((await f.pool.query("SELECT COUNT(*) n FROM page_blocks"))[0][0].n, 0);
  const a = await f.create({
    publishAt: f.clock.now().toISOString(),
    expireAt: new Date(+f.clock.now() + 1000).toISOString(),
    imageTablet: "/catalogue/tablet.jpg",
  });
  assert.deepEqual((await f.service.getHomepage()).blocks, []);
  let block = await f.admin.getBlock(blockId, f.actor);
  await f.admin.updateBlock(
    blockId,
    { enabled: true, position: 0, settings: heroDefaults },
    block.revision,
    f.actor,
  );
  await f.create({ active: false });
  await f.create({ publishAt: new Date(+f.clock.now() + 60000).toISOString() });
  await f.create({ expireAt: f.clock.now().toISOString() });
  const archived = await f.create();
  await f.admin.archiveSlide(archived.id, archived.revision, f.actor);
  await f.create({ imageDesktop: "/missing.png" });
  let result = await f.service.getHomepage();
  assert.equal(result.blocks.length, 1);
  assert.deepEqual(
    result.blocks[0].slides.map((x) => x.id),
    [a.id],
  );
  const slide = result.blocks[0].slides[0];
  assert.equal(slide.titleEn, "  ");
  assert.deepEqual(slide.desktop, {
    url: "/catalogue/hero.png",
    width: 40,
    height: 60,
    mime: "image/png",
  });
  assert.equal(slide.tablet.mime, "image/jpeg");
  assert.equal(slide.mobile, null);
  assert(!/createdBy|updatedBy|created_by|updated_by/.test(JSON.stringify(result)));
  assert.equal(result.generatedAt, f.clock.now().toISOString());
  f.clock.advance(1000);
  assert.deepEqual((await f.service.getHomepage()).blocks, []);
});
test("public images confine decoded real paths, reject aliases/traversal/malformed bytes and resolve uploaded metadata", async (t) => {
  const f = await fixture(t),
    outside = await mkdtemp(join(tmpdir(), "hero-outside-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, "secret.png"), pngImage());
  await symlink(outside, join(f.root, "escape"));
  await writeFile(join(f.root, "bad.png"), Buffer.from("not an image"));
  for (const ref of [
    "/../secret.png",
    "/%2e%2e/secret.png",
    "//example.test/a.png",
    "/escape/secret.png",
    "/bad.png",
    "/%E0%A4%A",
    "/a%5cb.png",
    "/catalogue/hero.png?x=1",
    "https://example.test/x.png",
  ])
    assert.equal(await f.resolveImage(ref), null, ref);
  const id = randomUUID();
  await f.pool.execute(
    "INSERT INTO media(id,mime,size,width,height,path,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
    [id, "image/png", 42, 120, 80, "private-path", f.clock.now(), f.clock.now()],
  );
  assert.deepEqual(await f.resolveImage(id), {
    url: "/api/media/" + id,
    width: 120,
    height: 80,
    mime: "image/png",
  });
  assert.equal(await f.resolveImage(randomUUID()), null);
});
test("HTTP homepage successes cache for 60 seconds, errors and authenticated drafts never cache", async (t) => {
  const f = await fixture(t);
  const { createApp } = await import("../dist/app.js");
  const base = await serve(
    t,
    createApp(
      { releaseId: "hero-public", sourceSha: "test" },
      {
        db: f.pool,
        config: f.config,
        clock: f.clock,
        content: {
          schemaDirectory: resolve("backend/content-migrations"),
          publicImageRoot: f.root,
        },
      },
    ),
  );
  let res = await fetch(base + "/api/public/homepage");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "public, max-age=60");
  assert.deepEqual((await res.json()).blocks, []);
  const grant = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
  res = await fetch(base + "/api/homepage/blocks/" + blockId, {
    headers: { Authorization: "Bearer " + grant.accessToken },
  });
  assert.equal(res.headers.get("cache-control"), "no-store");
  await f.pool.query("DROP TABLE hero_slides");
  await f.pool.query("DROP TABLE page_blocks");
  res = await fetch(base + "/api/public/homepage");
  assert.equal(res.status, 503);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert(!/table|SQL|page_blocks|hero_slides/i.test(await res.text()));
});

test("public ordering is stable and smaller corrupt images stay nullable without losing a valid desktop", async (t) => {
  const f = await fixture(t),
    a = await f.create({ imageTablet: "/broken.png", imageMobile: "/missing.jpg" }),
    b = await f.create();
  const block = await f.admin.getBlock(blockId, f.actor);
  await f.admin.updateBlock(
    blockId,
    { enabled: true, position: 0, settings: heroDefaults },
    block.revision,
    f.actor,
  );
  await f.pool.query("UPDATE hero_slides SET position=0");
  const result = await f.service.getHomepage();
  assert.deepEqual(
    result.blocks[0].slides.map((x) => x.id),
    [a.id, b.id].sort(),
  );
  assert(result.blocks[0].slides.every((x) => x.tablet === null && x.mobile === null));
  await f.pool.query("UPDATE hero_slides SET active=0");
  assert.deepEqual((await f.service.getHomepage()).blocks, []);
});
