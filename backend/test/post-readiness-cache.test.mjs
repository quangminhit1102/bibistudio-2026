import test from "node:test";
import assert from "node:assert/strict";

test("bounded readiness memo ignores revision and invalidates on actual content or title", async () => {
  const { createPostReadinessCache } = await import("../dist/seo/post-readiness-cache.js");
  let calls = 0;
  const ready = createPostReadinessCache((row) => {
    calls++;
    return row.content_en === "ready";
  });
  const row = { id: "post", revision: 1, title_en: "English", content_en: "ready" };
  assert.equal(ready(row), true);
  assert.equal(ready({ ...row }), true);
  assert.equal(calls, 1);
  assert.equal(ready({ ...row, revision: 2 }), true);
  assert.equal(ready({ id: row.id, title_en: row.title_en, content_en: row.content_en }), true);
  assert.equal(calls, 1, "sitemap and public-service row shapes share one fingerprint");
  assert.equal(ready({ ...row, content_en: "empty" }), false);
  assert.equal(calls, 2);
  ready({ ...row, revision: 2 });
  ready({ ...row, revision: 2, title_en: "Changed" });
  assert.equal(calls, 4);
  for (let i = 0; i < 513; i++) ready({ ...row, id: "post-" + i });
  const before = calls;
  ready(row);
  assert.equal(calls, before + 1, "the oldest entry must be evicted");
});
test("missing ids and failed computations cannot poison cached readiness", async () => {
  const { createPostReadinessCache } = await import("../dist/seo/post-readiness-cache.js");
  let calls = 0,
    fail = true;
  const ready = createPostReadinessCache(() => {
    calls++;
    if (fail) throw Error("Unavailable");
    return false;
  });
  const row = { id: "post", title_en: "English", content_en: "" };
  assert.throws(() => ready(row), /Unavailable/);
  fail = false;
  assert.equal(ready(row), false);
  assert.equal(calls, 2);
  assert.equal(ready(row), false);
  assert.equal(calls, 2);
  ready({ ...row, id: undefined });
  ready({ ...row, id: undefined });
  assert.equal(calls, 4);
});
