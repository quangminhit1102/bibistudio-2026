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
    assert.match(code, /public\/test.png/);
    assert.doesNotMatch(code, /other.png/);
    assert.match(code, /JSON.parse/);
    assert.match(code, /[a-f0-9]{64}/);
    assert.doesNotMatch(code, /"format"|\/assets\/responsive\//);
    assert.equal(
      plugin.load.call(context, plugin.resolveId("@/lib/responsive-manifest")),
      "export default {};",
    );
    assert.equal(
      plugin.load.call(context, plugin.resolveId("@/lib/responsive-manifest?scope=empty")),
      "export default {};",
    );
    assert.equal(
      plugin.load.call(context, plugin.resolveId("@/lib/responsive-manifest?scope=missing")),
      "export default {};",
    );
    assert.equal(plugin.load.call(context, join(root, "src/other.ts")), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("missing Sharp warns and falls back outside release builds, but is fatal in release/CI", async () => {
  const root = await mkdtemp(join(tmpdir(), "responsive-optional-"));
  try {
    await mkdir(join(root, "site"));
    await writeFile(
      join(root, "site/performance.config.ts"),
      'export default {images:["public/test.png"],scopes:{home:["public/"]},widths:[80],quality:{avif:60,webp:82}}',
    );
    for (const required of [false, true]) {
      const warnings = [];
      const plugin = responsiveImagesPlugin({
        required,
        sharpLoader: async () => {
          throw new Error("Sharp missing");
        },
      });
      plugin.configResolved({ root, base: "/" });
      const context = {
        warn: (warning) => warnings.push(warning),
        emitFile: () => assert.fail("must not generate images"),
      };
      if (required) await assert.rejects(plugin.buildStart.call(context), /Sharp missing/);
      else {
        await plugin.buildStart.call(context);
        assert.match(warnings[0], /Sharp missing; serving original images/);
        assert.equal(
          plugin.load(plugin.resolveId("@/lib/responsive-manifest?scope=home")),
          "export default {};",
        );
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("collection groups contain only lazy imports and safely omit unknown collections", async () => {
  const root = await mkdtemp(join(tmpdir(), "responsive-groups-"));
  try {
    await mkdir(join(root, "site"));
    await writeFile(
      join(root, "site/performance.config.ts"),
      'export default {images:[],scopes:{"collection:one":[],"collection:two":[],home:[]},widths:[80],quality:{avif:60,webp:82}}',
    );
    const plugin = responsiveImagesPlugin();
    plugin.configResolved({ root, base: "/" });
    await plugin.buildStart.call({});
    const code = plugin.load(plugin.resolveId("@/lib/responsive-manifest?lazy-scope=collection"));
    assert.match(code, /one.*import\(/);
    assert.match(code, /two.*import\(/);
    assert.doesNotMatch(code, /home/);
    const { loadResponsiveImages } = await import(
      "data:text/javascript," + encodeURIComponent(code)
    );
    for (const slug of ["missing", "constructor", "toString", "__proto__"])
      assert.deepEqual(await loadResponsiveImages(slug), {});
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("public aliases reuse variants only when bytes match their configured original", async () => {
  const root = await mkdtemp(join(tmpdir(), "responsive-alias-"));
  try {
    await mkdir(join(root, "site"));
    await mkdir(join(root, "public"));
    const bytes = await sharp({ create: { width: 80, height: 40, channels: 3, background: "red" } })
      .png()
      .toBuffer();
    await writeFile(join(root, "site/desk.png"), bytes);
    await writeFile(join(root, "public/share.png"), bytes);
    await writeFile(
      join(root, "site/performance.config.ts"),
      'export default {images:["site/desk.png"],publicPaths:{"/share.png":"site/desk.png"},scopes:{home:["site/"]},widths:[80],quality:{avif:60,webp:82}}',
    );
    const plugin = responsiveImagesPlugin();
    plugin.configResolved({ root, base: "/base/" });
    await plugin.buildStart.call({ emitFile: () => "desk" });
    assert.match(
      plugin.load(plugin.resolveId("@/lib/responsive-manifest?scope=home")),
      /"\/share.png":"site\/desk.png"/,
    );
    await writeFile(join(root, "public/share.png"), Buffer.from("different"));
    await assert.rejects(
      plugin.buildStart.call({ emitFile: () => "desk" }),
      /must match its responsive original/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
