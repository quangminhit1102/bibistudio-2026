import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { createAuthFixture } from "./helpers/auth.mjs";
import { migrateContent } from "../dist/content/schema.js";
import { createHomepageService } from "../dist/homepage/service.js";
import { reorderInputSchema } from "../dist/homepage/order-service.js";
import { HOME_HERO_BLOCK_ID as blockId, heroStatus } from "../dist/homepage/definitions.js";

async function fixture(t, options = {}) {
  const f = await createAuthFixture(t, { visitorHistory: false });
  await migrateContent(f.pool, resolve("backend/content-migrations"));
  const grant = await f.auth.login({ username: "admin", password: f.secrets.masterPassword }),
    actor = await f.auth.authenticate(grant.accessToken);
  const service = createHomepageService({ pool: f.pool, clock: f.clock, ...options });
  const create = (extra = {}) =>
    service.createSlide(
      { blockId, title: "Tiêu đề", imageDesktop: "/catalogue/hero.webp", ...extra },
      actor,
    );
  const snapshot = async () => {
    const [slides] = await f.pool.query("SELECT * FROM hero_slides ORDER BY id"),
      [blocks] = await f.pool.query("SELECT * FROM page_blocks ORDER BY id"),
      [audit] = await f.pool.query("SELECT * FROM audit_logs ORDER BY id");
    return { slides, blocks, audit };
  };
  return { ...f, actor, service, create, snapshot };
}
test("duplicate copies bilingual fields but resets publication/tracking and appends", async (t) => {
  const f = await fixture(t),
    original = await f.create({
      active: true,
      titleEn: "English",
      subtitleEn: "Subtitle",
      descriptionEn: "Details",
      primaryText: "Xem",
      primaryTextEn: "View",
      primaryUrl: "/products",
      imageTablet: "/tablet.webp",
      imageMobile: "/mobile.webp",
      altEn: "Alternative",
      imageTitleEn: "Image",
      trackingKey: "launch:one",
      focalX: 12.345,
      focalY: 90,
      publishAt: "2026-01-01T00:00:00Z",
      expireAt: "2027-01-01T00:00:00Z",
    });
  const archived = await f.service.archiveSlide(original.id, original.revision, f.actor),
    before = (await f.service.getBlock(blockId, f.actor)).revision;
  const copy = await f.service.duplicateSlide(archived.id, archived.revision, f.actor);
  assert.notEqual(copy.id, original.id);
  assert.equal(copy.revision, 1);
  assert.equal(copy.position, 1);
  assert.equal(copy.active, false);
  for (const key of ["archivedAt", "trackingKey", "publishAt", "expireAt"])
    assert.equal(copy[key], null);
  for (const key of [
    "title",
    "titleEn",
    "subtitleEn",
    "descriptionEn",
    "primaryText",
    "primaryTextEn",
    "primaryUrl",
    "imageDesktop",
    "imageTablet",
    "imageMobile",
    "altEn",
    "imageTitleEn",
    "focalX",
    "focalY",
  ])
    assert.equal(copy[key], original[key], key);
  assert.equal((await f.service.getBlock(blockId, f.actor)).revision, before + 1);
  const snap = await f.snapshot();
  await assert.rejects(f.service.duplicateSlide(archived.id, 1, f.actor), { status: 409 });
  assert.deepEqual(await f.snapshot(), snap);
});
test("archive/restore is non-destructive and preserves active flag and expired schedule", async (t) => {
  const f = await fixture(t),
    original = await f.create({ active: true, expireAt: "2026-01-01T00:00:00Z" });
  const archived = await f.service.archiveSlide(original.id, original.revision, f.actor);
  assert(archived.archivedAt);
  assert.equal(archived.active, true);
  assert.equal((await f.service.listSlides({ blockId, status: "archived" }, f.actor)).total, 1);
  assert.equal((await f.service.listSlides({ blockId, status: "expired" }, f.actor)).total, 0);
  const restored = await f.service.restoreSlide(archived.id, archived.revision, f.actor);
  assert.equal(restored.archivedAt, null);
  assert.equal(restored.expireAt, original.expireAt);
  assert.equal(restored.active, true);
  assert.equal(heroStatus(restored, f.clock.now()), "expired");
  assert.equal((await f.service.listSlides({ blockId, status: "expired" }, f.actor)).total, 1);
  await assert.rejects(f.service.restoreSlide(restored.id, archived.revision, f.actor), {
    status: 409,
  });
});
test("full reorder includes inactive/archived rows, updates changed revisions and is atomic on bad scopes", async (t) => {
  const f = await fixture(t),
    a = await f.create(),
    b = await f.create({ active: true }),
    c = await f.create();
  await f.service.archiveSlide(c.id, c.revision, f.actor);
  const block = await f.service.getBlock(blockId, f.actor),
    before = await f.snapshot();
  for (const ids of [
    [a.id, b.id],
    [a.id, b.id, c.id, randomUUID()],
    [a.id, a.id, c.id],
    [a.id, b.id, randomUUID()],
  ]) {
    await assert.rejects(
      f.service.reorderSlides({ blockId, revision: block.revision, ids }, f.actor),
      (e) => [400, 409].includes(e.status),
    );
    assert.deepEqual(await f.snapshot(), before);
  }
  await assert.rejects(
    f.service.reorderSlides(
      { blockId: randomUUID(), revision: block.revision, ids: [a.id, b.id, c.id] },
      f.actor,
    ),
    { status: 404 },
  );
  assert.deepEqual(await f.snapshot(), before);
  const result = await f.service.reorderSlides(
    { blockId, revision: block.revision, ids: [c.id, b.id, a.id] },
    f.actor,
  );
  assert.deepEqual(
    result.slides.map((x) => [x.id, x.position]),
    [
      [c.id, 0],
      [b.id, 1],
      [a.id, 2],
    ],
  );
  assert.equal(result.block.revision, block.revision + 1);
  const old = new Map(before.slides.map((row) => [row.id, row]));
  for (const row of result.slides)
    assert.equal(row.revision, old.get(row.id).revision + (row.id === b.id ? 0 : 1));
  const after = await f.snapshot();
  await assert.rejects(
    f.service.reorderSlides(
      { blockId, revision: block.revision, ids: [a.id, b.id, c.id] },
      f.actor,
    ),
    { status: 409 },
  );
  assert.deepEqual(await f.snapshot(), after);
});
test("a concurrent insertion invalidates a stale full scope; simultaneous reorder has exactly one winner", async (t) => {
  const f = await fixture(t),
    a = await f.create(),
    b = await f.create(),
    block = await f.service.getBlock(blockId, f.actor);
  await f.create();
  const before = await f.snapshot();
  await assert.rejects(
    f.service.reorderSlides({ blockId, revision: block.revision, ids: [b.id, a.id] }, f.actor),
    { status: 409 },
  );
  assert.deepEqual(await f.snapshot(), before);
  const rows = (await f.service.listSlides({ blockId }, f.actor)).items,
    revision = (await f.service.getBlock(blockId, f.actor)).revision,
    ids = rows.map((r) => r.id);
  const results = await Promise.allSettled([
    f.service.reorderSlides({ blockId, revision, ids: [...ids].reverse() }, f.actor),
    f.service.reorderSlides({ blockId, revision, ids }, f.actor),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.find((r) => r.status === "rejected").reason.status, 409);
});
test("manual positions move over the full scope and deletions keep dense order and revisions", async (t) => {
  const f = await fixture(t),
    a = await f.create(),
    b = await f.create(),
    c = await f.create(),
    block = await f.service.getBlock(blockId, f.actor);
  const edited = await f.service.updateSlide(c.id, { position: 0 }, c.revision, f.actor);
  assert.equal(edited.position, 0);
  assert.equal(edited.revision, c.revision + 1);
  let list = (await f.service.listSlides({ blockId }, f.actor)).items;
  assert.deepEqual(
    list.map((r) => r.id),
    [c.id, a.id, b.id],
  );
  assert.deepEqual(
    list.map((r) => r.position),
    [0, 1, 2],
  );
  assert(list.every((r) => r.revision === 2));
  assert.equal((await f.service.getBlock(blockId, f.actor)).revision, block.revision + 1);
  const inserted = await f.create({ position: 1 });
  list = (await f.service.listSlides({ blockId }, f.actor)).items;
  assert.deepEqual(
    list.map((r) => r.id),
    [c.id, inserted.id, a.id, b.id],
  );
  await f.service.deleteSlide(c.id, edited.revision, f.actor);
  list = (await f.service.listSlides({ blockId }, f.actor)).items;
  assert.deepEqual(
    list.map((r) => r.position),
    [0, 1, 2],
  );
  assert.deepEqual(
    list.map((r) => r.id),
    [inserted.id, a.id, b.id],
  );
});
test("empty existing scope can reorder, absent scope is not materialized and empty bulk is invalid", async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.service.reorderSlides({ blockId, revision: 0, ids: [] }, f.actor));
  assert.equal((await f.pool.query("SELECT COUNT(*) n FROM page_blocks"))[0][0].n, 0);
  const a = await f.create();
  await f.service.deleteSlide(a.id, a.revision, f.actor);
  const block = await f.service.getBlock(blockId, f.actor);
  const result = await f.service.reorderSlides(
    { blockId, revision: block.revision, ids: [] },
    f.actor,
  );
  assert.deepEqual(result.slides, []);
  await assert.rejects(f.service.bulkSlides({ action: "enable", records: [] }, f.actor), {
    status: 400,
  });
});
test("bulk keeps successful items and reports stale/missing/forbidden after mid-batch permission revocation", async (t) => {
  const f = await fixture(t),
    a = await f.create(),
    b = await f.create(),
    c = await f.create(),
    missing = randomUUID();
  const grant = await f.auth.login({ username: "user01", password: f.secrets.userPassword });
  await f.pool.query("INSERT INTO roles(id,name) VALUES ('hero-bulk','Hero bulk')");
  await f.pool.query(
    "INSERT INTO role_permissions(role_id,permission_id) VALUES ('hero-bulk','homepage.update'),('hero-bulk','homepage.view')",
  );
  await f.pool.execute("INSERT INTO user_roles(user_id,role_id) VALUES (?,'hero-bulk')", [
    grant.profile.id,
  ]);
  const actor = await f.auth.authenticate(grant.accessToken);
  await f.pool.query(
    "CREATE TRIGGER revoke_hero_bulk AFTER UPDATE ON hero_slides FOR EACH ROW DELETE FROM role_permissions WHERE role_id='hero-bulk'",
  );
  const result = await f.service.bulkSlides(
    {
      action: "enable",
      records: [
        { id: a.id, revision: 99 },
        { id: missing, revision: 1 },
        { id: b.id, revision: b.revision },
        { id: c.id, revision: c.revision },
      ],
    },
    actor,
  );
  assert.equal(result.updated, 1);
  assert.deepEqual(
    result.failures.map((r) => [r.id, r.status]),
    [
      [a.id, 409],
      [missing, 404],
      [c.id, 403],
    ],
  );
  assert.equal((await f.service.getSlide(b.id, f.actor)).active, true);
  assert.equal((await f.service.getSlide(c.id, f.actor)).active, false);
});

