import type { PublicPostShape, PublicPostSummary } from "./content-api";
import { postLocaleReady } from "../../backend/src/seo/content-readiness";
import { visibleText } from "../../backend/src/seo/rich-content-readiness";
import { getBlogPost, type ContentBlock } from "@/data/blog";
import type { Translate } from "./messages";
import { site } from "@/platform/site";

export type PostView = {
  enContentAvailable: boolean;
  contentLocale: string;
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

export function toPublicPost(
  api: PublicPostSummary & Partial<Pick<PublicPostShape, "content" | "content_en">>,
  translate: Translate,
  locale = site.defaultLocale,
): PostView {
  const legacy = getBlogPost(api.slug);
  const enContentAvailable =
    api.en_content_available === true &&
    visibleText(api.title_en) &&
    (!Object.hasOwn(api, "content") || postLocaleReady(api, "en"));
  const english = locale === "en" && enContentAvailable;
  return {
    enContentAvailable,
    contentLocale: english ? "en" : site.defaultLocale,
    slug: api.slug,
    title: english ? api.title_en! : api.title,
    excerpt: (english ? (visibleText(api.excerpt_en) ? api.excerpt_en : "") : api.excerpt) ?? "",
    category:
      (locale === "en" && visibleText(api.category_name_en)
        ? api.category_name_en
        : api.category_name) ?? translate("nav.journal"),
    author: api.author_name ?? site.name,
    authorType: api.author_name ? "Person" : "Organization",
    date: api.publish_at ?? "",
    readTime: api.read_time ?? "",
    coverImage: legacy ? legacy.coverImage : (api.cover_url ?? ""),
    seoTitle: (english ? api.seo_title_en : api.seo_title) ?? "",
    seoDescription: (english ? api.seo_description_en : api.seo_description) ?? "",
    content: { kind: "html", html: (english ? api.content_en : api.content) ?? "" },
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
    enContentAvailable: false,
    contentLocale: site.defaultLocale,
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
