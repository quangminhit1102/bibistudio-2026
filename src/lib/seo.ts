// src/lib/seo.ts
// Centralized SEO configuration & Structured Data (JSON-LD) generators.

import { site } from "@/platform/site";
import { siteUrl, messageKeys } from "@/platform/site-contract";
import {
  buildSeoHead,
  type HeadModel,
  type SeoPage,
  type SeoSite,
} from "../../backend/src/seo/model";
import { getProduct, tx, type Product } from "@/data/catalogue";
import {
  getCollectionBySlug,
  getProductType,
  getProductTypeBySlug,
  getProductTypeSeoImage,
  taxonomy,
} from "./catalogue-taxonomy";
import type { PostView } from "./content-adapter";
import type { PublicProductShape } from "./content-api";
import { resolveSeo } from "./content-seo";
import type { Translate } from "./messages";
import { foundationSnapshotMessages } from "@/platform/seo-messages";

export const SITE_URL = site.url;
export const SITE_NAME = site.name;

export type SeoContext = { locale: string; translate: Translate };

const staticKeys = {
  "/": ["home.title", "home.description"],
  "/products": ["products.metaTitle", "products.metaDescription"],
  "/collections": ["collections.metaTitle", "collections.metaDescription"],
  "/blog": ["blog.metaTitle", "blog.metaDescription"],
  "/about": ["about.title", "about.description"],
  "/contact": ["contact.title", "contact.description"],
} as const;

export function getSeoSite({ translate }: SeoContext): SeoSite {
  return {
    origin: site.url,
    name: site.name,
    description: site.seo.description,
    locale: site.defaultLocale,
    titleSuffix: site.seo.titleSuffix,
    messages: foundationSnapshotMessages(
      Object.fromEntries(messageKeys.map((key) => [key, translate(key)])),
    ),
    ...(site.seo.logo ? { logo: site.seo.logo } : {}),
    ...(site.seo.ogImage ? { ogImage: site.seo.ogImage } : {}),
    contactPoint: {
      "@type": "ContactPoint",
      telephone: site.contact.phoneInternational ?? site.contact.phone,
      contactType: "customer service",
      email: site.contact.email,
      availableLanguage: [...site.locales],
    },
    sameAs: site.contact.social.map((item) => item.href),
    ...(site.seo.googleSiteVerification
      ? { googleSiteVerification: site.seo.googleSiteVerification }
      : {}),
    staticPages: Object.fromEntries(
      Object.entries(staticKeys).map(([path, [title, description]]) => [
        path,
        {
          title: translate(title),
          description: translate(description),
          ...(site.seo.pageImages?.[path as keyof typeof staticKeys]
            ? { image: site.seo.pageImages[path as keyof typeof staticKeys] }
            : {}),
        },
      ]),
    ) as SeoSite["staticPages"],
    notFound: { title: translate("notFound.metaTitle"), description: site.seo.description },
    imageOverrides: {},
    foundationLocales: { defaultLocale: site.defaultLocale, locales: [...site.locales] },
  };
}

export function toRouteHead(head: HeadModel): {
  meta: Record<string, string>[];
  links: { rel: string; href: string }[];
  scripts: { type: string; children: string }[];
} {
  return {
    meta: [{ title: head.title }, ...head.meta],
    links: [{ rel: "canonical", href: head.canonical }],
    scripts: head.jsonLd.map((schema) => ({
      type: "application/ld+json",
      children: JSON.stringify(schema)
        .replace(/</g, "\\u003c")
        .replace(/>/g, "\\u003e")
        .replace(/&/g, "\\u0026")
        .replace(/\u2028/g, "\\u2028")
        .replace(/\u2029/g, "\\u2029"),
    })),
  };
}

export type RouteHead = ReturnType<typeof toRouteHead>;

export function withFoundationRouteNoindex(head: RouteHead, locale: string): RouteHead {
  if (locale === site.defaultLocale) return head;
  return {
    ...head,
    meta: [
      ...head.meta.filter((meta) => meta.name !== "robots"),
      { name: "robots", content: "noindex, follow" },
    ],
  };
}

function pageHead(page: SeoPage, ctx: SeoContext): RouteHead {
  return toRouteHead(buildSeoHead(getSeoSite(ctx), page));
}

export function notFoundHead(ctx: SeoContext, path = "/", title?: string): RouteHead {
  const seoSite = getSeoSite(ctx);
  title ??= seoSite.notFound.title;
  const page: SeoPage = { kind: "notFound", path, ...seoSite.notFound, title, breadcrumbs: [] };
  try {
    return pageHead(page, ctx);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "Invalid SEO path") throw error;
    return pageHead({ ...page, path: "/" }, ctx);
  }
}

function productItems(products: Product[]) {
  return products.map((p) => ({
    name: tx(p.name),
    url: "/products/" + encodeURIComponent(p.slug),
  }));
}

