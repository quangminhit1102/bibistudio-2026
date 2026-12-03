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
