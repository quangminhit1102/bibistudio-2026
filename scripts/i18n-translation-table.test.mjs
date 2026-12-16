import test from "node:test";
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  collectRows,
  parseConfig,
  renderTable,
  loadInputs,
  writeTables,
  checkTables,
} from "./i18n-translation-table.mjs";
import { root } from "./runtime.mjs";

const sourceSha = "7".repeat(40);
const empty = () => ({ vi: {}, en: {}, catalogue: {}, site: {}, seed: {} });

test("exports raw English post fields against live Vietnamese sources, without inventing optional SEO", () => {
  const fields = {
    titleEn: "A handmade story",
    excerptEn: "A little care.",
    contentEn: '{"format":"html-v1","html":"<p>Handmade.</p>"}',
    seoTitleEn: "",
    seoDescriptionEn: "",
  };
  const rows = collectRows({
    ...empty(),
    english: { schema: 1, products: [], categories: [], posts: [{ slug: "story", fields }] },
    translationSources: {
      products: [],
      categories: [],
      posts: [
        {
          slug: "story",
          fields: {
            title: "Câu chuyện",
            excerpt: "Chăm chút.",
            content: "Nội dung",
            seoTitle: "",
            seoDescription: "",
          },
        },
      ],
    },
  });
  assert.equal(rows.length, 5);
  assert.equal(rows.find((r) => r.key === "posts/story/titleEn").vi, "Câu chuyện");
  assert.equal(rows.find((r) => r.key === "posts/story/titleEn").en, "A handmade story");
  assert.equal(rows.find((r) => r.key === "posts/story/contentEn").en, fields.contentEn);
  assert.equal(rows.find((r) => r.key === "posts/story/seoTitleEn").en, "");
  assert.match(rows.find((r) => r.key === "posts/story/seoTitleEn").status, /titleEn/);
});

test("never silently skips an untranslated site-config string", () => {
  const rows = collectRows({
    ...empty(),
    site: {
      seo: { description: "VI description", ogImage: { alt: "VI alt" } },
      newlyAddedCopy: "New VI text",
    },
  });
  for (const key of ["seo/description", "seo/ogImage/alt", "newlyAddedCopy"]) {
    const row = rows.find((row) => row.key === key);
    assert.ok(row, key);
    assert.match(row.status, /^missing-en/);
  }
});

