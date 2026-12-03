import test from "node:test";
import assert from "node:assert/strict";
import { createAuthFixture } from "./helpers/auth.mjs";

const body = (html) => JSON.stringify({ format: "html-v1", html });

test("post readiness requires raw English title and meaningful html-v1 body", async () => {
  const { postLocaleReady } = await import("../dist/seo/content-readiness.js");
  for (const content_en of [
    undefined,
    null,
    9,
    "",
    "not json",
    "{}",
    body(""),
    body("<p><br></p>"),
    body("<p>&nbsp;&#160;&#xA0;\u00a0</p>"),
    body("<!-- words -->"),
    body("<script>words</script>"),
  ])
    assert.equal(
      postLocaleReady({ title_en: "English", content_en }, "en"),
      false,
      String(content_en),
    );
  for (const title_en of [undefined, null, 5, "", " \u00a0 "])
    assert.equal(
      postLocaleReady({ title_en, content_en: body("<p>A Vietnamese story.</p>") }, "en"),
      false,
    );
  assert.equal(
    postLocaleReady({ title_en: "English", content_en: body("<p>A Vietnamese story.</p>") }, "en"),
    true,
  );
  assert.equal(
    postLocaleReady(
      { title_en: "English", content_en: body('<p><img data-media-id="photo-1"></p>') },
      "en",
    ),
    true,
  );
  assert.equal(
    postLocaleReady(
      { title_en: "English", content_en: body('<img src="https://example.test/photo.jpg">') },
      "en",
    ),
    false,
  );
  assert.equal(
    postLocaleReady(
      {
        title_en: "English",
        content_en: JSON.stringify({ format: "other", html: "<p>Story.</p>" }),
      },
      "en",
    ),
    false,
  );
  assert.equal(postLocaleReady({}, "vi"), true);
  assert.equal(
    postLocaleReady({ title_en: "English", content_en: body("<p>Story.</p>") }, "fr"),
    false,
  );
});

test("global readiness scans beyond 500 live posts and excludes drafts and future posts", async (t) => {
  const f = await createAuthFixture(t, { visitorHistory: false, content: true });
  const { createContentPublicService } = await import("../dist/content/public-service.js");
  const svc = createContentPublicService(f.pool, f.clock);
  await f.pool.query("DELETE FROM posts");
  const [[author]] = await f.pool.query("SELECT id FROM users LIMIT 1");
  const rows = Array.from({ length: 501 }, (_, i) => [
    `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    `story-${i}`,
    "Bài VI",
    "<p>VI</p>",
    author.id,
    "published",
    null,
    i === 500 ? "English" : "",
    i === 500 ? body("<p>Story.</p>") : "",
    f.clock.now(),
    f.clock.now(),
  ]);
  await f.pool.query(
    "INSERT INTO posts (id,slug,title,content,author_id,status,publish_at,title_en,content_en,created_at,updated_at) VALUES ?",
    [rows],
  );
  assert.equal(await svc.hasEnglishPosts(), true);
  await f.pool.query("UPDATE posts SET status='draft' WHERE slug='story-500'");
  assert.equal(await svc.hasEnglishPosts(), false);
  await f.pool.query(
    "UPDATE posts SET status='published',publish_at='2026-11-05' WHERE slug='story-500'",
  );
  assert.equal(await svc.hasEnglishPosts(), false);
  f.clock.set("2026-11-05T00:00:00Z");
  assert.equal(await svc.hasEnglishPosts(), true);
  await f.pool.query("UPDATE posts SET content_en=? WHERE slug='story-500'", [
    body("<p>&nbsp;</p>"),
  ]);
  assert.equal(await svc.hasEnglishPosts(), false);
  await f.pool.query("DELETE FROM posts");
  assert.equal(await svc.hasEnglishPosts(), false);
});
