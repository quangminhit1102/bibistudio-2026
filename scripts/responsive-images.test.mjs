import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { createHash } from "node:crypto";
import sharp from "sharp";
import {
  buildImageVariants,
  isPathInside,
  validateResponsiveAssets,
} from "./responsive-images.mjs";

test("image containment handles native Windows and POSIX paths without prefix collisions", () => {
  for (const [paths, root] of [
    [win32, "C:\\site"],
    [posix, "/site"],
  ]) {
    assert.equal(isPathInside(root, paths.join(root, "public", "image.jpg"), paths), true);
    assert.equal(isPathInside(root, paths.join(root, "..image.jpg"), paths), true);
    assert.equal(isPathInside(root, root, paths), false);
    assert.equal(isPathInside(root, paths.join(root, "..", "image.jpg"), paths), false);
    assert.equal(isPathInside(root, root + "-other/image.jpg", paths), false);
  }
  assert.equal(isPathInside("C:\\site", "D:\\site\\image.jpg", win32), false);
});

test("an empty image allowlist does not require generation", async () => {
  assert.deepEqual(
    await buildImageVariants({
      inputs: [],
      outputDir: "unused",
      widths: [480],
      quality: { avif: 60, webp: 82 },
    }),
    [],
  );
});

test("variants preserve originals, aspect, alpha and profiles with deterministic content hashes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "responsive-test-"));
  try {
    const file = join(dir, "original.png");
    await sharp({
      create: {
        width: 160,
        height: 80,
        channels: 4,
        background: { r: 190, g: 80, b: 40, alpha: 0.5 },
      },
    })
      .withIccProfile("p3")
      .png()
      .toFile(file);
    const original = await readFile(file);
    const options = {
      inputs: [{ source: "/original.png", file }],
      outputDir: join(dir, "out"),
      widths: [80, 80, 480],
      quality: { avif: 60, webp: 82 },
    };
    const result = await buildImageVariants(options);
    assert.deepEqual(
      result.map(({ width, height }) => [width, height]),
      [[160, 80]],
    );
    assert.deepEqual(
      result[0].variants.map(({ width }) => width),
      [80, 80, 160, 160],
    );
    for (const variant of result[0].variants) {
      const bytes = await readFile(join(options.outputDir, variant.url.split("/").at(-1)));
      assert.equal(createHash("sha256").update(bytes).digest("hex"), variant.sha256);
      assert.ok(variant.url.includes(variant.sha256));
      const metadata = await sharp(bytes).metadata();
      assert.equal(metadata.width, variant.width);
      assert.equal(metadata.height, variant.width / 2);
      assert.equal(metadata.hasAlpha, true);
      assert.ok(metadata.icc?.length);
      const expected = await sharp(original).toColourspace("srgb").raw().toBuffer();
      const actual = await sharp(bytes).toColourspace("srgb").raw().toBuffer();
      for (let channel = 0; channel < 4; channel++)
        assert.ok(Math.abs(expected[channel] - actual[channel]) <= 8, "Color and alpha preserved");
    }
    assert.deepEqual(await buildImageVariants(options), result);
    assert.deepEqual(await readFile(file), original);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("orientation is normalized without changing the displayed aspect", async () => {
  const dir = await mkdtemp(join(tmpdir(), "responsive-orientation-"));
  try {
    const file = join(dir, "rotated.jpg");
    await sharp({ create: { width: 80, height: 40, channels: 3, background: "red" } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toFile(file);
    const [image] = await buildImageVariants({
      inputs: [{ source: "/rotated.jpg", file }],
      outputDir: join(dir, "out"),
      widths: [20, 100],
      quality: { avif: 60, webp: 82 },
    });
    assert.equal(image.width, 40);
    assert.equal(image.height, 80);
    for (const variant of image.variants) {
      const metadata = await sharp(join(dir, "out", variant.url.split("/").at(-1))).metadata();
      assert.equal(metadata.height, variant.width * 2);
      assert.ok(!metadata.orientation || metadata.orientation === 1);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("empty inputs are valid and invalid settings, unsupported and missing inputs fail", async () => {
  const dir = await mkdtemp(join(tmpdir(), "responsive-invalid-"));
  try {
    const options = { outputDir: join(dir, "out"), widths: [480], quality: { avif: 60, webp: 82 } };
    assert.deepEqual(await buildImageVariants({ ...options, inputs: [] }), []);
    await assert.rejects(buildImageVariants({ ...options, inputs: [], widths: [0] }), /width/i);
    const file = join(dir, "not-image.txt");
    await writeFile(file, "not an image");
    await assert.rejects(
      buildImageVariants({ ...options, inputs: [{ source: "/bad.txt", file }] }),
      /unsupported/i,
    );
    await assert.rejects(
      buildImageVariants({
        ...options,
        inputs: [{ source: "/missing.png", file: join(dir, "missing.png") }],
      }),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("build validation checks content-addressed variants and retained originals", async () => {
  const dir = await mkdtemp(join(tmpdir(), "responsive-validation-"));
  try {
    const file = join(dir, "original.png");
    await sharp({ create: { width: 16, height: 8, channels: 3, background: "red" } })
      .png()
      .toFile(file);
    const outputDir = join(dir, "assets/responsive");
    const records = await buildImageVariants({
      inputs: [{ source: "/original.png", file }],
      outputDir,
      widths: [8],
      quality: { avif: 60, webp: 82 },
    });
    const body = JSON.stringify(records);
    const digest = createHash("sha256").update(body).digest("hex");
    await writeFile(join(outputDir, `manifest-${digest}.json`), body);
    await validateResponsiveAssets(dir);
    await writeFile(join(dir, records[0].variants[0].url.slice(1)), "corrupt");
    await assert.rejects(validateResponsiveAssets(dir), /hash mismatch/);
    await rm(file);
    await assert.rejects(validateResponsiveAssets(dir), /ENOENT/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