test("foreign stored IDs and a failure after earlier position writes cannot partially reorder", async (t) => {
  const f = await fixture(t),
    a = await f.create(),
    b = await f.create(),
    c = await f.create(),
    foreignBlock = randomUUID(),
    foreignSlide = randomUUID();
  await f.pool.execute(
    "INSERT INTO page_blocks(id,page_key,block_type,settings,created_at,updated_at) VALUES(?,'/other','future','{}',UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))",
    [foreignBlock],
  );
  await f.pool.execute(
    "INSERT INTO hero_slides(id,block_id,title,image_desktop,created_at,updated_at) VALUES(?,?,'Foreign','/other.webp',UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))",
    [foreignSlide, foreignBlock],
  );
  const block = await f.service.getBlock(blockId, f.actor),
    before = await f.snapshot();
  await assert.rejects(
    f.service.reorderSlides(
      { blockId, revision: block.revision, ids: [a.id, b.id, foreignSlide] },
      f.actor,
    ),
    { status: 409 },
  );
  assert.deepEqual(await f.snapshot(), before);
  await assert.rejects(f.service.getSlide(foreignSlide, f.actor), { status: 404 });
  const last = [a.id, b.id, c.id].sort().at(-1);
  await f.pool.query(
    `CREATE TRIGGER fail_last_order_update BEFORE UPDATE ON hero_slides FOR EACH ROW SET NEW.title=IF(NEW.id='${last}',NULL,NEW.title)`,
  );
  await assert.rejects(
    f.service.reorderSlides(
      { blockId, revision: block.revision, ids: [b.id, c.id, a.id] },
      f.actor,
    ),
  );
  assert.deepEqual(await f.snapshot(), before);
});

