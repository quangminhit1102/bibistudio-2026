import test from "node:test";
import assert from "node:assert/strict";
import { createAuthFixture } from "./helpers/auth.mjs";
import { spawnSync } from "node:child_process";

const body = (html) => JSON.stringify({ format: "html-v1", html });
test("512 KiB malformed HTML stays below 200ms in readiness and payload validation", () => {
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import assert from 'node:assert/strict';
    import { postLocaleReady } from './backend/dist/seo/content-readiness.js';
    import { validateEnglishContent } from './backend/dist/content/english-data.js';
    const cases = ['<script', '<svg', '<script>', '<script<svg<iframe', '<div', '<div title="', '<!--', '<img '];
    for (const prefix of cases) {
      const html = prefix.repeat(Math.ceil(524288 / prefix.length)).slice(0, 524288);
      const content = JSON.stringify({ format: 'html-v1', html });
      const start = performance.now();
      assert.equal(postLocaleReady({ title_en: 'English', content_en: content }, 'en'), false);
      const elapsed = performance.now() - start;
      assert.ok(elapsed < 200, prefix + ' readiness: ' + elapsed + 'ms');
      const payload = { schema: 1, products: [], categories: [], posts: [{ slug: 'story', sourceSha256: 'a'.repeat(64), fields: { titleEn: 'English', excerptEn: '', contentEn: content, seoTitleEn: '', seoDescriptionEn: '' } }] };
      const validationStart = performance.now();
      assert.throws(() => validateEnglishContent(payload), /Invalid English content/);
      assert.ok(performance.now() - validationStart < 200, prefix + ' payload validation exceeded 200ms');
    }
    console.log('LINEAR_READINESS_OK 8 malformed 512KiB bodies; readiness and validator <200ms each');
  `,
    ],
    { encoding: "utf8", timeout: 5000 },
  );
  assert.equal(child.error, undefined, String(child.error));
  assert.equal(child.status, 0, child.stderr);
  console.log(child.stdout.trim());
});
test("readiness and the payload validator reject invisible or renderer-dropped content", async () => {
  const { readFile } = await import("node:fs/promises");
  const { postLocaleReady } = await import("../dist/seo/content-readiness.js");
  const { validateEnglishContent } = await import("../dist/content/english-data.js");
  const payload = JSON.parse(await readFile("backend/content-translations.en.json", "utf8"));
  for (const [title, html] of [
    ["\u200b", "<p>Story</p>"],
    ["\u00ad", "<p>Story</p>"],
    ["\u3164", "<p>Story</p>"],
    ["\u0001", "<p>Story</p>"],
    ["\u034f", "<p>Story</p>"],
    ["\ufe0f", "<p>Story</p>"],
    ...[
      "<p>&ensp;&emsp;</p>",
      "<p>&zwnj;&zwj;</p>",
      "<p>&nbsp</p>",
      "<p>\u2800\u3164</p>",
      "<p>\u0001\u007f</p>",
      "<p>&#1;&#x7f;</p>",
      "<p>\u034f\ufe0f\u17b4</p>",
      "<p>&#847;&#xfe0f;</p>",
      "<iframe>words</iframe>",
      "<svg><text>words</text></svg>",
      "<title>words</title>",
      "<!-- words",
      '<img data-media-id="journal-inline-1">',
      "<img alt='words",
      "<object>words</object>",
      "<noscript>words</noscript>",
      "<audio>words</audio>",
      '<img data-media-id="bad" data-media-id="00000000-0000-4000-8000-000000000001">',
    ].map((html) => ["English", html]),
  ]) {
    const content = body(html);
    assert.equal(
      postLocaleReady({ title_en: title, content_en: content }, "en"),
      false,
      title + html,
    );
    const modified = structuredClone(payload);
    modified.posts[0].fields.titleEn = title;
    modified.posts[0].fields.contentEn = content;
    assert.throws(() => validateEnglishContent(modified), /Invalid English content/, title + html);
  }
});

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
      {
        title_en: "English",
        content_en: body('<p><img data-media-id="00000000-0000-4000-8000-000000000001"></p>'),
      },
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
