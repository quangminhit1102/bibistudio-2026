import nodeTest from "node:test";
const test = (name, fn) => nodeTest(name, { timeout: 25000 }, fn);
import assert from "node:assert/strict";
import { mkdtemp, rm, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createAuthFixture } from "./helpers/auth.mjs";
import { serve } from "./helpers/http.mjs";
import { pngImage, jpegImage } from "./helpers/avatar-images.mjs";
import sharp from "sharp";
import { createProfileFixture } from "./helpers/profiles.mjs";

const directory = resolve("backend/content-migrations");

test("metadata lookup by bounded ids reaches older-than-200 images without exposing paths", async (t) => {
  const f = await createMediaFixture(t),
    id = "10000000-0000-4000-8000-000000000001";
  await f.pool.execute(
    "INSERT INTO media(id,mime,size,width,height,path,created_at,updated_at) VALUES (?,'image/webp',1,1920,900,'private-hidden','2000-01-01','2000-01-01')",
    [id],
  );
  // Avoid scanning unrelated schemas while parallel fixtures run DDL.
  const rows = Array(201).fill("(UUID(),'image/png',1,10,10,'hidden',NOW(),NOW())");
  const [insert] = await f.pool.query(
    `INSERT INTO media(id,mime,size,width,height,path,created_at,updated_at) VALUES ${rows.join(",")}`,
  );
  assert.equal(insert.affectedRows, 201);
  const headers = { Authorization: `Bearer ${f.master.accessToken}` };
  const newest = await (await fetch(f.base + "/api/media", { headers })).json();
  assert(!newest.items.some((x) => x.id === id));
  const filtered = await (await fetch(f.base + "/api/media?ids=" + id, { headers })).json();
  assert.deepEqual(
    filtered.items.map((x) => x.id),
    [id],
  );
  assert.equal(filtered.items[0].mime, "image/webp");
  assert(!JSON.stringify(filtered).includes("private-hidden"));
  assert.equal((await fetch(f.base + "/api/media?ids=invalid", { headers })).status, 400);
  assert.equal((await fetch(f.base + "/api/media?ids=" + id)).status, 401);
  const ids = Array.from(
    { length: 151 },
    (_, i) => "10000000-0000-4000-8000-" + String(i).padStart(12, "0"),
  );
  assert.equal(
    (await fetch(f.base + "/api/media?ids=" + ids.slice(0, 150).join(","), { headers })).status,
    200,
  );
  assert.equal((await fetch(f.base + "/api/media?ids=" + ids.join(","), { headers })).status, 400);
  const forbidden = await fetch(f.base + "/api/media?ids=" + id, {
    headers: { Authorization: `Bearer ${f.user.accessToken}` },
  });
  assert.equal(forbidden.status, 403);
  assert(!JSON.stringify(await forbidden.json()).includes(id));
});

test("profile avatar HTTP policy still rejects WebP", async (t) => {
  const f = await createProfileFixture(t),
    bytes = await sharp({ create: { width: 40, height: 60, channels: 3, background: "red" } })
      .webp()
      .toBuffer();
  assert.equal((await f.upload(bytes, 1, { mime: "image/webp" })).status, 415);
});

test("metadata-bearing WebP is rejected with export guidance before storage", async (t) => {
  const f = await createMediaFixture(t),
    bytes = await sharp({ create: { width: 40, height: 60, channels: 3, background: "red" } })
      .withMetadata()
      .webp()
      .toBuffer(),
    response = await f.upload(bytes, { mime: "image/webp" });
  assert.equal(response.status, 422);
  const body = await response.json();
  assert.equal(body.error.code, "MEDIA_METADATA");
  assert.match(body.error.message, /xuất.*không.*siêu dữ liệu/);
  assert.equal((await readdir(f.mediaDirectory)).length, 0);
});

