import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeSeoSite } from "../../scripts/seo-site.mjs";
import * as model from "../dist/seo/model.js";
import { decideSeoLocale } from "../dist/seo/locale-policy.js";

test("generated locale metadata is serializable and leaves legacy heads unchanged", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "locale-snapshot-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const outputFile = join(directory, "seo-site.json");
  await writeSeoSite({ siteDir: "site", outputFile });
  const current = JSON.parse(await readFile(outputFile, "utf8"));
  const { localeVariants, localePublication, ...legacy } = current;
  assert.ok(localeVariants);
  assert.deepEqual(localePublication.indexableLocales, ["vi", "en"]);
  assert.deepEqual(localeVariants.vi.staticPages, current.staticPages);
  assert.equal(localeVariants.en.locale, "en");
  assert.equal(Object.hasOwn(localeVariants.en.messages, "privacy.text"), false);
  assert.deepEqual(JSON.parse(JSON.stringify(current)), current);
  for (const [path, kind] of [
    ["/", "home"],
    ["/about", "about"],
    ["/contact", "contact"],
  ]) {
    assert.equal(model.STATIC_SEO_KEYS[path].length, 2);
    const page = { kind, path, ...current.staticPages[path], breadcrumbs: [] };
    const withheld = {
      ...current,
      localePublication: { ...localePublication, indexableLocales: ["vi"] },
    };
    assert.deepEqual(model.buildSeoHead(withheld, page), model.buildSeoHead(legacy, page));
    const published = model.buildSeoHead(current, page, await decideSeoLocale(current, page, "vi"));
    assert.deepEqual(
      published.alternates.map((link) => link.hreflang),
      ["vi", "en", "x-default"],
    );
  }
});