test("bulk delete does not make later selected revisions stale through its own compaction", async (t) => {
  const f = await fixture(t),
    a = await f.create(),
    b = await f.create(),
    c = await f.create(),
    d = await f.create();
  const result = await f.service.bulkSlides(
    {
      action: "delete",
      records: [
        { id: a.id, revision: a.revision },
        { id: c.id, revision: c.revision },
        { id: b.id, revision: 99 },
        { id: d.id, revision: d.revision },
      ],
    },
    f.actor,
  );
  assert.equal(result.updated, 3);
  assert.deepEqual(
    result.failures.map((r) => [r.id, r.status]),
    [[b.id, 409]],
  );
  const remaining = (await f.service.listSlides({ blockId }, f.actor)).items;
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].id, b.id);
  assert.equal(remaining[0].position, 0);
});

test("full-scope order is not page-limited and racing creation/reorder stays linearizable", async (t) => {
  assert.equal(
    reorderInputSchema.safeParse({
      blockId,
      revision: 1,
      ids: Array.from({ length: 2001 }, () => randomUUID()),
    }).success,
    true,
  );
  const f = await fixture(t),
    a = await f.create(),
    b = await f.create(),
    before = await f.service.getBlock(blockId, f.actor);
  const [created, reordered] = await Promise.allSettled([
    f.create(),
    f.service.reorderSlides({ blockId, revision: before.revision, ids: [b.id, a.id] }, f.actor),
  ]);
  assert.equal(created.status, "fulfilled");
  if (reordered.status === "rejected") assert.equal(reordered.reason.status, 409);
  const rows = (await f.service.listSlides({ blockId }, f.actor)).items;
  assert.deepEqual(
    rows.map((r) => r.position),
    [0, 1, 2],
  );
  assert.deepEqual(
    rows.map((r) => r.id),
    [...(reordered.status === "fulfilled" ? [b.id, a.id] : [a.id, b.id]), created.value.id],
  );
  assert.equal(
    (await f.service.getBlock(blockId, f.actor)).revision,
    before.revision + (reordered.status === "fulfilled" ? 2 : 1),
  );
});

