import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { responsiveImagesPlugin } from "./responsive-images-plugin.mjs";

test("a brand without image configuration has empty route scopes", async () => {
  const root = await mkdtemp(join(tmpdir(), "responsive-blank-"));
  try {
    const plugin = responsiveImagesPlugin();
    plugin.configResolved({ root, base: "/" });
    await plugin.buildStart.call({ emitFile: () => "asset" });
    assert.equal(
      plugin.load(plugin.resolveId("@/lib/responsive-manifest?scope=journal")),
      "export default {};",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("route scopes replace virtual and resolved IDs without leaking data into shared or empty modules", async () => {
  const root = await mkdtemp(join(tmpdir(), "responsive-plugin-"));
  try {
    await mkdir(join(root, "site"));
    await mkdir(join(root, "public"));
    await sharp({ create: { width: 160, height: 80, channels: 3, background: "red" } })
      .png()
      .toFile(join(root, "public/test.png"));
    await sharp({ create: { width: 160, height: 80, channels: 3, background: "blue" } })
      .png()
      .toFile(join(root, "public/other.png"));
    await writeFile(
      join(root, "site/performance.config.ts"),
      'export default {images:["public/test.png","public/other.png"],scopes:{test:["public/test."],empty:[]},widths:[80,480],quality:{avif:60,webp:82}}',
    );
    const plugin = responsiveImagesPlugin({ siteDir: "site" });
    const context = { emitFile: () => "asset" };
    plugin.configResolved({ root, base: "/" });
    await plugin.buildStart.call(context);
    const virtual = plugin.resolveId("@/lib/responsive-manifest?scope=test");
    assert.ok(virtual);
    const resolved = join(root, "src/lib/responsive-manifest.ts?scope=test");
    const code = plugin.load.call(context, resolved);
    assert.equal(code, plugin.load.call(context, virtual));
    assert.match(code, /"\/test.png"/);
    assert.doesNotMatch(code, /other.png/);
    assert.match(code, /\/assets\/responsive\/[a-f0-9]{64}\.avif/);
    assert.equal(
      plugin.load.call(context, plugin.resolveId("@/lib/responsive-manifest")),
      "export default {};",
    );
    assert.equal(
      plugin.load.call(context, plugin.resolveId("@/lib/responsive-manifest?scope=empty")),
      "export default {};",
    );
    assert.throws(
      () => plugin.load.call(context, plugin.resolveId("@/lib/responsive-manifest?scope=missing")),
      /Unknown responsive image scope/,
    );
    assert.equal(plugin.load.call(context, join(root, "src/other.ts")), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
