// src/lib/seo.ts
// Centralized SEO configuration & Structured Data (JSON-LD) generators.

import { site, messages } from "@/platform/site";
import { siteUrl } from "@/platform/site-contract";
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
  taxonomy,
} from "./catalogue-taxonomy";
import type { PostView } from "./content-adapter";
import type { PublicProductShape } from "./content-api";
import { resolveSeo } from "./content-seo";
import { t } from "./messages";

export const SITE_URL = site.url;
export const SITE_NAME = site.name;

const staticKeys = {
  "/": ["home.title", "home.description"],
  "/products": ["products.metaTitle", "products.metaDescription"],
  "/collections": ["collections.metaTitle", "collections.metaDescription"],
  "/blog": ["blog.metaTitle", "blog.metaDescription"],
  "/about": ["about.title", "about.description"],
  "/contact": ["contact.title", "contact.description"],
} as const;

export const seoSite: SeoSite = {
  origin: site.url,
  name: site.name,
  description: site.seo.description,
  locale: site.defaultLocale,
  titleSuffix: site.seo.titleSuffix,
  messages: { ...messages },
  ...(site.seo.logo ? { logo: site.seo.logo } : {}),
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
      { title: t(title), description: t(description) },
    ]),
  ) as SeoSite["staticPages"],
  notFound: { title: t("notFound.metaTitle"), description: site.seo.description },
  imageOverrides: {},
};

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

function pageHead(page: SeoPage) {
  return toRouteHead(buildSeoHead(seoSite, page));
}

export function notFoundHead(path = "/") {
  const page: SeoPage = { kind: "notFound", path, ...seoSite.notFound, breadcrumbs: [] };
  try {
    return pageHead(page);
  } catch {
    return pageHead({ ...page, path: "/" });
  }
}

function productItems(products: Product[]) {
  return products.map((p) => ({
    name: tx(p.name),
    url: "/products/" + encodeURIComponent(p.slug),
  }));
}

export function staticHead(
  path: keyof SeoSite["staticPages"],
  products: Product[] = [],
  posts: PostView[] = [],
  page = 1,
) {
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
  return pageHead({
    kind: kinds[path],
    path: path === "/blog" && page > 1 ? "/blog?page=" + page : path,
    ...seoSite.staticPages[path],
    breadcrumbs: [],
    items,
  });
}

export function typeHead(typeId: string, products: Product[]) {
  const type = getProductType(typeId);
  return pageHead({
    kind: "productType",
    path: "/products/" + encodeURIComponent(type.slug),
    title: tx(type.plural) + site.seo.titleSuffix,
    description: tx(type.tagline),
    image: type.image,
    breadcrumbs: [],
    items: productItems(products.filter((p) => p.productType === type.id)),
  });
}

export function productHead(
  product: Product,
  seo: Pick<PublicProductShape, "seo_title" | "seo_description"> | null,
) {
  const type = getProductType(product.productType);
  const path = "/products/" + encodeURIComponent(product.slug);
  const description = tx(product.description);
  const resolved = resolveSeo({
    seoTitle: seo?.seo_title,
    seoDescription: seo?.seo_description,
    title: `${tx(product.name)} · ${tx(type.name)}${site.seo.titleSuffix}`,
    shortDescription: description,
  });
  return pageHead({
    kind: "product",
    path,
    ...resolved,
    image: product.images[0],
    breadcrumbs: [
      { name: t("products.heading"), url: "/products" },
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
  });
}

export function collectionHead(id: string, products: Product[]) {
  const collection = getCollectionBySlug(id);
  if (!collection) return notFoundHead("/collections/" + encodeURIComponent(id));
  const path = "/collections/" + encodeURIComponent(collection.slug);
  return pageHead({
    kind: "collection",
    path,
    title: t("collection.metaTitle", { name: tx(collection.name) }),
    description: tx(collection.intro),
    image: collection.image,
    breadcrumbs: [
      { name: t("nav.collections"), url: "/collections" },
      { name: tx(collection.name), url: path },
    ],
    items: productItems(products.filter((p) => p.collection === collection.id)),
  });
}

export function postHead(post: PostView) {
  const path = "/blog/" + encodeURIComponent(post.slug);
  const date = new Date(post.date.includes(" ") ? post.date.replace(" ", "T") + "Z" : post.date);
  const resolved = resolveSeo({
    seoTitle: post.seoTitle,
    seoDescription: post.seoDescription,
    title: post.title + site.seo.titleSuffix,
    excerpt: post.excerpt,
  });
  return pageHead({
    kind: "article",
    path,
    ...resolved,
    image: post.coverImage,
    breadcrumbs: [
      { name: t("nav.journal"), url: "/blog" },
      { name: post.title, url: path },
    ],
    article: {
      headline: post.title,
      author: post.author,
      datePublished: Number.isFinite(+date) ? date.toISOString() : undefined,
    },
  });
}

export function appendPageParam(url: string, page: number): string {
  return page > 1 ? `${url}?page=${page}` : url;
}

export function buildProductSchema(p: {
  name: string;
  images: string[];
  sku: string;
  price: string;
  handle: string;
  description: string[];
}) {
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name: p.name,
    description: p.description[0] ?? "",
    image: p.images,
    brand: { "@type": "Brand", name: SITE_NAME },
    sku: p.sku,
    offers: {
      "@type": "Offer",
      url: `${SITE_URL}/products/${p.handle}`,
      priceCurrency: "VND",
      price: Number(p.price.replace(/[^\d]/g, "")),
      availability: "https://schema.org/InStock",
    },
  };
}

export function buildBreadcrumbSchema(crumbs: { name: string; url: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: crumbs.map((c, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: c.name,
      item: c.url,
    })),
  };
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