test("reconciles every dictionary key, seed English field and site-owned catalogue value", async () => {
  const inputs = await loadInputs(root);
  const rows = collectRows(inputs);
  const dictionary = rows.filter((row) => row.source === "site/locales/en.json");
  assert.equal(dictionary.length, Object.keys(inputs.vi).length);
  assert.deepEqual(
    dictionary.map((row) => row.key),
    Object.keys(inputs.vi).sort(),
  );
  for (const row of dictionary) {
    assert.equal(row.vi, inputs.vi[row.key]);
    assert.equal(row.en, inputs.en[row.key]);
  }
  for (const [table, records] of Object.entries(inputs.seed)) {
    if (table === "products") continue;
    for (const record of records) {
      const id = record.code ?? record.slug;
      for (const key of Object.keys(record).filter((key) => key.endsWith("En"))) {
        const row = rows.find((row) => row.key === `${table}/${id}/${key}`);
        assert.ok(row, `missing ${table}/${id}/${key}`);
        assert.equal(row.en, record[key] ?? "");
        const base = key.slice(0, -2);
        assert.equal(row.vi, record[`${base}Vi`] ?? record[base] ?? "");
      }
      for (const key of new Set([
        ...Object.keys(record.translations?.vi ?? {}),
        ...Object.keys(record.translations?.en ?? {}),
      ])) {
        assert.ok(rows.some((row) => row.key === `${table}/${id}/translations/${key}`));
      }
    }
  }
  const sourceKeys = {
    nameEn: "name",
    shortDescriptionEn: "shortDescription",
    descriptionEn: "description",
    materialEn: "materialVi",
    formatEn: "formatVi",
    imageAltEn: "imageAltVi",
    titleEn: "title",
    excerptEn: "excerpt",
    contentEn: "content",
    seoTitleEn: "seoTitle",
    seoDescriptionEn: "seoDescription",
  };
  for (const group of ["products", "posts", "categories"]) {
    for (const record of inputs.english[group]) {
      const source = inputs.translationSources[group].find((s) => s.slug === record.slug);
      for (const [field, en] of Object.entries(record.fields)) {
        const row = rows.find((r) => r.key === `${group}/${record.slug}/${field}`);
        assert.ok(row);
        assert.equal(row.source, "site/content-translations.en.json");
        assert.equal(row.en, en);
        assert.equal(row.vi, source.fields[sourceKeys[field]]);
      }
    }
  }
  assert.equal(rows.filter((row) => row.key.startsWith("products/")).length, 74 * 8);
  assert.equal(rows.filter((row) => row.key.startsWith("productTypes/")).length, 6 * 3);
  assert.equal(rows.filter((row) => row.key.startsWith("productCategories/")).length, 7 * 3);
  assert.equal(rows.filter((row) => row.source === "site/catalogue.config.ts").length, 31);
  assert.equal(rows.filter((row) => row.source === "site/site.config.ts").length, 58);
  for (const key of ["discovery/href", "discovery/icon"]) {
    const row = rows.find((item) => item.key === key);
    assert.equal(row.status, "shared-literal");
    assert.equal(row.en, row.vi);
  }
  assert.equal(rows.filter((row) => row.key.startsWith("posts/")).length, 11 * 5);
  assert.equal(rows.filter((row) => row.key.startsWith("categories/")).length, 3);
  const heroKeys = [
    "hero.carousel",
    "hero.chooseSlide",
    "hero.next",
    "hero.pause",
    "hero.play",
    "hero.previous",
    "hero.slideOf",
  ];
  assert.deepEqual(
    dictionary.filter((row) => row.key.startsWith("hero.")).map((row) => row.key),
    heroKeys,
  );
  assert.equal(rows.length, 1035 + heroKeys.length);
  assert.ok(
    dictionary.some(
      (row) =>
        row.key === "header.comingSoon" && row.vi === "Sắp ra mắt" && row.en === "Coming soon",
    ),
  );
  assert.ok(
    rows.some(
      (row) =>
        row.key === "blog.inVietnamese" &&
        row.vi === "Bằng tiếng Việt" &&
        row.en === "In Vietnamese",
    ),
  );
  assert.equal(rows.filter((row) => row.status.startsWith("derived-seo")).length, 168);
  assert.equal(rows.filter((row) => row.status === "factual-unknown").length, 148);
  assert.ok(rows.some((row) => row.en === "Everyday life" && row.vi === "Đời thường"));
  assert.ok(rows.some((row) => row.en === "Message us" && row.vi === "Nhắn tin"));
  assert.ok(rows.some((row) => row.en === "Phở" && row.status === "shared-literal"));
  assert.equal(new Set(rows.map((row) => `${row.source}:${row.key}`)).size, rows.length);
});

test("extracts literal configs without executing imports or source; rejects unsupported expressions", () => {
  assert.deepEqual(
    parseConfig(
      `throw Error('do not execute'); export default defineCatalogue({ themes: [{vi: 'Giấy', en: 'Paper'}], enabled: true, n: -2, extra: null });`,
    ),
    {
      themes: [{ vi: "Giấy", en: "Paper" }],
      enabled: true,
      n: -2,
      extra: null,
    },
  );
  assert.throws(
    () => parseConfig("export default defineCatalogue({ x: fetch('https://example.com') })"),
    /literal/i,
  );
  assert.throws(() => parseConfig("export default defineCatalogue({ ...unknown })"), /literal/i);
  assert.throws(() => parseConfig("export default defineCatalogue({ x: 1, x: 2 })"), /duplicate/i);
  assert.throws(() => parseConfig("export default missing"), /config/i);
});