export function staticHead(
  ctx: SeoContext,
  path: keyof SeoSite["staticPages"],
  products: Product[] = [],
  posts: PostView[] = [],
  page = 1,
): RouteHead {
  const seoSite = getSeoSite(ctx);
  const kinds = {
    "/": "home",
    "/products": "products",
    "/collections": "collections",
    "/blog": "blog",
    "/about": "about",
    "/contact": "contact",
  } as const;
  const items =
    path === "/products"
      ? productItems([...products].reverse().slice(0, 12))
      : path === "/collections"
        ? taxonomy().collections.map((c) => ({
            name: tx(c.name),
            url: "/collections/" + encodeURIComponent(c.slug),
          }))
        : posts.map((p) => ({ name: p.title, url: "/blog/" + encodeURIComponent(p.slug) }));
  return pageHead(
    {
      kind: kinds[path],
      path: path === "/blog" && page > 1 ? "/blog?page=" + page : path,
      title: seoSite.staticPages[path].title,
      description: seoSite.staticPages[path].description,
      breadcrumbs: [],
      items,
    },
    ctx,
  );
}

export function typeHead(ctx: SeoContext, typeId: string, products: Product[]): RouteHead {
  const type = getProductType(typeId);
  return pageHead(
    {
      kind: "productType",
      path: "/products/" + encodeURIComponent(type.slug),
      title: tx(type.plural) + site.seo.titleSuffix,
      description: tx(type.tagline),
      image: getProductTypeSeoImage(typeId),
      breadcrumbs: [],
      items: productItems(products.filter((p) => p.productType === type.id)),
    },
    ctx,
  );
}

export function productHead(
  ctx: SeoContext,
  product: Product,
  seo: Pick<PublicProductShape, "seo_title" | "seo_description"> | null,
): RouteHead {
  const { translate } = ctx;
  const type = getProductType(product.productType);
  const path = "/products/" + encodeURIComponent(product.slug);
  const description = tx(product.description);
  const resolved = resolveSeo({
    seoTitle: seo?.seo_title,
    seoDescription: seo?.seo_description,
    title: `${tx(product.name)} · ${tx(type.name)}${site.seo.titleSuffix}`,
    shortDescription: description,
  });
  return pageHead(
    {
      kind: "product",
      path,
      ...resolved,
      image: product.images[0],
      breadcrumbs: [
        { name: translate("products.heading"), url: "/products" },
        ...(getProductTypeBySlug(type.slug)
          ? [{ name: tx(type.plural), url: "/products/" + encodeURIComponent(type.slug) }]
          : []),
        { name: tx(product.name), url: path },
      ],
      product: {
        name: tx(product.name),
        category: tx(type.name),
        description,
        images: getProduct(product.slug) ? product.images.slice(0, 1) : [...product.images],
      },
    },
    ctx,
  );
}

export function collectionHead(ctx: SeoContext, id: string, products: Product[]): RouteHead {
  const { translate } = ctx;
  const collection = getCollectionBySlug(id);
  if (!collection) return notFoundHead(ctx, "/collections/" + encodeURIComponent(id));
  const path = "/collections/" + encodeURIComponent(collection.slug);
  return pageHead(
    {
      kind: "collection",
      path,
      title: translate("collection.metaTitle", { name: tx(collection.name) }),
      description: tx(collection.intro),
      image: collection.image,
      breadcrumbs: [
        { name: translate("nav.collections"), url: "/collections" },
        { name: tx(collection.name), url: path },
      ],
      items: productItems(products.filter((p) => p.collection === collection.id)),
    },
    ctx,
  );
}

export function postHead(ctx: SeoContext, post: PostView): RouteHead {
  const { translate } = ctx;
  const path = "/blog/" + encodeURIComponent(post.slug);
  const date = new Date(post.date.includes(" ") ? post.date.replace(" ", "T") + "Z" : post.date);
  const resolved = resolveSeo({
    seoTitle: post.seoTitle,
    seoDescription: post.seoDescription,
    title: post.title + site.seo.titleSuffix,
    excerpt: post.excerpt,
  });
  return pageHead(
    {
      kind: "article",
      path,
      ...resolved,
      image: post.coverImage,
      breadcrumbs: [
        { name: translate("nav.journal"), url: "/blog" },
        { name: post.title, url: path },
      ],
      article: {
        headline: post.title,
        author: post.author || site.name,
        authorType: post.authorType,
        datePublished: Number.isFinite(+date) ? date.toISOString() : undefined,
      },
    },
    ctx,
  );
}

export function buildOrganizationSchema() {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: SITE_NAME,
    url: SITE_URL,
    logo: site.seo.logo ? siteUrl(site, site.seo.logo) : undefined,
    contactPoint: {
      "@type": "ContactPoint",
      telephone: site.contact.phoneInternational ?? site.contact.phone,
      contactType: "customer service",
      areaServed: "VN",
      availableLanguage: "Vietnamese",
    },
  };
}
