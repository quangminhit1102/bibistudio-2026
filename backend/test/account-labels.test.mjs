import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { createAuthFixture } from "./helpers/auth.mjs";
import { createContentService } from "../dist/content/service.js";
import { createHomepageService } from "../dist/homepage/service.js";
import { listAudit } from "../dist/audit/service.js";
import { migrateContent } from "../dist/content/schema.js";
import { HOME_HERO_BLOCK_ID } from "../dist/homepage/definitions.js";

async function setup(t) {
  const f = await createAuthFixture(t, { visitorHistory: false });
  await migrateContent(f.pool, resolve("backend/content-migrations"));
  const grant = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
  const actor = await f.auth.authenticate(grant.accessToken);
  await f.pool.query("INSERT INTO roles(id,name) VALUES ('label-reader','Reader')");
  await f.pool.query(
    "INSERT INTO role_permissions(role_id,permission_id) SELECT 'label-reader',code FROM permissions WHERE code IN ('post.view','audit.view','hero.view')",
  );
  const user = await f.auth.login({ username: "user01", password: f.secrets.userPassword });
  await f.pool.execute("INSERT INTO user_roles(user_id,role_id) VALUES (?,'label-reader')", [
    user.profile.id,
  ]);
  const reader = await f.auth.authenticate(user.accessToken);
  assert.ok(!reader.principal.permissions.includes("account.view"));
  return { ...f, actor, reader, service: createContentService(f.pool, f.clock) };
}

test("post labels round-trip without account permission, refresh after rename and keep author IDs", async (t) => {
  const { pool, service, actor, reader } = await setup(t);
  const authorId = reader.principal.id;
  await pool.execute("UPDATE users SET display_name='Người viết khác' WHERE id=?", [authorId]);
  const first = await service.createPost(
    { title: "Một", slug: "one", content: "Nội dung", authorId },
    actor,
  );
  assert.equal(first.authorId, authorId);
  assert.equal(first.authorLabel, "Người viết khác");
  await service.createPost({ title: "Hai", slug: "two", content: "Nội dung" }, actor);
  const page = await service.listPosts({}, reader);
  assert.equal(page.items.length, 2);
  assert.equal(page.items.find((row) => row.id === first.id).authorLabel, "Người viết khác");
  await pool.execute("UPDATE users SET display_name='' WHERE id=?", [authorId]);
  assert.equal((await service.getPost(first.id, reader)).authorLabel, "user01");
  const updated = await service.updatePost(first.id, { title: "Đổi tên" }, first.revision, actor);
  assert.equal(updated.authorLabel, "user01");
  const [[stored]] = await pool.execute("SELECT author_id FROM posts WHERE id=?", [first.id]);
  assert.equal(stored.author_id, authorId);
  assert.equal((await service.listPosts({ search: "absent" }, reader)).items.length, 0);
  await assert.rejects(service.getPost(randomUUID(), reader), { status: 404 });
});

test("audit actors and Hero metadata resolve other users without account permission", async (t) => {
  const { pool, clock, actor, reader } = await setup(t);
  await pool.execute("UPDATE users SET display_name='Quản trị nội dung' WHERE id=?", [
    actor.principal.id,
  ]);
  const hero = createHomepageService({ pool, clock });
  const slide = await hero.createSlide(
    { blockId: HOME_HERO_BLOCK_ID, title: "Ảnh", imageDesktop: "/catalogue/test.jpg" },
    actor,
  );
  assert.equal(slide.createdByLabel, "Quản trị nội dung");
  const detail = await hero.getSlide(slide.id, reader);
  assert.equal(detail.createdByLabel, "Quản trị nội dung");
  assert.equal(detail.updatedByLabel, "Quản trị nội dung");
  const slides = await hero.listSlides({ blockId: HOME_HERO_BLOCK_ID }, reader);
  assert.equal(slides.items[0].createdByLabel, "Quản trị nội dung");
  const audit = await listAudit(
    pool,
    clock,
    { page: 1, pageSize: 100, search: "homepage.slide.create" },
    reader,
  );
  assert.equal(audit.items[0].actorId, actor.principal.id);
  assert.equal(audit.items[0].actorLabel, "Quản trị nội dung");
  await pool.execute("UPDATE users SET display_name='' WHERE id=?", [actor.principal.id]);
  assert.equal((await hero.getSlide(slide.id, reader)).createdByLabel, "admin");
  await pool.execute("UPDATE hero_slides SET updated_by=NULL WHERE id=?", [slide.id]);
  assert.equal((await hero.getSlide(slide.id, reader)).updatedByLabel, "—");
  await pool.execute(
    "INSERT INTO audit_logs(actor_id,action,target_type,target_id,metadata,created_at) VALUES (NULL, 'missing.actor',NULL,NULL,NULL,?)",
    [clock.now()],
  );
  assert.equal(
    (await listAudit(pool, clock, { page: 1, pageSize: 10, search: "missing.actor" }, reader))
      .items[0].actorLabel,
    "—",
  );
});

test("audit search matches account names and usernames before counting and paging", async (t) => {
  const { pool, clock, actor, reader } = await setup(t);
  const name = "Người duyệt %_=";
  await pool.execute("UPDATE users SET display_name=? WHERE id=?", [name, actor.principal.id]);
  for (let i = 0; i < 3; i++)
    await pool.execute(
      "INSERT INTO audit_logs(actor_id,action,created_at) VALUES (?, 'label.search', ?)",
      [actor.principal.id, clock.now()],
    );
  const [[{ total }]] = await pool.execute(
    "SELECT COUNT(*) total FROM audit_logs WHERE actor_id=?",
    [actor.principal.id],
  );
  const search = (term, page = 1) =>
    listAudit(pool, clock, { page, pageSize: 1, search: term }, reader);
  const found = await search("Người duyệt");
  assert.equal(found.total, Number(total));
  assert.equal(found.items.length, 1);
  assert.equal(found.items[0].actorLabel, name);
  assert.equal((await search("%_=")).total, Number(total));
  assert.equal((await search("admin")).total, Number(total));
  const second = await search("Người duyệt", 2);
  assert.equal(second.total, found.total);
  assert.notEqual(second.items[0].id, found.items[0].id);
  assert.equal((await search("absent actor")).total, 0);
  await pool.execute("UPDATE users SET display_name='' WHERE id=?", [actor.principal.id]);
  assert.equal((await search("admin")).items[0].actorLabel, "admin");
});

test("identity label lookup batches unique IDs once and skips empty input", async (t) => {
  const { pool, actor } = await setup(t);
  const { resolveAccountLabels } = await import("../dist/accounts/repository.js");
  const connection = await pool.getConnection();
  t.after(() => connection.release());
  const original = connection.execute.bind(connection);
  let queries = 0;
  connection.execute = (...args) => {
    queries++;
    return original(...args);
  };
  assert.equal((await resolveAccountLabels(connection, [])).size, 0);
  assert.equal(queries, 0);
  const missing = randomUUID();
  const names = await resolveAccountLabels(connection, [
    actor.principal.id,
    actor.principal.id,
    missing,
    null,
  ]);
  assert.equal(queries, 1);
  assert.equal(names.size, 2);
  assert.equal(names.get(actor.principal.id), actor.principal.displayName);
  assert.equal(names.get(missing), "Tài khoản đã xóa");
});