test("preserves raw missing/fallback states, optional SEO and factual unknowns", () => {
  const rows = collectRows({
    ...empty(),
    vi: { missing: "Giấy", blank: "Trắng" },
    en: { missing: " \n", only: "Paper" },
    seed: {
      products: [
        {
          slug: "paper",
          name: "Giấy",
          nameEn: "",
          materialVi: null,
          materialEn: null,
          seoTitle: "",
          seoTitleEn: "",
          seoDescription: "",
          seoDescriptionEn: "",
          shortDescriptionEn: "Summary",
        },
      ],
    },
  });
  assert.equal(rows.find((row) => row.key === "missing").en, " \n");
  assert.equal(
    rows.find((row) => row.key === "missing").status,
    "missing-en (VI display fallback; not translated)",
  );
  assert.equal(rows.find((row) => row.key === "only").status, "en-only");
  assert.equal(rows.find((row) => row.key.endsWith("materialEn")).status, "factual-unknown");
  assert.equal(
    rows.find((row) => row.key.endsWith("seoTitleEn")).status,
    "derived-seo unavailable (missing EN source)",
  );
  assert.match(
    rows.find((row) => row.key.endsWith("seoDescriptionEn")).status,
    /shortDescriptionEn/,
  );
  assert.equal(rows.find((row) => row.key.endsWith("seoDescriptionEn")).en, "");
  assert.deepEqual(collectRows(empty()), []);
  assert.throws(() => collectRows({ ...empty(), en: { invalid: 42 } }), /string/i);
  assert.throws(
    () =>
      collectRows({
        ...empty(),
        seed: {
          products: [
            { slug: "a", nameEn: "A" },
            { slug: "a", nameEn: "B" },
          ],
        },
      }),
    /duplicate/i,
  );
});

test("sorts deterministically, escapes Markdown/CSV safely and retains placeholders and newlines", () => {
  const inputs = {
    ...empty(),
    vi: { z: "Dòng | <b> &\n{{count}}", a: 'Giấy "đẹp"' },
    en: { z: "Line | <b> &\n{{count}}", a: '=HYPERLINK("bad")' },
  };
  const rows = collectRows(inputs);
  const reversed = collectRows({
    ...inputs,
    vi: Object.fromEntries(Object.entries(inputs.vi).reverse()),
    en: Object.fromEntries(Object.entries(inputs.en).reverse()),
  });
  assert.deepEqual(rows, reversed);
  const { markdown, csv } = renderTable(rows, sourceSha);
  assert.ok(markdown.includes("Dòng &#124; &lt;b&gt; &amp;<br>{{count}}"));
  assert.ok(markdown.includes(sourceSha));
  assert.ok(markdown.includes("Informational — not a merge gate"));
  assert.ok(markdown.includes("2026-12-03 21:32"));
  assert.ok(markdown.includes("tôi cho bạn toàn quyền, tới khi deploy thì hay hỏi tôi"));
  assert.ok(csv.startsWith('\ufeff"Source","Key","VI","EN","Status","Source base SHA"\n'));
  assert.ok(csv.includes(`,"${sourceSha}"\n`));
  assert.ok(csv.includes('"Dòng | <b> &\n{{count}}"'));
  assert.ok(csv.includes('"Giấy ""đẹp"""'));
  assert.ok(csv.includes('"\'=HYPERLINK(""bad"")"'));
  assert.deepEqual(renderTable([], sourceSha), renderTable([], sourceSha));
  assert.throws(() => renderTable(rows, "not-a-sha"), /SHA/i);
});

