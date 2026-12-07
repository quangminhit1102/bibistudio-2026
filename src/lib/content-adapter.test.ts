import { describe, expect, it } from "vitest";
import { tx, type Localized } from "@/data/catalogue";
import { toPublicProduct } from "./content-adapter";
import { staticPostToView, toPublicPost } from "./blog-content-adapter";
import type { PublicPostShape, PublicProductShape } from "./content-api";
import type { Translate } from "./messages";
import { attributeValue } from "./catalogue-attributes";

const translate = ((key: string) => key) as Translate;
const postFixture = (patch: Partial<PublicPostShape> = {}): PublicPostShape => ({
  slug: "locale-display",
  title: "Bài tiếng Việt",
  excerpt: "Tóm tắt VI",
  content: JSON.stringify({ format: "html-v1", html: "<p>Nội dung VI</p>" }),
  category_name: "Cảm hứng",
  author_name: "Tác giả",
  publish_at: "2020-01-02T00:00:00Z",
  read_time: "",
  cover_url: "",
  seo_title: "SEO VI",
  seo_description: "Mô tả VI",
  title_en: "An English story",
  excerpt_en: "English summary",
  content_en: JSON.stringify({
    format: "html-v1",
    html: "<h2>English story</h2><p>English body</p>",
  }),
  category_name_en: "Inspiration",
  seo_title_en: "English SEO",
  seo_description_en: "English description",
  en_content_available: true,
  ...patch,
});

describe("post display language", () => {
  it("selects whole English content for ready details and body-free summaries without mutating the API", () => {
    const raw = postFixture(),
      original = structuredClone(raw);
    expect(toPublicPost(raw, translate, "en")).toMatchObject({
      title: raw.title_en,
      excerpt: raw.excerpt_en,
      category: "Inspiration",
      contentLocale: "en",
      enContentAvailable: true,
      content: { kind: "html", html: raw.content_en },
    });
    const { content: _vi, content_en: _en, ...summary } = raw;
    expect(toPublicPost(summary, translate, "en")).toMatchObject({
      title: raw.title_en,
      contentLocale: "en",
      enContentAvailable: true,
    });
    expect(raw).toEqual(original);
    expect(toPublicPost(raw, translate, "vi")).toMatchObject({
      title: raw.title,
      excerpt: raw.excerpt,
      category: raw.category_name,
      contentLocale: "vi",
      enContentAvailable: true,
      content: { html: raw.content },
    });
  });
  it.each([
    { en_content_available: false },
    { title_en: "\u200b" },
    { content_en: "" },
    { content_en: JSON.stringify({ format: "html-v1", html: "<p>&ensp;</p>" }) },
  ])("falls back as a whole on partial/unready English (%j)", (patch) => {
    const raw = postFixture(patch);
    expect(toPublicPost(raw, translate, "en")).toMatchObject({
      title: raw.title,
      excerpt: raw.excerpt,
      category: raw.category_name_en,
      contentLocale: "vi",
      enContentAvailable: false,
      content: { html: raw.content },
    });
  });
  it.each([undefined, "", " ", "\u200b"])(
    "keeps VI category chrome when its EN name is absent (%j)",
    (category_name_en) => {
      expect(
        toPublicPost(
          postFixture({ en_content_available: false, category_name_en }),
          translate,
          "en",
        ).category,
      ).toBe("Cảm hứng");
    },
  );
  it.each(["", " \n", "\u200b"])(
    "does not mix VI excerpts into English when blank (%j), while optional category names fall back",
    (excerpt_en) => {
      expect(
        toPublicPost(postFixture({ excerpt_en, category_name_en: " " }), translate, "en"),
      ).toMatchObject({ excerpt: "", category: "Cảm hứng", contentLocale: "en" });
    },
  );
  it("keeps static fallback Vietnamese and unready", () => {
    expect(
      staticPostToView({
        slug: "legacy",
        title: "Bài tiếng Việt",
        excerpt: "",
        category: "",
        author: "",
        date: "",
        readTime: "",
        coverImage: "",
        content: [{ type: "paragraph", text: "Nội dung" }],
      }),
    ).toMatchObject({
      title: "Bài tiếng Việt",
      contentLocale: "vi",
      enContentAvailable: false,
    });
  });
});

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