test("archive/restore no-ops preserve revisions, timestamps and audit; stale tokens still conflict", async (t) => {
  const f = await fixture(t),
    a = await f.create();
  let before = await f.snapshot();
  assert.deepEqual(await f.service.restoreSlide(a.id, a.revision, f.actor), a);
  assert.deepEqual(await f.snapshot(), before);
  const archived = await f.service.archiveSlide(a.id, a.revision, f.actor);
  before = await f.snapshot();
  f.clock.advance(1000);
  assert.deepEqual(await f.service.archiveSlide(a.id, archived.revision, f.actor), archived);
  assert.deepEqual(await f.snapshot(), before);
  await assert.rejects(f.service.archiveSlide(a.id, a.revision, f.actor), { status: 409 });
  assert.equal(
    reorderInputSchema.safeParse({
      blockId,
      revision: 1,
      ids: Array.from({ length: 3001 }, () => randomUUID()),
    }).success,
    false,
  );
});

test("unexpected bulk failures are logged safely and returned per item without exposing internals", async (t) => {
  const errors = [],
    f = await fixture(t, { logger: { error: (...args) => errors.push(args) } }),
    a = await f.create();
  await f.pool.query(
    "CREATE TRIGGER fail_bulk BEFORE UPDATE ON hero_slides FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='private SQL detail'",
  );
  const result = await f.service.bulkSlides(
    { action: "enable", records: [{ id: a.id, revision: a.revision }] },
    f.actor,
  );
  assert.equal(result.failures[0].status, 503);
  assert(!JSON.stringify(result).includes("private SQL detail"));
  assert.equal(errors.length, 1);
  assert.equal(errors[0][1].id, a.id);
  assert.equal(errors[0][1].code, "ER_SIGNAL_EXCEPTION");
});
