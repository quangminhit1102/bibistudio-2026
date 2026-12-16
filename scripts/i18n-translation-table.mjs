import ts from "typescript";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { buildContentSeed, readCatalogueAssets } from "./generate-content-seed.mjs";
import { isMain, root } from "./runtime.mjs";
import { validateEnglishContent, englishSourceSha } from "./generate-content-translations.mjs";

const reviewStatus =
  "informational; Minh delegated merge authority 2026-12-03 21:32; ask before deploy";
const mergeAuthority = {
  delegatedBy: "Minh",
  delegatedAt: "2026-12-03 21:32",
  instruction: "tôi cho bạn toàn quyền, tới khi deploy thì hay hỏi tôi",
  deploymentRequiresConfirmation: true,
};

const inputFiles = [
  "site/locales/vi.json",
  "site/locales/en.json",
  "site/catalogue.config.ts",
  "site/site.config.ts",
  "src/data/catalogue.ts",
  "src/data/blog.ts",
  "backend/content-seed.json",
  "src/data/content-seed.generated.json",
  "scripts/i18n-translation-table.mjs",
  "site/content-translations.en.json",
  "site/content-translations.sources.json",
  "backend/content-translations.en.json",
  "backend/src/content/english-data.ts",
  "backend/src/seo/rich-content-readiness.ts",
  "scripts/generate-content-translations.mjs",
  "src/features/admin/content/rich-content.ts",
];
const hash = (value) => createHash("sha256").update(value).digest("hex");
const own = (object, key) => Object.hasOwn(object, key);
const populated = (value) => typeof value === "string" && Boolean(value.trim());
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export function parseConfig(source) {
  const file = ts.createSourceFile("config.ts", source, ts.ScriptTarget.Latest, true);
  const expression = file.statements.find(ts.isExportAssignment)?.expression;
  if (!expression || !ts.isCallExpression(expression) || expression.arguments.length !== 1)
    throw new Error("Expected a literal default config call");
  function literal(node) {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (node.kind === ts.SyntaxKind.NullKeyword) return null;
    if (
      ts.isPrefixUnaryExpression(node) &&
      node.operator === ts.SyntaxKind.MinusToken &&
      ts.isNumericLiteral(node.operand)
    )
      return -Number(node.operand.text);
    if (ts.isArrayLiteralExpression(node)) return node.elements.map(literal);
    if (ts.isObjectLiteralExpression(node)) {
      const entries = node.properties.map((property) => {
        if (
          !ts.isPropertyAssignment(property) ||
          !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
        )
          throw new Error("Config requires literal properties");
        return [property.name.text, literal(property.initializer)];
      });
      if (new Set(entries.map(([key]) => key)).size !== entries.length)
        throw new Error("Duplicate config property");
      return Object.fromEntries(entries);
    }
    throw new Error("Config values must be literal; source is never executed");
  }
  return literal(expression.arguments[0]);
}

function string(value) {
  if (value == null) return "";
  if (typeof value !== "string") throw new Error("Review values must be strings");
  return value;
}

function status(vi, en) {
  if (!populated(en))
    return populated(vi) ? "missing-en (VI display fallback; not translated)" : "missing-both";
  if (!populated(vi)) return "en-only";
  return vi === en ? "same-as-vi (verify shared name/text)" : "translated (unreviewed)";
}

