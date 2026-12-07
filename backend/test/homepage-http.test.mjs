import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { createAuthFixture } from "./helpers/auth.mjs";
import { serve } from "./helpers/http.mjs";
import { createApp } from "../dist/app.js";
import express from "express";
import { homepageRoutes } from "../dist/homepage/routes.js";
import { createHomepageService } from "../dist/homepage/service.js";
import generatedHero from "../dist/content/homepage-hero.generated.js";
import { HOME_HERO_BLOCK_ID as blockId } from "../dist/homepage/definitions.js";

export async function homepageFixture(t) {
  const f = await createAuthFixture(t, { visitorHistory: false });
  const { migrateContent } = await import("../dist/content/schema.js");
  await migrateContent(f.pool, resolve("backend/content-migrations"));
  const base = await serve(
    t,
    createApp(
      { releaseId: "test", sourceSha: "test" },
      {
        db: f.pool,
        clock: f.clock,
        config: f.config,
        content: { schemaDirectory: resolve("backend/content-migrations") },
      },
    ),
  );
  const admin = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
  const user = await f.auth.login({ username: "user01", password: f.secrets.userPassword });
  await f.pool.query("INSERT INTO roles(id,name) VALUES ('hero-editor','Hero only')");
  await f.pool.query(
    "INSERT INTO role_permissions(role_id,permission_id) SELECT 'hero-editor',code FROM permissions WHERE code LIKE 'homepage.%'",
  );
  await f.pool.execute("INSERT INTO user_roles(user_id,role_id) VALUES (?,'hero-editor')", [
    user.profile.id,
  ]);
  const request = async (path, method = "GET", body, token = user.accessToken, headers = {}) => {
    const r = await fetch(base + "/api" + path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: f.config.allowedOrigins[0],
        "X-Bibi-Request": "1",
        "Content-Type": "application/json",
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: r.status, headers: r.headers, body: await r.json() };
  };
  return { ...f, base, admin, user, request };
}
export const heroInput = (extra = {}) => ({
  blockId,
  title: "Trang chủ",
  imageDesktop: "/catalogue/banner.webp",
  ...extra,
});

