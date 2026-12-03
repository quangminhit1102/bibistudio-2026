import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const empty = () => ({ schema: 1, products: [], posts: [], categories: [] });
const category = () => ({
  slug: "inspiration",
  sourceSha256: "a".repeat(64),
  fields: { nameEn: "Inspiration" },
});
const post = () => ({
  slug: "story",
  sourceSha256: "b".repeat(64),
  fields: {
    titleEn: "A story",
    excerptEn: "",
    contentEn: JSON.stringify({ format: "html-v1", html: "<p>A story.</p>" }),
    seoTitleEn: "",
    seoDescriptionEn: "",
  },
});

test("validates raw payloads without filling optional English values or changing inputs", async () => {
  const { validateEnglishContent, englishSourceSha } =
    await import("./generate-content-translations.mjs");
  const data = { ...empty(), posts: [post()], categories: [category()] };
  const before = structuredClone(data);
  assert.deepEqual(validateEnglishContent(data), before);
  assert.deepEqual(data, before);
  assert.deepEqual(validateEnglishContent(empty()), empty());
  assert.equal(
    englishSourceSha("category", ["Cảm hứng"]),
    "95a587892e64154a1f55b8a2b5cfbbc438c2aa87ac7f2a3f1c7eb3d46fa08714",
  );
  assert.notEqual(
    englishSourceSha("category", ["Cảm hứng"]),
    englishSourceSha("post", ["Cảm hứng"]),
  );
  assert.throws(() => englishSourceSha("other", ["VI"]), /English content/);
  assert.throws(() => englishSourceSha("post", [null]), /English content/);
});

test("rejects duplicate slugs, unknown keys, invalid strings/digests and malformed rich envelopes", async () => {
  const { validateEnglishContent } = await import("./generate-content-translations.mjs");
  const bad = [
    null,
    {},
    { ...empty(), schema: 2 },
    { ...empty(), unknown: true },
    { ...empty(), posts: null },
    { ...empty(), categories: [category(), category()] },
  ];
  for (const mutate of [
    (p) => {
      p.slug = "../story";
    },
    (p) => {
      p.slug = "bad\u0001slug";
    },
    (p) => {
      p.sourceSha256 = "not a digest";
    },
    (p) => {
      p.fields.extra = "no";
    },
    (p) => {
      p.extra = "no";
    },
    (p) => {
      delete p.fields.titleEn;
    },
    (p) => {
      p.fields.excerptEn = null;
    },
    (p) => {
      p.fields.seoTitleEn = "x".repeat(101);
    },
    (p) => {
      p.fields.seoDescriptionEn = "x".repeat(321);
    },
    (p) => {
      p.fields.contentEn = "not JSON";
    },
    (p) => {
      p.fields.contentEn = '{"format":"other","html":"<p>Story</p>"}';
    },
    (p) => {
      p.fields.contentEn = '{"format":"html-v1","html":42}';
    },
  ]) {
    const p = post();
    mutate(p);
    bad.push({ ...empty(), posts: [p] });
  }
  for (const value of bad) assert.throws(() => validateEnglishContent(value), /English content/i);
});

test("generation is deterministic, site-selected, empty when absent and fails before overwriting malformed data", async (t) => {
  const { writeEnglishContent } = await import("./generate-content-translations.mjs");
  const directory = await mkdtemp(join(tmpdir(), "english-content-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, "site"));
  await mkdir(join(directory, "blank"));
  const source = join(directory, "site/content-translations.en.json");
  const output = join(directory, "backend/content-translations.en.json");
  const data = { ...empty(), categories: [category(), { ...category(), slug: "z-last" }] };
  await writeFile(source, JSON.stringify(data));
  await writeEnglishContent(directory, "site");
  const bytes = await readFile(output, "utf8");
  assert.deepEqual(JSON.parse(bytes), data);
  await writeFile(source, JSON.stringify({ ...data, categories: [...data.categories].reverse() }));
  await writeEnglishContent(directory, "site");
  assert.equal(await readFile(output, "utf8"), bytes);
  const previous = process.env.SITE_DIR;
  process.env.SITE_DIR = "blank";
  try {
    await writeEnglishContent(directory);
  } finally {
    if (previous === undefined) delete process.env.SITE_DIR;
    else process.env.SITE_DIR = previous;
  }
  assert.deepEqual(JSON.parse(await readFile(output, "utf8")), empty());
  for (const invalid of [
    "not JSON",
    JSON.stringify({ ...empty(), categories: [category(), category()] }),
  ]) {
    await writeFile(source, invalid);
    await assert.rejects(writeEnglishContent(directory, "site"));
    assert.deepEqual(JSON.parse(await readFile(output, "utf8")), empty());
  }
});
