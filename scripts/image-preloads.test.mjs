import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildImagePreloads } from "./image-preloads.mjs";
import { loadSiteConfig } from "./site-html.mjs";
import { imageSizes } from "../src/lib/image-sizes.ts";

test("preload source and crop sizing match the first picture format, never both formats", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "image-preloads-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "assets/responsive"), { recursive: true });
  const record = {
    source: "/image.webp",
    input: "site/image.webp",
    scopes: ["covers"],
    width: 1200,
    height: 800,
    variants: [
      { format: "avif", width: 480, url: "/small.avif" },
      { format: "avif", width: 1200, url: "/large.avif" },
      { format: "webp", width: 480, url: "/small.webp" },
    ],
  };
  await writeFile(join(dir, "assets/responsive/manifest-abc123.json"), JSON.stringify([record]));
  const policy = { sizes: "(min-width: 768px) 50vw, 100vw", coverRatio: "4/5", scope: "covers" };
  const result = await buildImagePreloads(
    { kinds: { home: "cover" }, policies: { cover: policy } },
    dir,
  );
  assert.deepEqual(result.policies.cover.images["/image.webp"], {
    imageSrcSet: "/small.avif 480w, /large.avif 1200w",
    imageSizes: imageSizes(policy, record),
    type: "image/avif",
  });
  assert.equal(
    imageSizes(policy, record),
    "(min-width: 768px) calc((50vw) * 1.875), calc((100vw) * 1.875)",
  );
  assert.equal(
    await buildImagePreloads(
      (await loadSiteConfig("tests/fixtures/site-blank")).imageDelivery,
      dir,
    ),
    undefined,
  );
  assert.equal(
    await buildImagePreloads({ kinds: {}, policies: {} }, join(dir, "missing")),
    undefined,
  );
  await writeFile(join(dir, "assets/responsive/manifest-def456.json"), "[]");
  await assert.rejects(buildImagePreloads({ kinds: {}, policies: {} }, dir), /Ambiguous/);
});
