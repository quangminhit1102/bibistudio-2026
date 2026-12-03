import type { PublicPostSummary, PublicProductShape } from "./content-api";
import { getBlogPost, type ContentBlock } from "@/data/blog";
import { getProduct, tx } from "@/data/catalogue";
import type { Product } from "@/data/catalogue";
import { selectOptions } from "./catalogue-attributes";
import type { Translate } from "./messages";
import { site } from "@/platform/site";

// Map the public API content shapes to the shapes the existing public components
// already render. Product type and collection pass through as stored: a value outside
// the known lists is labelled with its own slug, never relabelled as another type.

function asOccasion(value: string | null): string | undefined {
  return value && selectOptions("occasion").some((o) => o.value === value) ? value : undefined;
}

function localized(value: { vi: string; en: string }, fallbackVi = ""): { vi: string; en: string } {
  const vi = value.vi || fallbackVi || value.en;
  const en = value.en || value.vi || vi;
  return { vi, en };
}

export type SeoProduct = Product & {
  seoContent?: Pick<
    PublicProductShape,
    "name" | "description" | "short_description" | "short_description_en"
  >;
};

export function toPublicProduct(api: PublicProductShape): SeoProduct {
  const legacy = getProduct(api.slug);
  const imageAlt = localized(api.image_alt, api.name.vi);
  for (const locale of new Set([...Object.keys(api.name), ...Object.keys(api.image_alt)])) {
    const alt = (api.image_alt as Record<string, string>)[locale];
    if (locale !== site.defaultLocale && !(typeof alt === "string" && alt.trim())) {
      (imageAlt as Record<string, string>)[locale] =
        tx(api.name, locale) || (imageAlt as Record<string, string>)[site.defaultLocale];
    }
  }
  return {
    id: api.slug,
    slug: api.slug,
    name: localized(api.name),
    productType: api.product_type,
    collection: api.collection,
    occasion: asOccasion(api.occasion),
    description: localized(api.description, api.short_description ?? undefined),
    dimensions: api.dimensions ?? undefined,
    material: api.material.vi || api.material.en ? localized(api.material) : undefined,
    pages: api.pages ?? undefined,
    format: api.format.vi || api.format.en ? localized(api.format) : undefined,
    attributes: api.attributes,
    images: legacy ? legacy.images : api.images,
    imageAlt,
    featured: api.featured,
    sortOrder: api.sort_order,
    status: "published",
    seoContent: {
      name: api.name,
      description: api.description,
      short_description: api.short_description,
      short_description_en: api.short_description_en,
    },
  };
}

// Unified article shape the blog routes render. Static posts carry legacy ContentBlock[]
// (with Vite-bundled images); API posts carry the raw `html-v1` envelope string that the
// article body sanitizes at render time.
export type PostView = {
  slug: string;
  title: string;
  excerpt: string;
  category: string;
  author: string;
  authorType?: "Person" | "Organization";
  date: string;
  readTime: string;
  coverImage: string;
  seoTitle: string;
  seoDescription: string;
  content: { kind: "blocks"; blocks: ContentBlock[] } | { kind: "html"; html: string };
};

// The list endpoint sends summaries without the article body; only the detail has `content`.
export function toPublicPost(
  api: PublicPostSummary & { content?: string },
  translate: Translate,
): PostView {
  const legacy = getBlogPost(api.slug);
  return {
    slug: api.slug,
    title: api.title,
    excerpt: api.excerpt ?? "",
    category: api.category_name ?? translate("nav.journal"),
    author: api.author_name ?? site.name,
    authorType: api.author_name ? "Person" : "Organization",
    date: api.publish_at ?? "",
    readTime: api.read_time ?? "",
    coverImage: legacy ? legacy.coverImage : (api.cover_url ?? ""),
    seoTitle: api.seo_title,
    seoDescription: api.seo_description,
    content: { kind: "html", html: api.content ?? "" },
  };
}

export function staticPostToView(post: {
  slug: string;
  title: string;
  excerpt: string;
  category: string;
  author: string;
  date: string;
  readTime: string;
  coverImage: string;
  content: ContentBlock[];
}): PostView {
  return {
    slug: post.slug,
    title: post.title,
    excerpt: post.excerpt,
    category: post.category,
    author: post.author,
    date: post.date,
    readTime: post.readTime,
    coverImage: post.coverImage,
    seoTitle: "",
    seoDescription: "",
    content: { kind: "blocks", blocks: post.content },
  };
}
