import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  readRichContent,
  sanitizeRichHtml,
  writeRichContent,
} from "../../src/features/admin/content/rich-content";

const json = (file: string) => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
const signature = (raw: string) => {
  const root = document.createElement("div");
  root.innerHTML = readRichContent(raw);
  return [...root.querySelectorAll("*")].map((el) => ({
    tag: el.tagName,
    attributes: [...el.attributes]
      .filter((a) => !["alt", "title"].includes(a.name))
      .map((a) => [a.name, a.value]),
  }));
};

describe("reviewable English content", () => {
  it("uses the same raw readiness for every reviewed article, display and cleared fallback", async () => {
    const { postLocaleReady } = await import("../../backend/src/seo/content-readiness");
    const { toPublicPost } = await import("../../src/lib/blog-content-adapter");
    const data = json("../content-translations.en.json");
    const sources = json("../content-translations.sources.json");
    for (const post of data.posts) {
      const vi = sources.posts.find((p: { slug: string }) => p.slug === post.slug).fields;
      const raw: Parameters<typeof toPublicPost>[0] = {
        slug: post.slug,
        title: vi.title,
        content: vi.content,
        excerpt: vi.excerpt,
        title_en: post.fields.titleEn,
        content_en: post.fields.contentEn,
        excerpt_en: post.fields.excerptEn,
        en_content_available: true,
        category_name: null,
        author_name: null,
        publish_at: null,
        read_time: null,
        cover_url: null,
        seo_title: vi.seoTitle,
        seo_description: vi.seoDescription,
      };
      expect(postLocaleReady(raw, "en")).toBe(true);
      expect(toPublicPost(raw, (key) => key, "en").contentLocale).toBe("en");
      const cleared = { ...raw, title_en: "", content_en: "", en_content_available: false };
      expect(postLocaleReady(cleared, "en")).toBe(false);
      const fallback = toPublicPost(cleared, (key) => key, "en");
      expect(fallback.contentLocale).toBe("vi");
      expect(fallback.title).toBe(vi.title);
    }
  });
  it("keeps reviewed meaning, US English and the khai giảng cultural gloss", () => {
    const data = json("../content-translations.en.json");
    const fields = data.products.find(
      (p: { slug: string }) => p.slug === "do-what-you-love-notebook",
    ).fields;
    const description =
      "Gold lettering on a smoky gray cover, finished with a soft teal ribbon, makes for a calm, quiet notebook. For the days you need a reminder to pursue what you love.";
    expect(fields.descriptionEn).toBe(description);
    expect(fields.shortDescriptionEn).toBe(description);
    const study = data.posts.find(
      (p: { slug: string }) => p.slug === "thiet-lap-goc-hoc-tap-truyen-cam-hung",
    );
    expect(study.fields.excerptEn).toBe(
      "A tidy, well-lit desk that suits your style can make it easier to sit down and study every day. Here is a detailed guide to lighting, organization, and storage for your stationery.",
    );
    const pens = data.posts.find(
      (p: { slug: string }) => p.slug === "cam-nang-chon-but-viet-cho-tung-nhu-cau",
    );
    expect(readRichContent(pens.fields.contentEn)).toContain("the most popular choice");
    const school = data.posts.find(
      (p: { slug: string }) => p.slug === "goi-qua-handmade-y-nghia-ngay-khai-giang",
    );
    expect(readRichContent(school.fields.contentEn)).toContain("khai giảng");
    expect(readRichContent(school.fields.contentEn)).toContain("each September");
  });
  it("contains the exact 74/11/3 live slug sets and unchanged reviewed product copy except the live-edited product", async () => {
    const { englishSourceSha, validateEnglishContent } =
      await import("../../backend/src/content/english-data");
    const data = validateEnglishContent(json("../content-translations.en.json"));
    const sources = json("../content-translations.sources.json");
    expect(data).toEqual(json("../../backend/content-translations.en.json"));
    const seed = json("../../backend/content-seed.json");
    const ordered = {
      products: [
        "name",
        "description",
        "shortDescription",
        "materialVi",
        "formatVi",
        "imageAltVi",
        "seoTitle",
        "seoDescription",
      ],
      posts: ["title", "excerpt", "content", "seoTitle", "seoDescription"],
      categories: ["name"],
    } as const;
    const kinds = { products: "product", posts: "post", categories: "category" } as const;
    for (const [key, count] of [
      ["products", 74],
      ["posts", 11],
      ["categories", 3],
    ] as const) {
      expect(data[key]).toHaveLength(count);
      expect(new Set(data[key].map((r) => r.slug)).size).toBe(count);
      expect(data[key].map((r) => r.slug).sort()).toEqual(
        sources[key].map((r: { slug: string }) => r.slug).sort(),
      );
      for (const r of data[key]) {
        const s = sources[key].find((s: { slug: string }) => s.slug === r.slug);
        expect(r.sourceSha256).toBe(
          englishSourceSha(
            kinds[key],
            ordered[key].map((f) => s.fields[f]),
          ),
        );
        expect(s.sourceSha256).toBe(r.sourceSha256);
      }
    }
    for (const product of data.products) {
      const original = seed.products.find((p: { slug: string }) => p.slug === product.slug);
      for (const [field, value] of Object.entries(product.fields)) {
        if (
          product.slug === "do-what-you-love-notebook" &&
          ["nameEn", "descriptionEn", "shortDescriptionEn"].includes(field)
        )
          continue;
        expect(value).toBe(original[field] ?? "");
      }
    }
    const changed = data.products.find((p) => p.slug === "do-what-you-love-notebook")!;
    expect(changed.fields.nameEn).toBe("Do What You Love What You Do");
    expect(
      sources.products.find((p: { slug: string }) => p.slug === changed.slug).fields.name,
    ).toBe("Do What You Love What You Do");
    expect(changed.fields.descriptionEn).toContain("smoky gray");
    expect(changed.fields.descriptionEn).not.toBe(
      seed.products.find((p: { slug: string }) => p.slug === changed.slug).descriptionEn,
    );
    expect(
      data.posts.some(
        (p) => p.slug === "thiep-hoa-giay-xoan-moi-tam-thiep-la-mot-cau-chuyen-duoc-lam-bang-tay",
      ),
    ).toBe(true);
  });

  it("keeps every sanitized article structure, media reference and safe link with canonical English bodies", () => {
    const data = json("../content-translations.en.json");
    const sources = json("../content-translations.sources.json");
    for (const post of data.posts) {
      const vi = sources.posts.find((p: { slug: string }) => p.slug === post.slug).fields.content;
      expect(post.fields.titleEn.trim()).not.toBe("");
      const body = document.createElement("div");
      body.innerHTML = readRichContent(post.fields.contentEn);
      expect(body.textContent?.trim()).not.toBe("");
      expect(writeRichContent(readRichContent(post.fields.contentEn))).toBe(post.fields.contentEn);
      expect(signature(post.fields.contentEn)).toEqual(signature(vi));
      expect(readRichContent(post.fields.contentEn)).not.toBe(readRichContent(vi));
    }
    const hostile =
      '<h2>A story</h2><script>alert(1)</script><p onclick="bad()">Words <a href="javascript:bad()">unsafe</a><a href="/en/blog/story?a=1&amp;a=2#part">safe</a></p>';
    const clean = sanitizeRichHtml(hostile);
    expect(clean).not.toMatch(/script|onclick|javascript:/i);
    expect(clean).toContain('href="/en/blog/story?a=1&amp;a=2#part"');
    expect(writeRichContent(readRichContent(writeRichContent(clean)))).toBe(
      writeRichContent(clean),
    );
  });
});
