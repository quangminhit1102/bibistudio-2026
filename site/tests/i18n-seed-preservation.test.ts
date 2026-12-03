import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { expect, it } from "vitest";
import { products } from "@/data/catalogue";
import { catalogue, site } from "@/platform/site";
import { createLocaleCache, translatorFor } from "@/lib/i18n";
import { buildContentSeed, readCatalogueAssets } from "../../scripts/generate-content-seed.mjs";
import { join } from "node:path";

it("stores 74 descriptive English alternatives consistently in bundled and generated products", async () => {
  const seed = JSON.parse(await readFile("backend/content-seed.json", "utf8"));
  expect(seed.products).toHaveLength(74);
  expect(await readFile("src/data/content-seed.generated.json", "utf8")).toBe(
    await readFile("backend/content-seed.json", "utf8"),
  );
  for (const product of seed.products) {
    expect(product.imageAltEn).not.toMatch(/paper good|BiBi Studio/);
    expect(product.imageAltEn.length).toBeGreaterThan(25);
    expect(product.imageAltEn.length).toBeLessThan(150);
    expect(products.find(({ slug }) => slug === product.slug)?.imageAlt?.en).toBe(
      product.imageAltEn,
    );
  }
  const hearts = seed.products.find(
    ({ slug }: { slug: string }) => slug === "womens-day-hearts-card",
  );
  expect(
    seed.products.find(({ slug }: { slug: string }) => slug === "sun-will-rise-notebook")
      .imageAltEn,
  ).toBe(
    "Deep teal spiral notebook with an orange sun lettered 'Sun will rise and we will try again' on the cover and matching bookmark",
  );
  expect(hearts.nameEn).toBe("Women's Day Hundred Hearts");
  expect(hearts.shortDescriptionEn).not.toContain("Happy Women Day");
  expect(
    seed.products.find(({ slug }: { slug: string }) => slug === "love-yourself-notebook")
      .shortDescriptionEn,
  ).toContain("for journaling your feelings");
});

it("uses concise reviewed English copy without changing dictionary placeholders", async () => {
  const t = translatorFor(await createLocaleCache().get("en"));
  expect(t("aboutPage.intro.lead")).toBe("Small paper goods made to touch your heart.");
  expect(t("aboutPage.explore.collections")).toBe("Browse our collections");
  expect(t("productBar.about")).toBe("Product inquiries:");
  expect(t("contact.description")).toBe(
    `Contact ${site.name} or meet us at Nguyễn Văn Bình Book Street, District 1, Ho Chi Minh City.`,
  );
  expect(
    catalogue.attributes
      .flatMap((attribute) => (attribute.type === "select" ? attribute.options : []))
      .find(({ value }) => value === "tet")?.label.en,
  ).toBe("Tết & Lucky-Money Envelopes");
});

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
