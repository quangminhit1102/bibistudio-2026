import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile, readdir, rm, stat } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { root } from "./runtime.mjs";
import { createSite } from "./new-site.mjs";
import { loadSiteConfig, loadSiteMessages } from "./site-html.mjs";

test("a site created from the blank one loads from its new folder", async () => {
  const folder = `.superpowers/new-site-test-${process.pid}/deep/site`;
  try {
    const target = await createSite(folder);
    assert.equal((await loadSiteConfig(target)).name, "Northwind Studio");
    const tsconfig = JSON.parse(await readFile(join(target, "tsconfig.json"), "utf8"));
    assert.equal(tsconfig.extends, "../../../../tsconfig.json");
    assert.deepEqual(tsconfig.compilerOptions.paths["@/*"], ["../../../../src/*"]);
    const resources = JSON.parse(await readFile(join(target, "locales/vi.json"), "utf8"));
    assert.deepEqual(Object.keys(resources), Object.keys(await loadSiteMessages(target)));
    assert.equal(resources["header.home"], "{siteName} — Trang chủ");
    assert.deepEqual(await readdir(join(target, "locales")), ["vi.json"]);
    await assert.rejects(stat(join(target, "messages/vi.ts")), { code: "ENOENT" });
    const outDir = join(root, `.superpowers/new-site-test-${process.pid}/build`);
    await promisify(execFile)(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { build } from "vite"; await build({ configFile: "vite.cpanel.config.ts", publicDir: false, logLevel: "silent", build: { outDir: ${JSON.stringify(outDir)} } });`,
      ],
      { cwd: root, env: { ...process.env, SITE_DIR: target }, timeout: 180000 },
    );
    const manifest = JSON.parse(await readFile(join(outDir, ".vite/manifest.json"), "utf8"));
    assert.deepEqual(
      Object.keys(manifest)
        .filter((key) => /\/locales\//.test(key))
        .map((key) => key.split("/").pop()),
      ["vi.json"],
    );
    assert.match(await readFile(join(outDir, "index.html"), "utf8"), /Northwind Studio/);
    await assert.rejects(createSite(folder), /already exists/);
  } finally {
    await rm(join(root, `.superpowers/new-site-test-${process.pid}`), {
      recursive: true,
      force: true,
    });
  }
});
test("the default site folder is refused while it exists, and a folder outside the repository always", async () => {
  await stat(join(root, "site"));
  await assert.rejects(createSite(), /already exists/);
  await assert.rejects(createSite("../elsewhere"), /inside the repository/);
});