export function collectRows({ vi, en, catalogue, site, seed, english, translationSources }) {
  const rows = [];
  const add = (source, key, vi, en, state) => {
    vi = string(vi);
    en = string(en);
    rows.push({ source, key, vi, en, status: state ?? status(vi, en) });
  };
  for (const key of new Set([...Object.keys(vi), ...Object.keys(en)]))
    add("site/locales/en.json", key, vi[key], en[key]);
  function pairs(source, key, vi, en) {
    if ((vi && typeof vi === "object") || (en && typeof en === "object")) {
      if ((vi != null && typeof vi !== "object") || (en != null && typeof en !== "object"))
        throw new Error("Localized values must have matching string/object shapes");
      for (const field of new Set([...Object.keys(vi ?? {}), ...Object.keys(en ?? {})]))
        pairs(source, `${key}/${field}`, vi?.[field], en?.[field]);
    } else add(source, key, vi, en);
  }
  function walk(value, source, key = "") {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        const id =
          item && typeof item === "object"
            ? (item.key ?? item.value ?? item.code ?? item.slug ?? item.id ?? index)
            : index;
        const path = `${key}/${id}`;
        if (
          typeof item === "string" &&
          (key.endsWith("/themes") || source === "site/site.config.ts")
        )
          add(source, path, item, item, "shared-literal");
        else walk(item, source, path);
      });
      return;
    }
    if (own(value, "vi") || own(value, "en")) {
      pairs(source, key, value.vi, value.en);
      return;
    }
    for (const [field, child] of Object.entries(value)) {
      const path = key ? `${key}/${field}` : field;
      if (field.endsWith("En")) {
        const base = field.slice(0, -2);
        const vi = value[`${base}Vi`] ?? value[base];
        let state;
        if (["materialEn", "formatEn"].includes(field) && !populated(vi) && !populated(child))
          state = "factual-unknown";
        if (["seoTitleEn", "seoDescriptionEn"].includes(field) && !populated(child)) {
          const from = (
            field === "seoTitleEn" ? ["nameEn"] : ["descriptionEn", "shortDescriptionEn"]
          ).find((key) => populated(value[key]));
          state = from
            ? `derived-seo (EN: ${from}; raw EN override empty)`
            : "derived-seo unavailable (missing EN source)";
        }
        add(source, path, vi, child, state);
      } else if (field.endsWith("Translations")) {
        pairs(source, path, value[field.slice(0, -12)], child?.en);
      } else if (source === "site/site.config.ts" && typeof child === "string") {
        if (own(value, `${field}Translations`)) continue;
        const legalIdentity = /^company\/(?:legalName|address)$/.test(path);
        const shared =
          /^(?:name|shortName|tagline|url|defaultLocale|admin\/title|i18n\/autoDetect\/fallbackLocale)$/.test(
            path,
          ) ||
          /(?:^|\/)(?:href|url|logo|icon|query|phone|phoneDisplay|phoneInternational|email|id|label|display|titleSuffix)$/.test(
            path,
          );
        add(
          source,
          path,
          child,
          shared ? child : "",
          legalIdentity
            ? "intentionally-vi-only (legal document identity)"
            : shared
              ? "shared-literal"
              : undefined,
        );
      } else walk(child, source, path);
    }
  }
  walk(catalogue, "site/catalogue.config.ts");
  walk(site, "site/site.config.ts");
  const replaced = new Set(english?.products.map((p) => p.slug) ?? []);
  walk(
    {
      ...seed,
      ...(seed.products ? { products: seed.products.filter((p) => !replaced.has(p.slug)) } : {}),
    },
    "backend/content-seed.json",
  );
  for (const group of ["products", "posts", "categories"]) {
    for (const record of english?.[group] ?? []) {
      const source = translationSources?.[group]?.find((s) => s.slug === record.slug);
      if (!source) throw new Error(`Missing translation source: ${group}/${record.slug}`);
      for (const [field, value] of Object.entries(record.fields)) {
        const base = field.slice(0, -2);
        const vi = source.fields[`${base}Vi`] ?? source.fields[base];
        let state;
        if (["materialEn", "formatEn"].includes(field) && !populated(vi) && !populated(value))
          state = "factual-unknown";
        if (["seoTitleEn", "seoDescriptionEn"].includes(field) && !populated(value)) {
          const from = (
            field === "seoTitleEn"
              ? [group === "posts" ? "titleEn" : "nameEn"]
              : group === "posts"
                ? ["excerptEn"]
                : ["descriptionEn", "shortDescriptionEn"]
          ).find((key) => populated(record.fields[key]));
          state = from
            ? `derived-seo (EN: ${from}; raw EN override empty)`
            : "derived-seo unavailable (missing EN source)";
        }
        add(
          "site/content-translations.en.json",
          `${group}/${record.slug}/${field}`,
          vi,
          value,
          state,
        );
      }
    }
  }
  rows.sort((a, b) => compare(a.source, b.source) || compare(a.key, b.key));
  if (new Set(rows.map((row) => `${row.source}:${row.key}`)).size !== rows.length)
    throw new Error("Duplicate review row identity");
  return rows;
}

