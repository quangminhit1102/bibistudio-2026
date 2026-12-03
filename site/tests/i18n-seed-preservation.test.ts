import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { it } from "vitest";
import { buildContentSeed, readCatalogueAssets } from "../../scripts/generate-content-seed.mjs";
import { join } from "node:path";

it("English seed editing preserves every Vietnamese and factual seed field", async () => {
  const root = process.cwd();
  const catalogue = await readFile(join(root, "src/data/catalogue.ts"), "utf8");
  const blog = await readFile(join(root, "src/data/blog.ts"), "utf8");
  const seed = buildContentSeed(catalogue, blog, await readCatalogueAssets(catalogue));
  const withoutEnglish = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(withoutEnglish)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value)
              .filter(([key]) => key !== "en" && !key.endsWith("En") && !key.endsWith("_en"))
              .map(([key, child]) => [key, withoutEnglish(child)]),
          )
        : value;
  assert.equal(
    createHash("sha256")
      .update(JSON.stringify(withoutEnglish(seed)))
      .digest("hex"),
    "a43c9820bd0f17a0ed45983b74d48020573a1ca958c7f9486141d9f8d496ea7a",
  );
});