test("SEO source labels follow runtime description-before-summary precedence without filling raw values", () => {
  const rows = collectRows({
    ...empty(),
    seed: {
      products: [
        {
          slug: "paper",
          seoDescriptionEn: "",
          descriptionEn: "Full description",
          shortDescriptionEn: "Short summary",
        },
      ],
    },
  });
  assert.equal(
    rows.find((row) => row.key.endsWith("seoDescriptionEn")).status,
    "derived-seo (EN: descriptionEn; raw EN override empty)",
  );
});

test("checked-in Markdown, CSV and digest receipt are in sync with the current inputs", async () => {
  const receipt = await checkTables({ directory: root, outDir: join(root, "docs/i18n-review") });
  assert.equal(receipt.rows, collectRows(await loadInputs(root)).length);
  assert.equal(
    receipt.approval,
    "informational; Minh delegated merge authority 2026-12-03 21:32; ask before deploy",
  );
  assert.deepEqual(receipt.mergeAuthority, {
    delegatedBy: "Minh",
    delegatedAt: "2026-12-03 21:32",
    instruction: "tôi cho bạn toàn quyền, tới khi deploy thì hay hỏi tôi",
    deploymentRequiresConfirmation: true,
  });
});

test("sync checking rejects edited inputs, edited outputs and missing files without writing", async () => {
  const outDir = await mkdtemp(join(tmpdir(), "translation-table-"));
  const directory = join(outDir, "input");
  try {
    const inputs = await loadInputs(root);
    for (const file of Object.keys(inputs.sourceFiles)) {
      await mkdir(dirname(join(directory, file)), { recursive: true });
      await cp(join(root, file), join(directory, file));
    }
    await mkdir(join(directory, "src/assets"), { recursive: true });
    await cp(join(root, "src/assets/catalogue"), join(directory, "src/assets/catalogue"), {
      recursive: true,
    });
    await writeTables({ directory, outDir, sourceSha });
    const dictionaryPath = join(directory, "site/locales/en.json");
    const originalDictionary = await readFile(dictionaryPath, "utf8");
    const changed = JSON.parse(originalDictionary);
    changed[Object.keys(changed)[0]] += " revised";
    await writeFile(dictionaryPath, JSON.stringify(changed));
    await assert.rejects(checkTables({ directory, outDir }), (error) => {
      assert.match(error.message, /out of sync/i);
      assert.match(error.message, /node scripts\/i18n-translation-table\.mjs --out-dir/);
      return true;
    });
    await writeFile(dictionaryPath, originalDictionary);
    for (const file of [
      "site/content-translations.en.json",
      "site/content-translations.sources.json",
      "backend/content-translations.en.json",
    ]) {
      const path = join(directory, file);
      const original = await readFile(path, "utf8");
      const changed = JSON.parse(original);
      const key = file.endsWith("sources.json") ? "name" : "nameEn";
      changed.products[0].fields[key] += " drift";
      await writeFile(path, JSON.stringify(changed));
      await assert.rejects(
        checkTables({ directory, outDir }),
        /Generated English content differs|Translation source drift|out of sync/,
      );
      await writeFile(path, original);
    }
    const csvPath = join(outDir, "translations.csv");
    const original = await readFile(csvPath, "utf8");
    await writeFile(csvPath, original + "stale");
    await assert.rejects(checkTables({ directory, outDir }), /out of sync/i);
    assert.equal(await readFile(csvPath, "utf8"), original + "stale");
    await writeFile(csvPath, original);
    const receiptPath = join(outDir, "receipt.json");
    const receipt = JSON.parse(await readFile(receiptPath, "utf8"));
    receipt.sourceFiles["site/locales/en.json"] = "0".repeat(64);
    await writeFile(receiptPath, JSON.stringify(receipt));
    await assert.rejects(checkTables({ directory, outDir }), /out of sync/i);
    await rm(csvPath);
    await assert.rejects(checkTables({ directory, outDir }));
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test("requires an explicit write destination and never rewrites the repository on an empty request", async () => {
  await assert.rejects(writeTables({ directory: root, sourceSha }), /explicit output directory/);
});