const markdownCell = (value) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("|", "&#124;")
    .replace(/[\\`*_[\]]/g, "\\$&")
    .replace(/\r\n|\r|\n/g, "<br>");
const csvCell = (value) =>
  `"${(/^[\s]*[=+\-@]|^[\t\r\n]/.test(value) ? "'" + value : value).replaceAll('"', '""')}"`;

export function renderTable(rows, sourceSha) {
  if (!/^[a-f0-9]{40}$/.test(sourceSha)) throw new Error("Expected a full source SHA");
  const header = ["Source", "Key", "VI", "EN", "Status"];
  const cells = rows.map(({ source, key, vi, en, status }) => [source, key, vi, en, status]);
  const markdown = [
    "# VI | EN translation review — Minh",
    "",
    `Source base SHA: \`${sourceSha}\`. ${rows.length} rows. **Informational — not a merge gate.**`,
    "",
    `Minh delegated merge authority on ${mergeAuthority.delegatedAt}: “${mergeAuthority.instruction}”. This table is informational and does not gate merge. Delegation is not a claim of copy review or production approval; ask Minh before deploying.`,
    "",
    "Raw source values only: empty EN stays empty, never silently replaced by VI. Same-as-VI and shared literals are not assumed to be translations. Factual unknowns are not translation gaps. Empty optional SEO overrides derive from the EN field named in status; derived formatting is not duplicated here. Site-owned content rows pair the proposed English fill with captured live Vietnamese sources, including all 11 complete article bodies and 3 categories. They replace duplicate product seed rows, not the seed files. This export does not write data or enable publication.",
    "",
    "The receipt binds every input and both output digests. Source base SHA records HEAD at generation; file digests identify the exact working-tree inputs, including any uncommitted copy edits. CSV is UTF-8 with BOM, LF row separators and RFC 4180 quoting; an apostrophe makes formula-like cells inert in spreadsheet apps. Markdown shows markup as text and line breaks as `<br>`.",
    "",
    `| ${header.join(" | ")} |`,
    "| --- | --- | --- | --- | --- |",
    ...cells.map((row) => `| ${row.map(markdownCell).join(" | ")} |`),
    "",
  ].join("\n");
  const csv =
    "\ufeff" +
    [[...header, "Source base SHA"], ...cells.map((row) => [...row, sourceSha])]
      .map((row) => row.map(csvCell).join(","))
      .join("\n") +
    "\n";
  return { markdown, csv };
}

