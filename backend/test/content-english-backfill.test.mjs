import test from "node:test";
import assert from "node:assert/strict";
import { readFile, cp, mkdtemp, mkdir, writeFile, rm, symlink } from "node:fs/promises";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { createAuthFixture } from "./helpers/auth.mjs";
import { seedContent } from "../dist/content/seed.js";
import { migrateContent } from "../dist/content/schema.js";

const read = async (file) => JSON.parse(await readFile(resolve(file), "utf8"));
const original = await read("backend/content-seed.json");
const english = await read("backend/content-translations.en.json");
const sources = await read("site/content-translations.sources.json");
const groups = {
  products: {
    table: "products",
    source: [
      "name",
      "description",
      "short_description",
      "material_vi",
      "format_vi",
      "image_alt_vi",
      "seo_title",
      "seo_description",
    ],
    keys: [
      "name",
      "description",
      "shortDescription",
      "materialVi",
      "formatVi",
      "imageAltVi",
      "seoTitle",
      "seoDescription",
    ],
    en: [
      "name_en",
      "short_description_en",
      "description_en",
      "material_en",
      "format_en",
      "image_alt_en",
      "seo_title_en",
      "seo_description_en",
    ],
  },
  posts: {
    table: "posts",
    source: ["title", "excerpt", "content", "seo_title", "seo_description"],
    keys: ["title", "excerpt", "content", "seoTitle", "seoDescription"],
    en: ["title_en", "excerpt_en", "content_en", "seo_title_en", "seo_description_en"],
  },
  categories: { table: "content_categories", source: ["name"], keys: ["name"], en: ["name_en"] },
};
const counts = (
  applied = 0,
  alreadyFilled = 0,
  driftSlugs = [],
  notFoundSlugs = [],
  alreadyAppliedSlugs = [],
) => ({
  applied,
  alreadyFilled,
  alreadyApplied: alreadyAppliedSlugs.length,
  alreadyAppliedSlugs,
  skippedForDrift: driftSlugs.length,
  driftSlugs,
  notFound: notFoundSlugs.length,
  notFoundSlugs,
});
const zero = () => ({ products: counts(), posts: counts(), categories: counts() });
const history = async (pool) =>
  (await pool.query("SELECT * FROM content_schema_migrations ORDER BY version"))[0];

test("one-shot payloads preserve cleared fields, allow a new digest, and keep preview read-only", async (t) => {
  const f = await fixture(t);
  const { seedContentWithReport, previewEnglishContent } = await import("../dist/content/seed.js");
  await seedContentWithReport(f.pool, original, english);
  for (const [key, g] of Object.entries(groups))
    await f.pool.execute(`UPDATE ${g.table} SET ${g.en[0]}='' WHERE slug=?`, [
      english[key][0].slug,
    ]);
  const cleared = await snapshot(f.pool);
  const ledger = await history(f.pool);
  const preview = await previewEnglishContent(f.pool, english);
  const repeated = await seedContentWithReport(f.pool, original, english);
  assert.deepEqual(await snapshot(f.pool), cleared);
  assert.deepEqual(await history(f.pool), ledger);
  assert.deepEqual(repeated.english, preview);
  assert.equal(repeated.inserted, 0);
  for (const key of Object.keys(groups)) {
    assert.equal(preview[key].alreadyApplied, 1);
    assert.deepEqual(preview[key].alreadyAppliedSlugs, [english[key][0].slug]);
    assert.equal(preview[key].alreadyFilled, english[key].length - 1);
  }
  const reordered = structuredClone(english);
  for (const key of Object.keys(groups)) reordered[key].reverse();
  assert.deepEqual((await seedContentWithReport(f.pool, original, reordered)).english, preview);
  const next = structuredClone(english);
  next.posts[0].fields.excerptEn += " Updated payload.";
  const predicted = await previewEnglishContent(f.pool, next);
  assert.deepEqual(await history(f.pool), ledger);
  const applied = await seedContentWithReport(f.pool, original, next);
  assert.deepEqual(applied.english, predicted);
  for (const key of Object.keys(groups)) assert.equal(applied.english[key].applied, 1);
  const after = await snapshot(f.pool);
  for (const [key, g] of Object.entries(groups))
    for (const row of after[key])
      for (const column of g.en.slice(1))
        assert.equal(row[column], cleared[key].find((old) => old.slug === row.slug)[column]);
  await f.pool.execute("UPDATE posts SET title_en='' WHERE slug=?", [next.posts[0].slug]);
  const beforeReplay = await snapshot(f.pool);
  assert.equal(
    (await seedContentWithReport(f.pool, original, next)).english.posts.alreadyApplied,
    1,
  );
  assert.deepEqual(await snapshot(f.pool), beforeReplay);
  const decode = (value) =>
    typeof value === "string" ? JSON.parse(value) : structuredClone(value);
  const oldHashes = decode(ledger.at(-1).ddl_hashes);
  const newHashes = decode((await history(f.pool)).at(-1).ddl_hashes);
  delete oldHashes._englishBackfill;
  delete newHashes._englishBackfill;
  assert.deepEqual(newHashes, oldHashes);
  await migrateContent(f.pool, resolve("backend/content-migrations"));
  assert.deepEqual(await snapshot(f.pool), beforeReplay);
});

