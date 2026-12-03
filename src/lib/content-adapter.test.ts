import { describe, expect, it } from "vitest";
import { tx, type Localized } from "@/data/catalogue";
import { toPublicProduct } from "./content-adapter";
import type { PublicProductShape } from "./content-api";
import { attributeValue } from "./catalogue-attributes";

const apiProduct = (patch: Partial<PublicProductShape> = {}): PublicProductShape => ({
  slug: "paper-example",
  name: { vi: "Tên giấy", en: "Paper name" },
  description: { vi: "Mô tả giấy", en: "Paper description" },
  short_description: "Tóm tắt",
  short_description_en: "Summary",
  product_type: "paper-kind",
  collection: "paper-family",
  price: 0,
  compare_at: 0,
  images: ["/catalogue/example.webp"],
  image_alt: { vi: "Ảnh giấy", en: "Paper photograph" },
  dimensions: "A5",
  pages: "48",
  material: { vi: "Giấy", en: "Paper" },
  format: { vi: "Kẻ dòng", en: "Lined" },
  occasion: null,
  featured: false,
  sort_order: 7,
  seo_title: "",
  seo_description: "",
  seo_title_en: "",
  seo_description_en: "",
  ...patch,
});

describe("product display language", () => {
  it("uses every non-default name locale for a blank image alternative, retaining VI", () => {
    const name = { vi: "Tên giấy", en: "Paper name", fr: "Nom du papier" };
    const product = toPublicProduct(apiProduct({ name, image_alt: { vi: "", en: "" } }));
    expect(tx(product.imageAlt!, "fr")).toBe("Nom du papier");
    expect(tx(product.imageAlt!, "en")).toBe("Paper name");
    expect(product.imageAlt!.vi).toBe("Tên giấy");
  });
  it("selects an arbitrary non-default locale, falling back to the default per field", () => {
    const value = { vi: "Giấy", en: "Paper", fr: " Papier " };
    const blank = { ...value, fr: " \n" };
    expect(tx(value, "fr")).toBe(" Papier ");
    expect(tx(blank, "fr")).toBe("Giấy");
    expect(tx(value, "de")).toBe("Giấy");
    expect(tx(value)).toBe("Giấy");
  });
  it.each(["", " \n"])("uses the EN name when its image alternative is blank: %j", (blank) => {
    const raw = apiProduct({ image_alt: { vi: blank, en: blank } });
    const product = toPublicProduct(raw);
    expect(tx(product.imageAlt!, "en")).toBe("Paper name");
    expect(product.imageAlt!.vi).toBe(blank || "Tên giấy");
    expect(raw.image_alt).toEqual({ vi: blank, en: blank });
    const missingName = toPublicProduct({ ...raw, name: { vi: "Tên giấy", en: "" } });
    expect(tx(missingName.imageAlt!, "en")).toBe("Tên giấy");
  });
  it.each(["", " \n", null, undefined])(
    "uses the locale name when only its alt is blank: %j",
    (en) => {
      const raw = apiProduct({
        image_alt: { vi: "Ảnh giấy", en } as PublicProductShape["image_alt"],
      });
      const product = toPublicProduct(raw);
      expect(tx(product.imageAlt!, "en")).toBe("Paper name");
      expect(product.imageAlt!.vi).toBe("Ảnh giấy");
      expect(raw.image_alt).toEqual({ vi: "Ảnh giấy", en });
    },
  );
  it("preserves authored locale alternatives and falls back to the default alt if names are absent", () => {
    const product = toPublicProduct(
      apiProduct({ image_alt: { vi: "Ảnh giấy", en: " Paper photograph " } }),
    );
    expect(product.imageAlt!.en).toBe(" Paper photograph ");
    expect(
      toPublicProduct(
        apiProduct({ name: { vi: "", en: "" }, image_alt: { vi: "Ảnh giấy", en: "" } }),
      ).imageAlt!.en,
    ).toBe("Ảnh giấy");
    const name = { vi: "Tên giấy", en: "Paper name", fr: "Nom du papier" };
    expect(
      tx(
        toPublicProduct(apiProduct({ name, image_alt: { vi: "Ảnh giấy", en: "" } })).imageAlt!,
        "fr",
      ),
    ).toBe("Nom du papier");
  });
  it.each([undefined, null, "", " \n\t"])("falls back per field for absent EN %j", (en) => {
    const value = { vi: "Giấy", en } as Localized;
    expect(tx(value, "en")).toBe("Giấy");
    expect(tx(value, "vi")).toBe("Giấy");
  });

  it("selects nonblank English without trimming it or changing the default VI selection", () => {
    const value = Object.freeze({ vi: "Giấy", en: " Paper " });
    expect(tx(value, "en")).toBe(" Paper ");
    expect(tx(value)).toBe("Giấy");
  });

  it("adapts mixed API content independently and keeps raw readiness evidence unchanged", () => {
    const raw = apiProduct({
      description: { vi: "Mô tả giấy", en: " \n" },
      material: { vi: "Giấy", en: "" },
      attributes: { note: { vi: "Ghi chú", en: "Note" }, size: "A5" },
    });
    const before = structuredClone(raw);
    const product = toPublicProduct(raw);
    expect(tx(product.name, "en")).toBe("Paper name");
    expect(tx(product.description, "en")).toBe("Mô tả giấy");
    expect(tx(product.imageAlt!, "en")).toBe("Paper photograph");
    expect(tx(product.material!, "en")).toBe("Giấy");
    expect(tx(product.format!, "en")).toBe("Lined");
    expect(attributeValue(product, "note", "en")).toBe("Note");
    expect(attributeValue(product, "size", "en")).toBe("A5");
    expect(product.seoContent?.description.en).toBe(" \n");
    expect(product.seoContent?.name.en).toBe("Paper name");
    expect(product.slug).toBe("paper-example");
    expect(product.productType).toBe("paper-kind");
    expect(product.collection).toBe("paper-family");
    expect(product.sortOrder).toBe(7);
    expect(product.images).toEqual(["/catalogue/example.webp"]);
    expect(raw).toEqual(before);
  });
});
