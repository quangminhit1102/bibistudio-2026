import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { inspectLocaleBundle } from "./site-locales-bundle.mjs";
import { loadSiteConfig } from "./site-html.mjs";

const config = { defaultLocale: "vi", locales: ["vi", "en"] };
const vi = { hello: "Xin chào", fallback: "Giữ nguyên" };
const en = { hello: "Hello", fallback: "Giữ nguyên" };
const source = (resource) => `export default ${JSON.stringify(resource)};`;
function valid() {
  return {
    manifest: {
      "index.html": {
        file: "assets/entry.js",
        css: ["assets/theme.css"],
        isEntry: true,
        imports: ["shared"],
        dynamicImports: ["app"],
      },
      shared: { file: "assets/shared.js", imports: ["cycle"] },
      cycle: { file: "assets/cycle.js", imports: ["shared"] },
      app: {
        file: "assets/app.js",
        src: "src/router.tsx",
        css: ["assets/theme.css"],
        imports: ["shared"],
        dynamicImports: ["site/locales/vi.json", "site/locales/en.json"],
      },
      "site/locales/vi.json": { file: "assets/vi.js", isDynamicEntry: true },
      "site/locales/en.json": { file: "assets/en.js", isDynamicEntry: true },
    },
    files: {
      "assets/theme.css": "body{color:black}",
      "assets/entry.js": "export const entry=1;",
      "assets/shared.js": "export const shared=2;",
      "assets/cycle.js": "export const cycle=3;",
      "assets/app.js": "export const app=4;",
      "assets/vi.js": source(vi),
      "assets/en.js": source(en),
    },
  };
}
async function fixture(t, value) {
  const dir = await mkdtemp(join(tmpdir(), "locale-bundle-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const files = { ...value.files, ".vite/manifest.json": JSON.stringify(value.manifest) };
  for (const [file, contents] of Object.entries(files)) {
    await mkdir(dirname(join(dir, file)), { recursive: true });
    await writeFile(join(dir, file), contents);
  }
  return dir;
}

test("manifest traversal follows transitive imports, handles cycles, deduplicates gzip files and leaves dictionaries async", async (t) => {
  const value = valid();
  const result = await inspectLocaleBundle(await fixture(t, value), config);
  assert.deepEqual(result.entryStatic.files, [
    "assets/cycle.js",
    "assets/entry.js",
    "assets/shared.js",
    "assets/theme.css",
  ]);
  assert.equal(
    result.entryStatic.gzipBytes,
    gzipSync(value.files["assets/entry.js"]).length +
      gzipSync(value.files["assets/shared.js"]).length +
      gzipSync(value.files["assets/cycle.js"]).length +
      gzipSync(value.files["assets/theme.css"]).length,
  );
  assert.deepEqual(result.dictionaries, { vi: "assets/vi.js", en: "assets/en.js" });
  assert.deepEqual(result.startupStatic.files, [
    "assets/app.js",
    "assets/cycle.js",
    "assets/entry.js",
    "assets/shared.js",
    "assets/theme.css",
  ]);
});

test("a one-locale scaffold needs only its configured default dictionary", async (t) => {
  const value = valid();
  delete value.manifest["site/locales/en.json"];
  delete value.files["assets/en.js"];
  value.manifest.app.dynamicImports.pop();
  const result = await inspectLocaleBundle(await fixture(t, value), {
    defaultLocale: "vi",
    locales: ["vi"],
  });
  assert.deepEqual(result.dictionaries, { vi: "assets/vi.js" });
});

const invalid = [
  [
    "raw-import payload compiled into another JS module",
    (v) => {
      v.files["assets/app.js"] += `const raw=${JSON.stringify(JSON.stringify(vi))};`;
    },
    /duplicate.*app/i,
  ],
  [
    "eager EN through transitive app imports",
    (v) => {
      v.manifest.app.imports.push("site/locales/en.json");
    },
    /static.*en/i,
  ],
  [
    "eager default through entry preloads",
    (v) => {
      v.manifest.shared.imports.push("site/locales/vi.json");
    },
    /static.*vi/i,
  ],
  [
    "missing async dictionary record",
    (v) => {
      delete v.manifest["site/locales/en.json"];
    },
    /missing.*en/i,
  ],
  [
    "missing dictionary file",
    (v) => {
      delete v.files["assets/en.js"];
    },
    /ENOENT|missing/i,
  ],
  [
    "orphan dictionary",
    (v) => {
      v.manifest.app.dynamicImports.pop();
    },
    /unreachable.*en/i,
  ],
  [
    "non-async dictionary",
    (v) => {
      v.manifest["site/locales/en.json"].isDynamicEntry = false;
    },
    /async.*en/i,
  ],
  [
    "EN importing VI for runtime fallback",
    (v) => {
      v.manifest["site/locales/en.json"].imports = ["site/locales/vi.json"];
    },
    /static.*vi/i,
  ],
  [
    "two manifest records for VI",
    (v) => {
      v.manifest["other/locales/vi.json"] = { file: "assets/duplicate.js", isDynamicEntry: true };
      v.files["assets/duplicate.js"] = source(vi);
    },
    /one.*vi/i,
  ],
  [
    "shared locale output file",
    (v) => {
      v.manifest["site/locales/en.json"].file = "assets/vi.js";
    },
    /distinct/i,
  ],
  [
    "inline default payload duplicate",
    (v) => {
      v.files["assets/app.js"] += source(vi);
    },
    /duplicate.*app/i,
  ],
  [
    "inline translated payload duplicate",
    (v) => {
      v.files["assets/shared.js"] += source(en);
    },
    /duplicate.*shared/i,
  ],
  [
    "two defaults in one module",
    (v) => {
      v.files["assets/vi.js"] += `const duplicate=${JSON.stringify(vi)};`;
    },
    /one.*dictionary|duplicate/i,
  ],
  [
    "raw dictionary download",
    (v) => {
      v.files["locales/vi.json"] = JSON.stringify(vi);
    },
    /raw.*vi/i,
  ],
  [
    "renamed raw dictionary download",
    (v) => {
      v.files["assets/copy.json"] = JSON.stringify(en);
    },
    /raw.*copy/i,
  ],
  [
    "raw JSON instead of hashed JS",
    (v) => {
      v.manifest["site/locales/en.json"].file = "assets/en.json";
      v.files["assets/en.json"] = JSON.stringify(en);
    },
    /module.*en|raw/i,
  ],
  [
    "incomplete effective locale",
    (v) => {
      v.files["assets/en.js"] = source({ hello: "Hello" });
    },
    /keys.*en/i,
  ],
  [
    "unresolved empty fallback",
    (v) => {
      v.files["assets/en.js"] = source({ ...en, fallback: "" });
    },
    /empty.*en/i,
  ],
  [
    "no dictionary object",
    (v) => {
      v.files["assets/en.js"] = "export default null;";
    },
    /dictionary.*en/i,
  ],
  [
    "no entry",
    (v) => {
      v.manifest["index.html"].isEntry = false;
    },
    /entry/i,
  ],
  [
    "dangling static import",
    (v) => {
      v.manifest.app.imports.push("lost");
    },
    /missing.*lost/i,
  ],
  [
    "unsafe output path",
    (v) => {
      v.manifest.shared.file = "../outside.js";
    },
    /unsafe/i,
  ],
];
for (const [name, mutate, error] of invalid)
  test(`rejects ${name}`, async (t) => {
    const value = valid();
    mutate(value);
    await assert.rejects(inspectLocaleBundle(await fixture(t, value), config), error);
  });

test("single-locale builds reject an accidentally emitted EN dictionary", async (t) => {
  await assert.rejects(
    inspectLocaleBundle(await fixture(t, valid()), { defaultLocale: "vi", locales: ["vi"] }),
    /unconfigured.*en/i,
  );
});

test("empty and absent manifest are actionable failures", async (t) => {
  const dir = await fixture(t, { manifest: {}, files: {} });
  await assert.rejects(inspectLocaleBundle(dir, config), /entry/i);
  await rm(join(dir, ".vite/manifest.json"));
  await assert.rejects(inspectLocaleBundle(dir, config), /manifest/);
});

if (process.env.I18N_BUILD_DIR)
  test("explicit real build keeps all configured dictionaries separate and async", async () => {
    const result = await inspectLocaleBundle(process.env.I18N_BUILD_DIR, await loadSiteConfig());
    console.log("I18N_BUILD_PAYLOAD", JSON.stringify(result));
  });
