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

test("validator rejects textless bodies and blank titles but accepts durable media", async () => {
  const { validateEnglishContent } = await import("./generate-content-translations.mjs");
  for (const html of [
    "<p><br></p>",
    "<p>&nbsp;&#160;&#xA0;</p>",
    '<p title=">"><br></p>',
    "<script>alert(1)</script><!-- hidden -->",
  ]) {
    const p = post();
    p.fields.contentEn = JSON.stringify({ format: "html-v1", html });
    assert.throws(() => validateEnglishContent({ ...empty(), posts: [p] }), /English content/);
  }
  const p = post();
  p.fields.titleEn = " \n";
  assert.throws(() => validateEnglishContent({ ...empty(), posts: [p] }), /English content/);
  p.fields.titleEn = "A photo";
  p.fields.contentEn = JSON.stringify({
    format: "html-v1",
    html: '<p><img data-media-id="00000000-0000-4000-8000-000000000001" alt="" src="bibi-media:00000000-0000-4000-8000-000000000001"></p>',
  });
  assert.doesNotThrow(() => validateEnglishContent({ ...empty(), posts: [p] }));
});

test("TEXT columns enforce UTF-8 bytes, not JavaScript character counts", async () => {
  const { validateEnglishContent } = await import("./generate-content-translations.mjs");
  const p = post();
  p.fields.excerptEn = "é".repeat(32767) + "a";
  assert.doesNotThrow(() => validateEnglishContent({ ...empty(), posts: [p] }));
  p.fields.excerptEn += "é";
  assert.throws(() => validateEnglishContent({ ...empty(), posts: [p] }), /English content/);
  const product = {
    slug: "paper",
    sourceSha256: "c".repeat(64),
    fields: {
      nameEn: "Paper",
      shortDescriptionEn: "",
      descriptionEn: "",
      materialEn: "",
      formatEn: "",
      imageAltEn: "",
      seoTitleEn: "",
      seoDescriptionEn: "",
    },
  };
  for (const key of ["shortDescriptionEn", "descriptionEn"]) {
    product.fields[key] = "é".repeat(32767) + "a";
    assert.doesNotThrow(() => validateEnglishContent({ ...empty(), products: [product] }));
    product.fields[key] += "é";
    assert.throws(
      () => validateEnglishContent({ ...empty(), products: [product] }),
      /English content/,
    );
    product.fields[key] = "";
  }
});

test("generator rejects unsafe, empty, untitled and noncanonical bodies before writing", async (t) => {
  const { writeEnglishContent } = await import("./generate-content-translations.mjs");
  const directory = await mkdtemp(join(tmpdir(), "english-sanitizer-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, "site"));
  const source = join(directory, "site/content-translations.en.json");
  const output = join(directory, "backend/content-translations.en.json");
  await writeFile(source, JSON.stringify({ ...empty(), posts: [post()] }));
  await writeEnglishContent(directory, "site");
  const original = await readFile(output, "utf8");
  for (const [name, html] of [
    ["script", "<p>Story.</p><script>alert(1)</script>"],
    [
      "onerror",
      '<p>Story.</p><img data-media-id="photo" alt="" src="bibi-media:photo" onerror="alert(1)">',
    ],
    ["javascript link", '<p><a href="javascript:bad()">Story.</a></p>'],
    ["empty", "<p><br></p>"],
    ["blank title", "<p>Story.</p>"],
    ["noncanonical", "<div>Story.</div>"],
  ])
    await t.test(name, async () => {
      const p = post();
      if (name === "blank title") p.fields.titleEn = " \n";
      p.fields.contentEn = JSON.stringify({ format: "html-v1", html });
      await writeFile(source, JSON.stringify({ ...empty(), posts: [p] }));
      await assert.rejects(writeEnglishContent(directory, "site"), /English content|canonical/i);
      assert.equal(await readFile(output, "utf8"), original);
    });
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
  const data = {
    ...empty(),
    products: [
      {
        slug: "paper",
        sourceSha256: "c".repeat(64),
        fields: {
          nameEn: "Paper",
          shortDescriptionEn: "",
          descriptionEn: "",
          materialEn: "",
          formatEn: "",
          imageAltEn: "",
          seoTitleEn: "",
          seoDescriptionEn: "",
        },
      },
    ],
    posts: [post()],
    categories: [category(), { ...category(), slug: "z-last" }],
  };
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