test("one-shot markers include already-filled rows but leave drifted and missing records retryable", async (t) => {
  const f = await fixture(t);
  const { seedContentWithReport } = await import("../dist/content/seed.js");
  const data = {
    schema: 1,
    products: [],
    categories: [],
    posts: structuredClone(english.posts.slice(0, 2)),
  };
  const [filled, drift] = data.posts;
  data.posts.push({ ...structuredClone(filled), slug: "later-record" });
  await f.pool.execute(
    `UPDATE posts SET ${groups.posts.en.map((c) => `${c}='Authored'`).join(",")} WHERE slug=?`,
    [filled.slug],
  );
  await f.pool.execute("UPDATE posts SET title=CONCAT(title,' drift') WHERE slug=?", [drift.slug]);
  assert.deepEqual(
    (await seedContentWithReport(f.pool, original, data)).english.posts,
    counts(0, 1, [drift.slug], ["later-record"]),
  );
  await f.pool.execute("UPDATE posts SET title_en='' WHERE slug=?", [filled.slug]);
  await f.pool.execute("UPDATE posts SET title=? WHERE slug=?", [
    sources.posts.find((p) => p.slug === drift.slug).fields.title,
    drift.slug,
  ]);
  await f.pool.execute(
    "INSERT INTO posts(id,slug,title,excerpt,content,seo_title,seo_description,author_id,status,created_at,updated_at,revision) SELECT 'later-record','later-record',title,excerpt,content,seo_title,seo_description,author_id,'draft',created_at,updated_at,1 FROM posts WHERE slug=?",
    [filled.slug],
  );
  assert.deepEqual(
    (await seedContentWithReport(f.pool, original, data)).english.posts,
    counts(2, 0, [], [], [filled.slug]),
  );
});