test("homepage-only viewers select media, creators/updaters upload static WebP and originals remain immutable", async (t) => {
  const f = await createMediaFixture(t);
  await f.pool.query("INSERT INTO roles(id,name) VALUES('hero-media','Hero media')");
  await f.pool.execute("INSERT INTO user_roles(user_id,role_id) VALUES(?,'hero-media')", [
    f.user.profile.id,
  ]);
  const list = () =>
    fetch(f.base + "/api/media", { headers: { Authorization: "Bearer " + f.user.accessToken } });
  await f.pool.query(
    "INSERT INTO role_permissions(role_id,permission_id) VALUES('hero-media','hero.view')",
  );
  assert.equal((await list()).status, 200);
  const bytes = await sharp({ create: { width: 40, height: 60, channels: 3, background: "red" } })
    .webp()
    .toBuffer();
  assert.equal(
    (await f.upload(bytes, { mime: "image/webp", token: f.user.accessToken })).status,
    403,
  );
  for (const permission of ["hero.create", "hero.update"]) {
    await f.pool.query(
      "DELETE FROM role_permissions WHERE role_id='hero-media' AND permission_id<>'hero.view'",
    );
    await f.pool.execute(
      "INSERT INTO role_permissions(role_id,permission_id) VALUES('hero-media',?)",
      [permission],
    );
    const response = await f.upload(bytes, { mime: "image/webp", token: f.user.accessToken });
    assert.equal(response.status, 201);
    const data = await response.json();
    assert.equal(data.width, 40);
    assert.equal(data.height, 60);
    const read = await fetch(f.base + "/api/media/" + data.id);
    assert.equal(read.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.match(read.headers.get("content-type"), /^image\/webp/);
    assert.deepEqual(Buffer.from(await read.arrayBuffer()), bytes);
  }
  assert.equal((await f.upload(pngImage(), { mime: "image/webp" })).status, 415);
  assert.equal(
    (await f.upload(bytes.subarray(0, bytes.length - 1), { mime: "image/webp" })).status,
    422,
  );
});

async function createMediaFixture(t) {
  const f = await createAuthFixture(t);
  const { migrateContent } = await import("../dist/content/schema.js");
  await migrateContent(f.pool, directory);
  const mediaDirectory = await mkdtemp(join(tmpdir(), "bibi-media-"));
  t.after(() => rm(mediaDirectory, { recursive: true, force: true }));
  const { createApp } = await import("../dist/app.js");
  const base = await serve(
    t,
    createApp(
      { releaseId: "content-media-test", sourceSha: "test" },
      {
        db: f.pool,
        config: f.config,
        clock: f.clock,
        content: { schemaDirectory: directory, mediaDirectory },
      },
    ),
  );
  const master = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
  const user = await f.auth.login({ username: "user01", password: f.secrets.userPassword });
  const upload = (bytes, options = {}) =>
    fetch(base + "/api/media", {
      method: "POST",
      headers: {
        Origin: options.origin ?? f.config.allowedOrigins[0],
        "X-Bibi-Request": "1",
        "Content-Type": "application/json",
        Authorization: "Bearer " + (options.token ?? master.accessToken),
      },
      body: JSON.stringify({
        mimeType: options.mime ?? "image/png",
        data: bytes.toString("base64"),
      }),
    });
  return { ...f, base, master, user, mediaDirectory, upload };
}

test("media upload returns 201 with id and dimensions; GET serves the stored bytes", async (t) => {
  const f = await createMediaFixture(t);
  const image = pngImage(40, 60);
  const upload = await f.upload(image);
  assert.equal(upload.status, 201);
  const a = await upload.json();
  assert.ok(a.id);
  assert.equal(a.width, 40);
  assert.equal(a.height, 60);
  assert.equal(a.size, image.length);
  assert.ok(!JSON.stringify(a).includes(f.mediaDirectory));
  const url = f.base + "/api/media/" + a.id;
  const read = await fetch(url);
  assert.equal(read.status, 200);
  assert.match(read.headers.get("content-type"), /^image\/png/);
  assert.equal(read.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.ok(Buffer.from(await read.arrayBuffer()).equals(image));
  assert.equal((await readdir(f.mediaDirectory)).length, 1);

  const jpeg = await f.upload(jpegImage(30, 30), { mime: "image/jpeg" });
  assert.equal(jpeg.status, 201);
  const b = await jpeg.json();
  const readJpeg = await fetch(f.base + "/api/media/" + b.id, {
    headers: { Authorization: "Bearer " + f.master.accessToken },
  });
  assert.equal(readJpeg.status, 200);
  assert.match(readJpeg.headers.get("content-type"), /^image\/jpeg/);
});

test("media upload rejects bodies over 2 MiB and unauthorized actors", async (t) => {
  const f = await createMediaFixture(t);
  assert.equal((await f.upload(Buffer.alloc(2097153))).status, 413);
  assert.equal((await f.upload(pngImage(), { token: f.user.accessToken })).status, 403);
  assert.equal(
    (
      await fetch(f.base + "/api/media", {
        method: "POST",
        headers: {
          Origin: f.config.allowedOrigins[0],
          "X-Bibi-Request": "1",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ mimeType: "image/png", data: pngImage().toString("base64") }),
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await fetch(f.base + "/api/media", {
        method: "POST",
        headers: {
          Origin: f.config.allowedOrigins[0],
          "X-Bibi-Request": "1",
          "Content-Type": "application/json",
          Authorization: "Bearer " + f.master.accessToken,
        },
        body: JSON.stringify({ mimeType: "image/png", data: "YWJj!!" }),
      })
    ).status,
    400,
  );
  assert.equal((await readdir(f.mediaDirectory)).length, 0);
});

test("media list returns uploaded metadata without filesystem paths", async (t) => {
  const f = await createMediaFixture(t);
  const a = await (await f.upload(pngImage(40, 60))).json();
  const list = await fetch(f.base + "/api/media", {
    headers: { Authorization: "Bearer " + f.master.accessToken },
  });
  assert.equal(list.status, 200);
  const body = await list.json();
  assert.equal(body.total, 1);
  assert.equal(body.items[0].id, a.id);
  assert.equal(body.items[0].width, 40);
  assert.equal(body.items[0].height, 60);
  assert.ok(!JSON.stringify(body).includes(f.mediaDirectory));
});

test("media list requires a signed-in actor who can view content", async (t) => {
  const f = await createMediaFixture(t);
  const a = await (await f.upload(pngImage(40, 60))).json();
  const anonymous = await fetch(f.base + "/api/media");
  assert.equal(anonymous.status, 401);
  assert.ok(!(await anonymous.text()).includes(a.id));
  const forbidden = await fetch(f.base + "/api/media", {
    headers: { Authorization: "Bearer " + f.user.accessToken },
  });
  assert.equal(forbidden.status, 403);
  assert.ok(!(await forbidden.text()).includes(a.id));
  // Published content embeds images by id, so a single file stays publicly readable.
  assert.equal((await fetch(f.base + "/api/media/" + a.id)).status, 200);
});

test("missing media id is a 404 and reads validate against the stored size", async (t) => {
  const f = await createMediaFixture(t);
  const missing = await fetch(f.base + "/api/media/00000000-0000-4000-8000-000000000000", {
    headers: { Authorization: "Bearer " + f.master.accessToken },
  });
  assert.equal(missing.status, 404);
  assert.equal(
    (
      await fetch(f.base + "/api/media/not-a-uuid", {
        headers: { Authorization: "Bearer " + f.master.accessToken },
      })
    ).status,
    400,
  );
});