test("default import configures an existing empty block, audits, conflicts on any slides and permits explicit re-import", async (t) => {
  const f = await homepageFixture(t),
    path = `/homepage/blocks/${blockId}`;
  const saved = await f.request(path, "PUT", {
    revision: 0,
    enabled: false,
    position: 3,
    settings: { layout: "split" },
  });
  const endpoint = path + "/default-import";
  assert.deepEqual((await f.request(endpoint)).body, {
    available: true,
    eligible: true,
    slideCount: 5,
  });
  const imported = await f.request(endpoint, "POST", {});
  assert.equal(imported.status, 201);
  assert.equal(imported.body.imported, 5);
  assert.equal(imported.body.block.revision, saved.body.revision + 1);
  assert.equal(imported.body.block.enabled, true);
  assert.equal(imported.body.block.position, 3);
  assert.deepEqual(imported.body.block.settings, generatedHero.default.settings);
  const [rows] = await f.pool.query("SELECT * FROM hero_slides ORDER BY position");
  assert.equal(rows.length, 5);
  assert(rows.every((row) => row.active && row.created_by === f.user.profile.id));
  assert.deepEqual(
    rows.map((row) => row.image_desktop),
    generatedHero.default.slides.map((slide) => slide.imageDesktop),
  );
  await f.pool.query("UPDATE hero_slides SET active=0,archived_at=NOW(3)");
  assert.equal((await f.request(endpoint)).body.eligible, false);
  assert.equal((await f.request(endpoint, "POST", {})).status, 409);
  assert.equal((await f.pool.query("SELECT COUNT(*) n FROM hero_slides"))[0][0].n, 5);
  const [audit] = await f.pool.query(
    "SELECT * FROM audit_logs WHERE action='homepage.block.import-defaults'",
  );
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actor_id, f.user.profile.id);
  const listed = (await f.request(`/hero-slides?blockId=${blockId}`)).body.items;
  for (const row of listed) {
    const current = (await f.request(`/hero-slides/${row.id}`)).body;
    assert.equal(
      (await f.request(`/hero-slides/${row.id}`, "DELETE", { revision: current.revision })).status,
      200,
    );
  }
  assert.equal((await f.request(endpoint)).body.eligible, true);
  assert.equal((await f.request(endpoint, "POST", {})).status, 201);
});
test("concurrent default imports create one canonical block and exactly five slides", async (t) => {
  const f = await homepageFixture(t),
    endpoint = `/homepage/blocks/${blockId}/default-import`;
  const results = await Promise.all([
    f.request(endpoint, "POST", {}),
    f.request(endpoint, "POST", {}, f.admin.accessToken),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  assert.equal((await f.pool.query("SELECT COUNT(*) n FROM page_blocks"))[0][0].n, 1);
  assert.equal((await f.pool.query("SELECT COUNT(*) n FROM hero_slides"))[0][0].n, 5);
});
test("default import enforces permissions, browser guards and a fixed payload", async (t) => {
  const f = await homepageFixture(t),
    endpoint = `/homepage/blocks/${blockId}/default-import`;
  assert.equal((await f.request(endpoint, "POST", {}, "")).status, 401);
  assert.equal(
    (await f.request(endpoint, "POST", {}, f.user.accessToken, { Origin: "https://evil.test" }))
      .status,
    403,
  );
  assert.equal((await f.request(endpoint, "POST", { settings: { layout: "split" } })).status, 400);
  for (const permission of ["homepage.create", "homepage.update", "homepage.view"]) {
    await f.pool.execute(
      "DELETE FROM role_permissions WHERE role_id='hero-editor' AND permission_id=?",
      [permission],
    );
    assert.equal((await f.request(endpoint, "POST", {})).status, 403);
    await f.pool.execute(
      "INSERT INTO role_permissions(role_id,permission_id) VALUES ('hero-editor',?)",
      [permission],
    );
  }
  assert.equal((await f.pool.query("SELECT COUNT(*) n FROM page_blocks"))[0][0].n, 0);
});
test("blank site hides import eligibility and the POST endpoint returns 404", async (t) => {
  const f = await homepageFixture(t);
  const service = createHomepageService({ pool: f.pool, clock: f.clock, homepageHero: null });
  const app = express();
  app.use("/api", homepageRoutes({ service, auth: f.auth, config: f.config }));
  app.use((error, _req, res, _next) => res.status(error.status ?? 500).json({ code: error.code }));
  const base = await serve(t, app),
    endpoint = `/api/homepage/blocks/${blockId}/default-import`;
  const headers = {
    Authorization: `Bearer ${f.user.accessToken}`,
    Origin: f.config.allowedOrigins[0],
    "X-Bibi-Request": "1",
    "Content-Type": "application/json",
  };
  const status = await fetch(base + endpoint, { headers });
  assert.deepEqual(await status.json(), { available: false, eligible: false, slideCount: 0 });
  assert.equal((await fetch(base + endpoint, { method: "POST", headers, body: "{}" })).status, 404);
  assert.equal((await f.pool.query("SELECT COUNT(*) n FROM page_blocks"))[0][0].n, 0);
});
test("invalid default payload rolls back creation of the canonical block", async (t) => {
  const f = await homepageFixture(t);
  const payload = structuredClone(generatedHero.default);
  payload.slides[4].imageDesktop = "//unsafe.example/image.jpg";
  const service = createHomepageService({ pool: f.pool, clock: f.clock, homepageHero: payload });
  const actor = await f.auth.authenticate(f.admin.accessToken);
  await assert.rejects(service.importDefaults(blockId, actor));
  assert.equal((await f.pool.query("SELECT COUNT(*) n FROM page_blocks"))[0][0].n, 0);
  assert.equal((await f.pool.query("SELECT COUNT(*) n FROM hero_slides"))[0][0].n, 0);
});

test("homepage-only CRUD, virtual settings, revisions, audit and explicit EN clear", async (t) => {
  const f = await homepageFixture(t),
    path = `/homepage/blocks/${blockId}`;
  const absent = await f.request(path);
  assert.equal(absent.status, 200);
  assert.equal(absent.body.revision, 0);
  assert.equal(absent.body.enabled, false);
  assert.equal((await f.pool.query("SELECT COUNT(*) n FROM page_blocks"))[0][0].n, 0);
  assert.equal((await f.request("/hero-slides?blockId=" + blockId)).body.total, 0);
  const created = await f.request(
    "/hero-slides",
    "POST",
    heroInput({ titleEn: "English", descriptionEn: "Keep", focalX: 25.1234 }),
  );
  assert.equal(created.status, 201);
  const row = created.body;
  assert.equal(row.createdBy, f.user.profile.id);
  assert.equal(row.revision, 1);
  const block = (await f.request(path)).body;
  assert.equal(block.enabled, false);
  assert.equal((await f.pool.query("SELECT COUNT(*) n FROM page_blocks"))[0][0].n, 1);
  const edited = await f.request(`/hero-slides/${row.id}`, "PUT", {
    revision: row.revision,
    title: "Sửa",
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.titleEn, "English");
  assert.equal(edited.body.descriptionEn, "Keep");
  const cleared = await f.request(`/hero-slides/${row.id}`, "PUT", {
    revision: edited.body.revision,
    titleEn: "",
  });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.titleEn, "");
  assert.equal(
    (await f.request(`/hero-slides/${row.id}`, "PUT", { revision: 1, title: "Stale" })).status,
    409,
  );
  assert.equal((await f.request(`/hero-slides/${row.id}`, "DELETE", { revision: 1 })).status, 409);
  assert.equal((await f.request(`/hero-slides/${row.id}`)).body.title, "Sửa");
  assert.equal(
    (
      await f.request(path, "PUT", {
        revision: block.revision,
        enabled: true,
        position: 0,
        settings: { layout: "editorial" },
      })
    ).status,
    200,
  );
  const list = await f.request(
    "/hero-slides?blockId=" + blockId + "&search=Sửa&pageSize=1&sort=title&dir=desc",
  );
  assert.equal(list.body.total, 1);
  assert.equal(list.body.page, 1);
  assert.equal(list.body.pageSize, 1);
  assert.equal(list.headers.get("cache-control"), "no-store");
  assert.equal(
    (await f.request(`/hero-slides/${row.id}`, "DELETE", { revision: cleared.body.revision }))
      .status,
    200,
  );
  assert.equal((await f.request(`/hero-slides/${row.id}`)).status, 404);
  const [audit] = await f.pool.query("SELECT * FROM audit_logs WHERE action LIKE 'homepage.%'");
  assert(audit.length >= 5);
  assert(audit.every((x) => x.actor_id === f.user.profile.id));
});
test("concurrent first settings writes have one winner; foreign type/id and forged fields reject", async (t) => {
  const f = await homepageFixture(t),
    path = `/homepage/blocks/${blockId}`,
    body = { revision: 0, enabled: false, position: 0, settings: {} };
  const outcomes = await Promise.all([f.request(path, "PUT", body), f.request(path, "PUT", body)]);
  assert.deepEqual(outcomes.map((r) => r.status).sort(), [200, 409]);
  for (const patch of [
    { createdBy: f.admin.profile.id },
    { blockType: "other" },
    { settings: { unknown: true } },
  ])
    assert.equal((await f.request(path, "PUT", { ...body, ...patch, revision: 1 })).status, 400);
  assert.equal(
    (await f.request("/hero-slides", "POST", heroInput({ createdBy: f.admin.profile.id }))).status,
    400,
  );
  assert.equal(
    (await f.request("/hero-slides", "POST", heroInput({ blockId: randomUUID() }))).status,
    404,
  );
  assert.equal((await f.request(`/hero-slides/${randomUUID()}`)).status, 404);
  await f.pool.query("UPDATE page_blocks SET block_type='future'");
  assert.equal((await f.request(path, "PUT", { ...body, revision: 1 })).status, 409);
});
test("auth, revocation, browser guards, safe query validation and bounded large valid inputs", async (t) => {
  const f = await homepageFixture(t);
  assert.equal(
    (await f.request("/hero-slides?blockId=" + blockId, "GET", undefined, "")).status,
    401,
  );
  assert.equal(
    (
      await f.request("/hero-slides", "POST", heroInput(), f.user.accessToken, {
        Origin: "https://evil.test",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await f.request("/hero-slides", "POST", heroInput(), f.user.accessToken, {
        "X-Bibi-Request": "0",
      })
    ).status,
    403,
  );
  for (const query of [
    "sort=title;DROP TABLE users",
    "page=0",
    "pageSize=201",
    "status=bogus",
    "unknown=x",
  ])
    assert.equal((await f.request("/hero-slides?blockId=" + blockId + "&" + query)).status, 400);
  const created = await f.request(
    "/hero-slides",
    "POST",
    heroInput({ description: "ế".repeat(10000), descriptionEn: "漢".repeat(10000) }),
  );
  assert.equal(created.status, 201);
  assert.equal(
    (await f.request("/hero-slides", "POST", heroInput({ description: "x".repeat(150000) })))
      .status,
    413,
  );
  await f.pool.execute("DELETE FROM user_roles WHERE user_id=? AND role_id='hero-editor'", [
    f.user.profile.id,
  ]);
  assert.equal((await f.request("/hero-slides?blockId=" + blockId)).status, 403);
  assert.equal((await f.request("/hero-slides", "POST", heroInput())).status, 403);
});

test("lifecycle, bulk and reorder HTTP routes validate revisions and preserve partial results", async (t) => {
  const f = await homepageFixture(t),
    row = (await f.request("/hero-slides", "POST", heroInput({ active: true }))).body;
  assert.equal(
    (await f.request(`/hero-slides/${row.id}/archive`, "POST", { revision: 0 })).status,
    400,
  );
  const archived = await f.request(`/hero-slides/${row.id}/archive`, "POST", {
    revision: row.revision,
  });
  assert.equal(archived.status, 200);
  assert(archived.body.archivedAt);
  const restored = await f.request(`/hero-slides/${row.id}/restore`, "POST", {
    revision: archived.body.revision,
  });
  assert.equal(restored.status, 200);
  assert.equal(restored.body.active, true);
  const copy = await f.request(`/hero-slides/${row.id}/duplicate`, "POST", {
    revision: restored.body.revision,
  });
  assert.equal(copy.status, 201);
  assert.equal(copy.body.active, false);
  const block = (await f.request(`/homepage/blocks/${blockId}`)).body;
  const reordered = await f.request("/hero-slides/reorder", "PUT", {
    blockId,
    revision: block.revision,
    ids: [copy.body.id, row.id],
  });
  assert.equal(reordered.status, 200);
  assert.equal(reordered.body.slides[0].id, copy.body.id);
  const bulk = await f.request("/hero-slides/bulk", "POST", {
    action: "enable",
    records: [
      { id: copy.body.id, revision: reordered.body.slides[0].revision },
      { id: randomUUID(), revision: 1 },
    ],
  });
  assert.equal(bulk.status, 200);
  assert.equal(bulk.body.updated, 1);
  assert.equal(bulk.body.failures[0].status, 404);
  const current = (await f.request(`/hero-slides/${copy.body.id}`)).body;
  assert.equal(
    (
      await f.request("/hero-slides/bulk", "POST", {
        action: "disable",
        records: [{ id: current.id, revision: current.revision }],
      })
    ).body.updated,
    1,
  );
  const latest = (await f.request(`/hero-slides/${copy.body.id}`)).body;
  assert.equal(
    (
      await f.request("/hero-slides/bulk", "POST", {
        action: "delete",
        records: [{ id: latest.id, revision: latest.revision }],
      })
    ).body.updated,
    1,
  );
  assert.equal(
    (await f.request("/hero-slides/bulk", "POST", { action: "execute", records: [] })).status,
    400,
  );
  assert.equal(
    (await f.request("/hero-slides/reorder", "PUT", { blockId, revision: 1, ids: [] }, "")).status,
    401,
  );
  assert.equal(
    (
      await f.request(
        "/hero-slides/reorder",
        "PUT",
        { blockId, revision: 1, ids: [] },
        f.user.accessToken,
        { "X-Bibi-Request": "0" },
      )
    ).status,
    403,
  );
});

test("all homepage routes authenticate and gate permissions, including action-specific bulk and duplicate source reads", async (t) => {
  const f = await homepageFixture(t),
    row = (await f.request("/hero-slides", "POST", heroInput())).body;
  const routes = [
    ["/homepage/blocks/" + blockId, "GET"],
    ["/homepage/blocks/" + blockId, "PUT", { revision: 2 }],
    ["/hero-slides?blockId=" + blockId, "GET"],
    ["/hero-slides", "POST", heroInput()],
    ["/hero-slides/" + row.id, "GET"],
    ["/hero-slides/" + row.id, "PUT", { revision: 1, title: "Edit" }],
    ["/hero-slides/" + row.id, "DELETE", { revision: 1 }],
    ...["duplicate", "archive", "restore"].map((action) => [
      "/hero-slides/" + row.id + "/" + action,
      "POST",
      { revision: 1 },
    ]),
    ...["enable", "disable", "delete"].map((action) => [
      "/hero-slides/bulk",
      "POST",
      { action, records: [{ id: row.id, revision: 1 }] },
    ]),
    ["/hero-slides/reorder", "PUT", { blockId, revision: 2, ids: [row.id] }],
  ];
  for (const [path, method, body] of routes)
    assert.equal((await f.request(path, method, body, "")).status, 401, path + method);
  await f.pool.query("DELETE FROM role_permissions WHERE role_id='hero-editor'");
  for (const [path, method, body] of routes)
    assert.equal((await f.request(path, method, body)).status, 403, path + method);
  await f.pool.query(
    "INSERT INTO role_permissions(role_id,permission_id) VALUES('hero-editor','homepage.create')",
  );
  assert.equal(
    (await f.request("/hero-slides/" + row.id + "/duplicate", "POST", { revision: 1 })).status,
    403,
  );
  await f.pool.query(
    "INSERT INTO role_permissions(role_id,permission_id) VALUES('hero-editor','homepage.update')",
  );
  assert.equal(
    (
      await f.request("/hero-slides/bulk", "POST", {
        action: "delete",
        records: [{ id: row.id, revision: 1 }],
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await f.request("/hero-slides/bulk", "POST", {
        action: "disable",
        records: [{ id: row.id, revision: 1 }],
      })
    ).status,
    200,
  );
});

test("homepage POST parsers enforce 128kb only after authentication and retain valid whitespace-heavy JSON", async (t) => {
  const f = await homepageFixture(t),
    row = (await f.request("/hero-slides", "POST", heroInput())).body;
  const post = async (path, body, token = f.user.accessToken) =>
    fetch(f.base + "/api" + path, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        Origin: f.config.allowedOrigins[0],
        "X-Bibi-Request": "1",
        "Content-Type": "application/json",
      },
      body,
    });
  const paths = [
    "/hero-slides/bulk",
    ...["duplicate", "archive", "restore"].map((action) => "/hero-slides/" + row.id + "/" + action),
  ];
  for (const path of paths) {
    const payload = path.endsWith("bulk")
      ? { action: "enable", records: [] }
      : { revision: "invalid" };
    assert.equal((await post(path, " ".repeat(20000) + JSON.stringify(payload))).status, 400, path);
    assert.equal((await post(path, " ".repeat(131072) + "{}")).status, 413, path);
    assert.equal((await post(path, " ".repeat(131072) + "{}", "")).status, 401, path);
  }
  const valid = await post(
    "/hero-slides/" + row.id + "/archive",
    " ".repeat(20000) + JSON.stringify({ revision: row.revision }),
  );
  assert.equal(valid.status, 200);
});

test("write-only actors cannot obtain draft DTOs or mutate through read-returning operations", async (t) => {
  const f = await homepageFixture(t);
  const row = (await f.request("/hero-slides", "POST", heroInput({ title: "Private draft" }))).body;
  const other = (await f.request("/hero-slides", "POST", heroInput({ title: "Private archived" })))
    .body;
  const archived = (
    await f.request(`/hero-slides/${other.id}/archive`, "POST", { revision: other.revision })
  ).body;
  const block = (await f.request(`/homepage/blocks/${blockId}`)).body;
  const [before] = await f.pool.query(
    "SELECT id,title,position,revision,archived_at FROM hero_slides ORDER BY id",
  );
  await f.pool.query(
    "DELETE FROM role_permissions WHERE role_id='hero-editor' AND permission_id='homepage.view'",
  );
  for (const [path, method, body] of [
    [`/hero-slides/${row.id}`, "PUT", { revision: row.revision, active: true }],
    [`/hero-slides/${row.id}/archive`, "POST", { revision: row.revision }],
    [`/hero-slides/${other.id}/restore`, "POST", { revision: archived.revision }],
    ["/hero-slides/reorder", "PUT", { blockId, revision: block.revision, ids: [other.id, row.id] }],
    [
      `/homepage/blocks/${blockId}`,
      "PUT",
      { revision: block.revision, enabled: true, position: 0, settings: {} },
    ],
  ]) {
    const response = await f.request(path, method, body);
    assert.equal(response.status, 403, path);
    assert.doesNotMatch(JSON.stringify(response.body), /Private draft|Private archived/);
  }
  assert.equal((await f.request(`/hero-slides/${row.id}`)).status, 403);
  const bulk = await f.request("/hero-slides/bulk", "POST", {
    action: "enable",
    records: [{ id: row.id, revision: row.revision }],
  });
  assert.equal(bulk.body.updated, 0);
  assert.equal(bulk.body.failures[0].status, 403);
  const [after] = await f.pool.query(
    "SELECT id,title,position,revision,archived_at FROM hero_slides ORDER BY id",
  );
  assert.deepEqual(after, before);
});