test("one-shot marker writes roll back with English updates, and malformed markers fail closed", async (t) => {
  const f = await fixture(t);
  const { seedContentWithReport, previewEnglishContent } = await import("../dist/content/seed.js");
  const before = await snapshot(f.pool),
    ledger = await history(f.pool);
  const pool = {
    async getConnection() {
      const c = await f.pool.getConnection();
      return new Proxy(c, {
        get(target, key) {
          if (key === "execute")
            return (sql, args) => {
              if (/^UPDATE content_schema_migrations/.test(sql))
                throw Error("injected marker failure");
              return c.execute(sql, args);
            };
          const value = Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    },
  };
  await assert.rejects(seedContentWithReport(pool, original, english), /injected marker failure/);
  assert.deepEqual(await snapshot(f.pool), before);
  assert.deepEqual(await history(f.pool), ledger);
  await f.pool.query(
    "UPDATE content_schema_migrations SET ddl_hashes=JSON_SET(ddl_hashes,'$._englishBackfill',JSON_OBJECT('schema',99)) WHERE version=6",
  );
  const malformed = await history(f.pool);
  await assert.rejects(previewEnglishContent(f.pool, english), /Invalid English backfill ledger/);
  await assert.rejects(
    seedContentWithReport(f.pool, original, english),
    /Invalid English backfill ledger/,
  );
  assert.deepEqual(await snapshot(f.pool), before);
  assert.deepEqual(await history(f.pool), malformed);
});

test("concurrent one-shot fills commit a single durable application and preserve later clears", async (t) => {
  const f = await fixture(t);
  const { seedContentWithReport } = await import("../dist/content/seed.js");
  const first = await Promise.all([
    seedContentWithReport(f.pool, original, english),
    seedContentWithReport(f.pool, original, english),
  ]);
  assert.deepEqual(
    first.map((r) => r.inserted).sort((a, b) => a - b),
    [0, 88],
  );
  await f.pool.execute("UPDATE posts SET title_en='' WHERE slug=?", [english.posts[0].slug]);
  const before = await snapshot(f.pool),
    ledger = await history(f.pool);
  for (const report of await Promise.all([
    seedContentWithReport(f.pool, original, english),
    seedContentWithReport(f.pool, original, english),
  ]))
    assert.equal(report.english.posts.alreadyApplied, 1);
  assert.deepEqual(await snapshot(f.pool), before);
  assert.deepEqual(await history(f.pool), ledger);
});
async function snapshot(pool) {
  return Object.fromEntries(
    await Promise.all(
      Object.entries(groups).map(async ([key, g]) => [
        key,
        (await pool.query(`SELECT * FROM ${g.table} ORDER BY slug`))[0].map((r) => ({ ...r })),
      ]),
    ),
  );
}
function facts(rows) {
  return Object.fromEntries(
    Object.entries(rows).map(([key, records]) => [
      key,
      records.map((row) =>
        Object.fromEntries(
          Object.entries(row).filter(
            ([column]) => ![...groups[key].en, "revision", "updated_at"].includes(column),
          ),
        ),
      ),
    ]),
  );
}
async function fixture(t, live = true) {
  const f = await createAuthFixture(t, { visitorHistory: false });
  await migrateContent(f.pool, resolve("backend/content-migrations"));
  if (!live) return f;
  const seed = structuredClone(original);
  const extra = sources.posts.find((p) => !seed.posts.some((s) => s.slug === p.slug));
  seed.posts.push({
    slug: extra.slug,
    title: extra.fields.title,
    excerpt: extra.fields.excerpt,
    content: JSON.parse(extra.fields.content).html,
    seoTitle: extra.fields.seoTitle,
    seoDescription: extra.fields.seoDescription,
  });
  await seedContent(f.pool, seed);
  for (const [key, g] of Object.entries(groups)) {
    for (const s of sources[key])
      await f.pool.execute(
        `UPDATE ${g.table} SET ${g.source.map((c) => `${c}=?`).join(",")} WHERE slug=?`,
        [...g.keys.map((k) => s.fields[k]), s.slug],
      );
    await f.pool.query(
      `UPDATE ${g.table} SET ${g.en.map((c) => `${c}=''`).join(",")},revision=7,updated_at='2020-01-01 00:00:00.000'`,
    );
  }
  await f.pool.query(
    "UPDATE products SET name_en=NULL,description_en=NULL,material_en=NULL,image_alt_en=NULL,stock=23,reserved=3",
  );
  return f;
}

test("fills the live 74/11/3 by slug, preserves every non-EN field, and is a true no-op on replay", async (t) => {
  const f = await fixture(t);
  const { seedContentWithReport } = await import("../dist/content/seed.js");
  const before = await snapshot(f.pool);
  const first = await seedContentWithReport(f.pool, original, english);
  assert.equal(first.inserted, 88);
  assert.deepEqual(first.english, {
    products: counts(74),
    posts: counts(11),
    categories: counts(3),
  });
  const after = await snapshot(f.pool);
  assert.deepEqual(facts(after), facts(before));
  for (const [key, records] of Object.entries(after))
    for (const row of records) {
      const fields = english[key].find((r) => r.slug === row.slug).fields;
      for (const column of groups[key].en) {
        const field = column.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
        assert.equal(
          row[column],
          fields[field] === ""
            ? before[key].find((r) => r.slug === row.slug)[column]
            : fields[field],
        );
      }
      assert.equal(row.revision, 8);
      assert.notEqual(row.updated_at, "2020-01-01 00:00:00.000");
    }
  assert.deepEqual(await seedContentWithReport(f.pool, original, english), {
    inserted: 0,
    english: { products: counts(0, 74), posts: counts(0, 11), categories: counts(0, 3) },
  });
  assert.deepEqual(await snapshot(f.pool), after);
  console.log(
    "ENGLISH_LIVE_FILL_OK products=74 posts=11 categories=3; replay=0; VI/factual fields unchanged",
  );
});

test("preserves authored/whitespace English, skips entire drifted records, and reports missing slugs without resurrecting them", async (t) => {
  const f = await fixture(t);
  const { seedContentWithReport } = await import("../dist/content/seed.js");
  const data = structuredClone(english);
  const mixed = data.products[0].slug;
  await f.pool.execute(
    "UPDATE products SET name_en='Authored EN — giữ nguyên',material_en='   ',format_en='\t' WHERE slug=?",
    [mixed],
  );
  const complete = data.products.at(-1).slug;
  await f.pool.execute(
    `UPDATE products SET ${groups.products.en.map((c) => `${c}='Authored'`).join(",")} WHERE slug=?`,
    [complete],
  );
  const drift = {};
  for (const [key, g] of Object.entries(groups)) {
    const record = data[key][1];
    drift[key] = record.slug;
    await f.pool.execute(
      `UPDATE ${g.table} SET ${g.source[0]}=CONCAT(${g.source[0]},' — sửa VI'),${g.en[0]}='Existing EN' WHERE slug=?`,
      [record.slug],
    );
    data[key].push({ ...structuredClone(data[key][0]), slug: `missing-${key}` });
  }
  const before = await snapshot(f.pool);
  const result = await seedContentWithReport(f.pool, original, data);
  assert.deepEqual(result.english, {
    products: counts(72, 1, [drift.products], ["missing-products"]),
    posts: counts(10, 0, [drift.posts], ["missing-posts"]),
    categories: counts(2, 1, [], ["missing-categories"]),
  });
  const after = await snapshot(f.pool);
  assert.deepEqual(facts(after), facts(before));
  for (const key of Object.keys(groups))
    assert.deepEqual(
      after[key].find((r) => r.slug === drift[key]),
      before[key].find((r) => r.slug === drift[key]),
    );
  assert.deepEqual(
    after.products.find((r) => r.slug === complete),
    before.products.find((r) => r.slug === complete),
  );
  const row = after.products.find((r) => r.slug === mixed);
  assert.equal(row.name_en, "Authored EN — giữ nguyên");
  assert.equal(row.material_en, "   ");
  assert.equal(row.format_en, "\t");
  assert.equal(row.description_en, data.products[0].fields.descriptionEn);
});

test("fresh BiBi seed completes with the frozen pen post skipped and the live-only post not created", async (t) => {
  const f = await fixture(t, false);
  const { seedContentWithReport } = await import("../dist/content/seed.js");
  const result = await seedContentWithReport(f.pool, original, english);
  const pen = "cam-nang-chon-but-viet-cho-tung-nhu-cau";
  const extra = sources.posts.find((p) => !original.posts.some((s) => s.slug === p.slug)).slug;
  assert.deepEqual(result.english.posts, counts(9, 0, [pen], [extra]));
  assert.deepEqual(result.english.products, counts(0, 74));
  assert.deepEqual(result.english.categories, counts(3));
  const [posts] = await f.pool.query("SELECT * FROM posts ORDER BY slug");
  assert.equal(posts.length, 10);
  const skipped = posts.find((p) => p.slug === pen);
  assert.equal(
    skipped.content,
    JSON.stringify({ format: "html-v1", html: original.posts.find((p) => p.slug === pen).content }),
  );
  assert.equal(skipped.title_en, "");
  assert.equal(skipped.content_en, null);
  assert.equal(skipped.revision, 1);
  const before = await snapshot(f.pool);
  assert.equal(await seedContent(f.pool, original, english), 0);
  assert.deepEqual(await snapshot(f.pool), before);
  console.log("ENGLISH_FRESH_SEED_OK posts applied=9 drift=1 notFound=1; frozen VI seed unchanged");
});

test("completed translations remain already-filled after a VI edit, and a partially cleared row stays consumed", async (t) => {
  const f = await fixture(t);
  const { seedContentWithReport } = await import("../dist/content/seed.js");
  await seedContentWithReport(f.pool, original, english);
  for (const [key, g] of Object.entries(groups))
    await f.pool.execute(
      `UPDATE ${g.table} SET ${g.source[0]}=CONCAT(${g.source[0]},' edited') WHERE slug=?`,
      [english[key][0].slug],
    );
  const before = await snapshot(f.pool);
  const replay = await seedContentWithReport(f.pool, original, english);
  assert.deepEqual(replay.english, {
    products: counts(0, 74),
    posts: counts(0, 11),
    categories: counts(0, 3),
  });
  assert.deepEqual(await snapshot(f.pool), before);
  const slug = english.posts[0].slug;
  await f.pool.execute("UPDATE posts SET title_en='' WHERE slug=?", [slug]);
  const partial = await snapshot(f.pool);
  assert.deepEqual(
    (await seedContentWithReport(f.pool, original, english)).english.posts,
    counts(0, 10, [], [], [slug]),
  );
  assert.deepEqual(await snapshot(f.pool), partial);
});

test("read-only preview predicts writes and drift without changing rows or running seed", async (t) => {
  const f = await fixture(t);
  const { previewEnglishContent, seedContentWithReport } = await import("../dist/content/seed.js");
  const data = structuredClone(english);
  data.posts[0].sourceSha256 = "0".repeat(64);
  data.posts.push({ ...structuredClone(data.posts[1]), slug: "missing-preview" });
  const before = await snapshot(f.pool);
  const predicted = await previewEnglishContent(f.pool, data);
  assert.deepEqual(predicted, {
    products: counts(74),
    posts: counts(10, 0, [data.posts[0].slug], ["missing-preview"]),
    categories: counts(3),
  });
  assert.deepEqual(await snapshot(f.pool), before);
  assert.deepEqual((await seedContentWithReport(f.pool, original, data)).english, predicted);
  const after = await snapshot(f.pool);
  assert.deepEqual(
    await previewEnglishContent(f.pool, { schema: 1, products: [], posts: [], categories: [] }),
    zero(),
  );
  assert.deepEqual(await snapshot(f.pool), after);
  await assert.rejects(
    previewEnglishContent(
      {
        getConnection() {
          throw Error("must not connect");
        },
      },
      null,
    ),
    /English content/,
  );
});

test("read-only preview works before migration 006 and agrees with the post-migration fill", async (t) => {
  const f = await fixture(t, false);
  await f.pool.query(
    "ALTER TABLE posts DROP COLUMN title_en,DROP COLUMN excerpt_en,DROP COLUMN content_en,DROP COLUMN seo_title_en,DROP COLUMN seo_description_en",
  );
  await f.pool.query("ALTER TABLE content_categories DROP COLUMN name_en");
  await f.pool.query("DROP TABLE hero_slides");
  await f.pool.query("DROP TABLE page_blocks");
  await f.pool.query("DELETE FROM content_schema_migrations WHERE version>=6");
  await seedContent(f.pool, original);
  const { previewEnglishContent, seedContentWithReport } = await import("../dist/content/seed.js");
  const before = await snapshot(f.pool);
  assert.equal("title_en" in before.posts[0], false);
  const [ledger] = await f.pool.query("SELECT * FROM content_schema_migrations ORDER BY version");
  const predicted = await previewEnglishContent(f.pool, english);
  assert.deepEqual(predicted.products, counts(0, 74));
  assert.deepEqual(
    predicted.posts,
    counts(
      9,
      0,
      ["cam-nang-chon-but-viet-cho-tung-nhu-cau"],
      ["thiep-hoa-giay-xoan-moi-tam-thiep-la-mot-cau-chuyen-duoc-lam-bang-tay"],
    ),
  );
  assert.deepEqual(predicted.categories, counts(3));
  assert.deepEqual(await snapshot(f.pool), before);
  assert.deepEqual(
    (await f.pool.query("SELECT * FROM content_schema_migrations ORDER BY version"))[0],
    ledger,
  );
  await migrateContent(f.pool, resolve("backend/content-migrations"));
  assert.deepEqual((await seedContentWithReport(f.pool, original, english)).english, predicted);
});

test("empty payload is a no-op and malformed payload fails before acquiring a connection", async (t) => {
  const { backfillEnglishContent, backfillEnglishContentWithReport } =
    await import("../dist/content/english-backfill.js");
  const { seedContentWithReport } = await import("../dist/content/seed.js");
  const empty = { schema: 1, products: [], posts: [], categories: [] };
  const unused = {
    execute() {
      throw Error("unexpected query");
    },
  };
  assert.equal(await backfillEnglishContent(unused, empty), 0);
  assert.deepEqual(await backfillEnglishContentWithReport(unused, empty), zero());
  const invalid = structuredClone(english);
  invalid.posts[0].fields.excerptEn = null;
  await assert.rejects(
    seedContentWithReport(
      {
        getConnection() {
          throw Error("must not connect");
        },
      },
      original,
      invalid,
    ),
    /English content/,
  );
  await assert.rejects(
    seedContentWithReport(
      {
        getConnection() {
          throw Error("must not connect");
        },
      },
      original,
      null,
    ),
    /English content/,
  );
  const f = await fixture(t);
  const before = await snapshot(f.pool);
  assert.deepEqual(await seedContentWithReport(f.pool, original, empty), {
    inserted: 0,
    english: zero(),
  });
  assert.equal(await seedContent(f.pool, original), 0);
  assert.deepEqual(await snapshot(f.pool), before);
});

test("a failed write rolls back all English writes and returns no successful report", async (t) => {
  const f = await fixture(t);
  const { seedContentWithReport } = await import("../dist/content/seed.js");
  const before = await snapshot(f.pool);
  const pool = {
    async getConnection() {
      const c = await f.pool.getConnection();
      return new Proxy(c, {
        get(target, key) {
          if (key === "execute")
            return (sql, args) => {
              if (/^UPDATE `posts`/.test(sql)) throw Error("injected write failure");
              return c.execute(sql, args);
            };
          const v = Reflect.get(target, key);
          return typeof v === "function" ? v.bind(target) : v;
        },
      });
    },
  };
  await assert.rejects(seedContentWithReport(pool, original, english), /injected write failure/);
  assert.deepEqual(await snapshot(f.pool), before);
});

test("a concurrent English editor is serialized and preserved; the fill advances revision for stale-save protection", async (t) => {
  const f = await fixture(t);
  const { seedContentWithReport } = await import("../dist/content/seed.js");
  const editor = await f.pool.getConnection();
  t.after(() => editor.release());
  await editor.beginTransaction();
  const slug = english.products[0].slug;
  await editor.execute(
    "UPDATE products SET name_en='Concurrent editor',revision=revision+1 WHERE slug=?",
    [slug],
  );
  const [[{ thread }]] = await editor.query("SELECT CONNECTION_ID() AS thread");
  const [[{ version }]] = await f.pool.query("SELECT VERSION() AS version");
  const waiting = String(version).includes("MariaDB")
    ? "SELECT COUNT(*) n FROM information_schema.INNODB_LOCK_WAITS w JOIN information_schema.INNODB_TRX t ON t.trx_id=w.blocking_trx_id WHERE t.trx_mysql_thread_id=?"
    : "SELECT COUNT(*) n FROM performance_schema.data_lock_waits w JOIN performance_schema.threads t ON t.THREAD_ID=w.BLOCKING_THREAD_ID WHERE t.PROCESSLIST_ID=?";
  const fill = Promise.allSettled([seedContentWithReport(f.pool, original, english)]);
  let blocked = false;
  try {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      await delay(250);
      const [[{ n }]] = await f.pool.query(waiting, [thread]);
      if (String(n) !== "0") {
        blocked = true;
        break;
      }
    }
  } finally {
    await editor.commit();
  }
  const [outcome] = await fill;
  assert.equal(outcome.status, "fulfilled", outcome.reason?.stack);
  assert.equal(blocked, true, "fill must actually wait for the editor row lock");
  const result = outcome.value;
  assert.equal(result.english.products.applied, 74);
  const [[row]] = await f.pool.execute(
    "SELECT name_en,description_en,revision FROM products WHERE slug=?",
    [slug],
  );
  assert.equal(row.name_en, "Concurrent editor");
  assert.equal(row.description_en, english.products[0].fields.descriptionEn);
  assert.equal(row.revision, 9);
  const [stale] = await f.pool.execute(
    "UPDATE products SET name_en='Stale save' WHERE slug=? AND revision=8",
    [slug],
  );
  assert.equal(stale.affectedRows, 0);
});

test("real prepareContent invokes the shipped CLI and logs the committed production-sized fill", async (t) => {
  const f = await fixture(t);
  const dir = await mkdtemp(join(tmpdir(), "english-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const backend = join(dir, "backend");
  await mkdir(join(dir, "private"));
  await cp(resolve("backend/dist"), join(backend, "dist"), { recursive: true });
  await cp(resolve("backend/content-migrations"), join(backend, "content-migrations"), {
    recursive: true,
  });
  for (const name of ["content-seed.json", "content-translations.en.json", "content-capability.json"])
    await cp(resolve("backend", name), join(backend, name));
  await symlink(resolve("backend/node_modules"), join(backend, "node_modules"), "dir");
  const file = join(dir, "private/config.env");
  const db = f.dbConfig;
  await writeFile(
    file,
    Object.entries({
      DB_HOST: db.host,
      DB_PORT: String(db.port),
      DB_USER: db.user,
      DB_PASSWORD: db.password,
      DB_NAME: db.database,
    })
      .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
      .join("\n"),
    { mode: 0o600 },
  );
  const { default: metadata } = await import("../../ops/content-metadata.cjs");
  const { default: lifecycle } = await import("../../ops/content-lifecycle.cjs");
  const candidate = {
    dir,
    manifest: {
      releaseId: "isolated-test",
      content: await metadata.createContentMetadata(backend),
    },
  };
  const logs = [];
  const run = async (_config, _dir, action) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [join(backend, "dist/content/cli.js"), action.slice("content-".length)],
      { env: { ...process.env, NODE_ENV: "production", BIBI_PRIVATE_ENV_FILE: file } },
    );
    return JSON.parse(stdout);
  };
  const before = await snapshot(f.pool);
  assert.deepEqual(await run({}, dir, "content-english-preview"), {
    ok: true,
    dryRun: true,
    english: { products: counts(74), posts: counts(11), categories: counts(3) },
  });
  assert.deepEqual(await snapshot(f.pool), before);
  await lifecycle.prepareContent({}, null, candidate, {
    backupReceipt: { verified: true, profiles: true, sha256: "a".repeat(64), bytes: 100 },
    run,
    log: (v) => logs.push(v),
  });
  assert.deepEqual(logs[0], {
    event: "content-english-backfill",
    releaseId: "isolated-test",
    english: { products: counts(74), posts: counts(11), categories: counts(3) },
  });
  console.log("ENGLISH_PREPARE_CLI_OK " + JSON.stringify(logs[0]));
});

test("a blank site's generated English asset is empty and legacy fresh seeding remains supported", async (t) => {
  const f = await fixture(t, false);
  const dir = await mkdtemp(join(tmpdir(), "blank-english-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { writeEnglishContent } = await import("../../scripts/generate-content-translations.mjs");
  await writeEnglishContent(dir, resolve("tests/fixtures/site-blank"));
  const empty = await read(join(dir, "backend/content-translations.en.json"));
  assert.deepEqual(empty, { schema: 1, products: [], posts: [], categories: [] });
  const { seedContentWithReport } = await import("../dist/content/seed.js");
  const blank = { posts: [], products: [], contentCategories: [], productCategories: [] };
  assert.deepEqual(await seedContentWithReport(f.pool, blank, empty), {
    inserted: 0,
    english: zero(),
  });
  assert.ok((await seedContent(f.pool, original)) > 0);
  assert.equal(await seedContent(f.pool, original), 0);
});
