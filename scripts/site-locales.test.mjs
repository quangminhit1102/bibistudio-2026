import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineMessages } from "../src/platform/site-contract.ts";
import * as localeCompiler from "./site-locales.mjs";
import { loadSiteConfig, loadSiteMessages } from "./site-html.mjs";
import {
  validateLocaleResources,
  resolveLocaleResources,
  readSiteLocales,
} from "./site-locales.mjs";

const original = JSON.parse(await readFile("site/tests/fixtures/vn-output.json", "utf8")).messages;
const reference = JSON.parse(await readFile("site/locales/vi.json", "utf8"));
const config = { defaultLocale: "vi", locales: ["vi", "en"] };

test("validated bundle retains raw empty and whitespace evidence independently of display fallback", async (t) => {
  const dir = await tree(t);
  const en = {
    ...reference,
    "about.title": "English SEO {siteName}",
    "about.description": "   ",
    "home.title": "",
  };
  await writeFile(join(dir, "locales/en.json"), JSON.stringify(en));
  assert.equal(typeof localeCompiler.readSiteLocaleBundle, "function");
  const bundle = await localeCompiler.readSiteLocaleBundle(dir, config);
  assert.deepEqual(bundle.raw.en, en);
  assert.equal(bundle.effective.en["about.description"], reference["about.description"]);
  assert.equal(bundle.effective.en["home.title"], reference["home.title"]);
  bundle.effective.en["about.title"] = "Different";
  assert.equal(bundle.raw.en["about.title"], "English SEO {siteName}");
});

test("publication locales must be unique configured locales", async (t) => {
  const dir = await tree(t);
  for (const indexableLocales of [["fr"], ["en", "en"], "en", null, [null]])
    await assert.rejects(
      readSiteLocales(dir, { ...config, seo: { indexableLocales } }),
      /indexableLocales/,
    );
});
async function tree(t) {
  const dir = await mkdtemp(join(tmpdir(), "site-locales-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "locales"));
  for (const locale of config.locales)
    await writeFile(join(dir, "locales", locale + ".json"), JSON.stringify(reference));
  return dir;
}

test("all 149 migrated default values match the immutable VN baseline", async () => {
  assert.equal(Object.keys(original).length, 149);
  const messages = await loadSiteMessages("site");
  assert.deepEqual(
    Object.fromEntries(Object.keys(original).map((key) => [key, messages[key]])),
    original,
  );
  const raw = JSON.parse(await readFile("site/locales/vi.json", "utf8"));
  assert.equal(raw["header.home"], "{siteName} — Trang chủ");
});

test("strict key, shape and placeholder validation names locale and key", () => {
  const reference = { "nav.home": "Trang chủ", greeting: "Hello {name}, {count}" };
  for (const [candidate, key] of [
    [{ greeting: reference.greeting }, "nav.home"],
    [{ ...reference, extra: "x" }, "extra"],
    [{ ...reference, greeting: {} }, "greeting"],
    [{ ...reference, greeting: 2 }, "greeting"],
    [{ ...reference, greeting: "Hello {person}, {count}" }, "greeting"],
    [{ ...reference, greeting: "Hello {name}" }, "greeting"],
  ])
    assert.throws(
      () => validateLocaleResources(reference, candidate, "en"),
      (error) => error.message.includes("en") && error.message.includes(key),
    );
  for (const candidate of [null, [], "text"])
    assert.throws(() => validateLocaleResources(reference, candidate, "en"), /en/);
  validateLocaleResources(
    reference,
    { "nav.home": "Home", greeting: "{count}: {name}, {name}" },
    "en",
  );
});

test("empty EN falls back exactly without mutating inputs or other placeholders", () => {
  const reference = { hello: "Xin chào {name}", space: " Giữ nguyên " };
  const candidate = { hello: "", space: "" };
  validateLocaleResources(reference, candidate, "en");
  assert.deepEqual(resolveLocaleResources(reference, candidate), reference);
  assert.deepEqual(candidate, { hello: "", space: "" });
});

test("configured locale files and canonical core keys are required", async (t) => {
  const dir = await tree(t);
  assert.deepEqual((await readSiteLocales(dir, config)).en, reference);
  await rm(join(dir, "locales/en.json"));
  await assert.rejects(readSiteLocales(dir, config), /en.*ENOENT|ENOENT.*en/);
  await writeFile(join(dir, "locales/en.json"), "{");
  await assert.rejects(readSiteLocales(dir, config), /en.*JSON|JSON.*en/);
  await writeFile(join(dir, "locales/en.json"), JSON.stringify(reference));
  await writeFile(
    join(dir, "locales/vi.json"),
    JSON.stringify({ ...reference, "new.pageKey": "New" }),
  );
  await assert.rejects(readSiteLocales(dir, config), /new.pageKey/);
  await writeFile(join(dir, "locales/vi.json"), JSON.stringify({ ...reference, "nav.home": "" }));
  await assert.rejects(readSiteLocales(dir, config), /vi.*nav.home/);
});

test("parity includes a newly added page key, not a frozen old-key subset", () => {
  assert.throws(
    () => validateLocaleResources({ ...original, "new.pageKey": "Page" }, original, "en"),
    /en.*new.pageKey/,
  );
});

test("locale configuration is nonempty, unique and cannot escape the site", async (t) => {
  const dir = await tree(t);
  for (const cfg of [
    { locales: [], defaultLocale: "vi" },
    { locales: ["vi", "vi"], defaultLocale: "vi" },
    { locales: ["vi"], defaultLocale: "en" },
    { locales: ["../vi"], defaultLocale: "../vi" },
  ])
    await assert.rejects(readSiteLocales(dir, cfg), /locale/i);
});

test("blank site owns a complete single-locale dictionary without EN", async () => {
  const cfg = await loadSiteConfig("tests/fixtures/site-blank");
  const resources = await readSiteLocales("tests/fixtures/site-blank", cfg);
  assert.deepEqual(Object.keys(resources), ["vi"]);
  assert.deepEqual(Object.keys(resources.vi).sort(), Object.keys(reference).sort());
  assert.doesNotMatch(JSON.stringify(resources), /BiBi/);
});

test("runtime defineMessages rejects unexpected and non-string values", () => {
  assert.throws(() => defineMessages({ ...reference, extra: "bad" }), /extra/);
  assert.throws(() => defineMessages({ ...reference, "nav.home": {} }), /nav.home/);
  for (const value of [null, [], "bad"]) assert.throws(() => defineMessages(value));
});