export async function loadInputs(directory = root) {
  const sourceFiles = Object.fromEntries(
    await Promise.all(
      inputFiles.map(async (file) => [file, await readFile(join(directory, file), "utf8")]),
    ),
  );
  const seed = JSON.parse(sourceFiles["backend/content-seed.json"]);
  const english = validateEnglishContent(
    JSON.parse(sourceFiles["site/content-translations.en.json"]),
  );
  const translationSources = JSON.parse(sourceFiles["site/content-translations.sources.json"]);
  assert.deepEqual(
    english,
    JSON.parse(sourceFiles["backend/content-translations.en.json"]),
    "Generated English content differs; run node scripts/generate-content-translations.mjs",
  );
  const sourceFields = {
    products: [
      "name",
      "description",
      "shortDescription",
      "materialVi",
      "formatVi",
      "imageAltVi",
      "seoTitle",
      "seoDescription",
    ],
    posts: ["title", "excerpt", "content", "seoTitle", "seoDescription"],
    categories: ["name"],
  };
  for (const [group, kind] of Object.entries({
    products: "product",
    posts: "post",
    categories: "category",
  })) {
    const sources = translationSources[group];
    assert.ok(Array.isArray(sources), `Missing translation sources: ${group}`);
    assert.equal(
      new Set(sources.map((s) => s.slug)).size,
      sources.length,
      "Duplicate translation source",
    );
    assert.deepEqual(
      sources.map((s) => s.slug).sort(),
      english[group].map((s) => s.slug).sort(),
      "Translation source slugs differ",
    );
    for (const record of english[group]) {
      const source = sources.find((s) => s.slug === record.slug);
      const digest = englishSourceSha(
        kind,
        sourceFields[group].map((key) => string(source.fields[key])),
      );
      assert.equal(
        record.sourceSha256,
        digest,
        `Translation source drift: ${group}/${record.slug}`,
      );
      assert.equal(
        source.sourceSha256,
        digest,
        `Translation source digest differs: ${group}/${record.slug}`,
      );
    }
  }
  assert.deepEqual(
    seed,
    JSON.parse(sourceFiles["src/data/content-seed.generated.json"]),
    "Generated seeds differ; regenerate content seed first",
  );
  const catalogueSource = sourceFiles["src/data/catalogue.ts"];
  assert.deepEqual(
    seed,
    buildContentSeed(
      catalogueSource,
      sourceFiles["src/data/blog.ts"],
      await readCatalogueAssets(catalogueSource, directory),
    ),
    "Seed is stale; regenerate content seed first",
  );
  return {
    vi: JSON.parse(sourceFiles["site/locales/vi.json"]),
    en: JSON.parse(sourceFiles["site/locales/en.json"]),
    catalogue: parseConfig(sourceFiles["site/catalogue.config.ts"]),
    site: parseConfig(sourceFiles["site/site.config.ts"]),
    seed,
    english,
    translationSources,
    sourceFiles: Object.fromEntries(
      Object.entries(sourceFiles).map(([file, text]) => [file, hash(text)]),
    ),
  };
}

async function artifacts(directory, sourceSha) {
  const inputs = await loadInputs(directory);
  const rows = collectRows(inputs);
  const { markdown, csv } = renderTable(rows, sourceSha);
  const count = (field) =>
    Object.fromEntries(
      [...new Set(rows.map((row) => row[field]))]
        .sort()
        .map((key) => [key, rows.filter((row) => row[field] === key).length]),
    );
  const receipt = {
    schema: 1,
    sourceSha,
    approval: reviewStatus,
    mergeAuthority,
    rows: rows.length,
    bySource: count("source"),
    byStatus: count("status"),
    sourceFiles: inputs.sourceFiles,
    outputs: { "translations.md": hash(markdown), "translations.csv": hash(csv) },
  };
  return {
    "translations.md": markdown,
    "translations.csv": csv,
    "receipt.json": JSON.stringify(receipt, null, 2) + "\n",
  };
}

export async function writeTables({ directory = root, outDir, sourceSha }) {
  if (!outDir) throw new Error("An explicit output directory is required");
  sourceSha ??= execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: directory,
    encoding: "utf8",
  }).trim();
  const files = await artifacts(directory, sourceSha);
  await mkdir(outDir, { recursive: true });
  for (const [file, text] of Object.entries(files)) await writeFile(join(outDir, file), text);
  return JSON.parse(files["receipt.json"]);
}

export async function checkTables({
  directory = root,
  outDir = join(directory, "docs/i18n-review"),
} = {}) {
  const receipt = JSON.parse(await readFile(join(outDir, "receipt.json"), "utf8"));
  for (const [file, expected] of Object.entries(await artifacts(directory, receipt.sourceSha))) {
    if ((await readFile(join(outDir, file), "utf8")) !== expected)
      throw new Error(
        `Translation table out of sync: ${file}. Regenerate with node scripts/i18n-translation-table.mjs --out-dir ${JSON.stringify(outDir)}`,
      );
  }
  return receipt;
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({
    options: { "out-dir": { type: "string" }, check: { type: "boolean" } },
  });
  const outDir = values["out-dir"] ? resolve(values["out-dir"]) : undefined;
  const receipt = values.check ? await checkTables({ outDir }) : await writeTables({ outDir });
  console.log(
    `TRANSLATION_TABLE_${values.check ? "IN_SYNC" : "WRITTEN"} ${receipt.rows} rows; ${receipt.approval}`,
  );
}
