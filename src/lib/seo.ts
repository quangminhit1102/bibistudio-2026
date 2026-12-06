// src/lib/seo.ts
// Centralized SEO configuration & Structured Data (JSON-LD) generators.

import { site, localePublication } from "@/platform/site";
import { decideSeoLocale, isBlogSeoContent } from "../../backend/src/seo/locale-policy";
import { blogLocaleReady } from "../../backend/src/seo/locale-readiness";
import { resolveFoundationPath } from "../../backend/src/seo/foundation-locale";
import { siteUrl, messageKeys, localizedSiteSeo } from "@/platform/site-contract";
import {
  buildSeoHead,
  STATIC_SEO_KEYS,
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
  type Taxonomy,
} from "./catalogue-taxonomy";
import type { PostView } from "./content-adapter";
import type { PublicProductShape } from "./content-api";
import { resolveSeo } from "./content-seo";
import type { Translate } from "./messages";
import { foundationSnapshotMessages } from "@/platform/seo-messages";
import type { SeoProduct } from "./content-adapter";

export const SITE_URL = site.url;
export const SITE_NAME = site.name;

export type SeoContext = {
  locale: string;
  translate: Translate;
  defaultTranslate: Translate;
  taxonomy?: Taxonomy;
  path?: string;
};

export function getSeoSite(
  { translate, defaultTranslate, locale }: SeoContext,
  page?: Pick<SeoPage, "kind" | "enContentAvailable">,
): SeoSite {
  if (
    page &&
    isBlogSeoContent(page.kind) &&
    locale !== site.defaultLocale &&
    !(page.kind === "blog"
      ? blogLocaleReady(
          localePublication,
          locale,
          page.enContentAvailable === true,
          site.defaultLocale,
        )
      : locale === "en" && page.enContentAvailable === true)
  ) {
    locale = site.defaultLocale;
    translate = defaultTranslate;
  }
  const seo = localizedSiteSeo(site, locale);
  return {
    origin: site.url,
    name: site.name,
    description: seo.description,
    locale: site.defaultLocale,
    titleSuffix: site.seo.titleSuffix,
    messages: foundationSnapshotMessages(
      Object.fromEntries(messageKeys.map((key) => [key, translate(key)])),
    ),
    ...(site.seo.logo ? { logo: site.seo.logo } : {}),
    ...(seo.ogImage ? { ogImage: seo.ogImage } : {}),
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
      Object.entries(STATIC_SEO_KEYS).map(([path, [title, description]]) => [
        path,
        {
          title: translate(title),
          description: translate(description),
          ...(seo.pageImages[path as keyof typeof STATIC_SEO_KEYS]
            ? { image: seo.pageImages[path as keyof typeof STATIC_SEO_KEYS] }
            : {}),
        },
      ]),
    ) as SeoSite["staticPages"],
    notFound: { title: translate("notFound.metaTitle"), description: seo.description },
    imageOverrides: {},
    foundationLocales: { defaultLocale: site.defaultLocale, locales: [...site.locales] },
    localePublication,
  };
}

export function toRouteHead(head: HeadModel): {
  meta: Record<string, string>[];
  links: { rel: string; href: string; hrefLang?: string }[];
  scripts: { type: string; children: string }[];
} {
  return {
    meta: [{ title: head.title }, ...head.meta],
    links: [
      { rel: "canonical", href: head.canonical },
      ...(head.alternates ?? []).map(({ hreflang, href }) => ({
        rel: "alternate",
        hrefLang: hreflang,
        href,
      })),
    ],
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

function pageHead(page: SeoPage, ctx: SeoContext): RouteHead {
  const seoSite = getSeoSite(ctx, page);
  if (
    ctx.path &&
    ctx.locale !== site.defaultLocale &&
    !resolveFoundationPath(ctx.path, seoSite.foundationLocales!)
  ) {
    return notFoundHead({ ...ctx, path: undefined }, ctx.path);
  }
  return toRouteHead(buildSeoHead(seoSite, page, decideSeoLocale(seoSite, page, ctx.locale)));
}

export function notFoundHead(ctx: SeoContext, path = "/", title?: string): RouteHead {
  const prefix = path.split(/[/?#]/)[1];
  if (prefix !== site.defaultLocale && site.locales.includes(prefix))
    ctx = { ...ctx, locale: prefix };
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

const english = (ctx: SeoContext) => ctx.locale === "en" && ctx.locale !== site.defaultLocale;
const selected = (ctx: SeoContext, raw: string | undefined, fallback: string) =>
  english(ctx) && raw?.trim() ? raw : fallback;
const productSource = (product: SeoProduct) =>
  product.seoContent ?? {
    name: product.name,
    description: product.description,
    short_description: null,
    short_description_en: null,
  };
const productReady = (product: SeoProduct) => {
  const raw = productSource(product);
  return Boolean(raw.name.en.trim() && raw.description.en.trim());
};
const typeReady = (type: ReturnType<typeof getProductType>) =>
  Boolean(
    (type.seoContent?.plural ?? type.plural.en).trim() &&
    (type.seoContent?.description ?? type.tagline.en).trim(),
  );
const collectionReady = (collection: NonNullable<ReturnType<typeof getCollectionBySlug>>) =>
  Boolean(
    (collection.seoContent?.name ?? collection.name.en).trim() &&
    (collection.seoContent?.description ?? collection.intro.en).trim(),
  );

function productItems(products: Product[], ctx: SeoContext) {
  return products.map((p) => ({
    name: selected(ctx, productSource(p).name.en, tx(p.name)),
    url: "/products/" + encodeURIComponent(p.slug),
    enContentAvailable: (() => {
      const target = getProductTypeBySlug(p.slug, ctx.taxonomy);
      return target ? typeReady(target) : productReady(p);
    })(),
  }));
}

export function staticHead(
  ctx: SeoContext,
  path: keyof SeoSite["staticPages"],
  products: Product[] = [],
  posts: PostView[] = [],
  page = 1,
  blogEnContentAvailable = false,
): RouteHead {
  const availability =
    path === "/blog"
      ? { kind: "blog" as const, enContentAvailable: blogEnContentAvailable }
      : undefined;
  const seoSite = getSeoSite(ctx, availability);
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
      ? productItems([...products].reverse().slice(0, 12), ctx)
      : path === "/collections"
        ? (ctx.taxonomy ?? taxonomy()).collections.map((c) => ({
            name: selected(ctx, c.seoContent?.name ?? c.name.en, tx(c.name)),
            url: "/collections/" + encodeURIComponent(c.slug),
            enContentAvailable: collectionReady(c),
          }))
        : posts.map((p) => ({
            name: p.title,
            url: "/blog/" + encodeURIComponent(p.slug),
            enContentAvailable: p.enContentAvailable,
          }));
  return pageHead(
    {
      kind: kinds[path],
      ...(availability ? { enContentAvailable: availability.enContentAvailable } : {}),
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
  const type = getProductType(typeId, ctx.taxonomy);
  return pageHead(
    {
      kind: "productType",
      path: "/products/" + encodeURIComponent(type.slug),
      title:
        selected(ctx, type.seoContent?.plural ?? type.plural.en, tx(type.plural)) +
        site.seo.titleSuffix,
      description: selected(ctx, type.seoContent?.description ?? type.tagline.en, tx(type.tagline)),
      enContentAvailable: typeReady(type),
      image: type.seoImage ?? undefined,
      breadcrumbs: [],
      items: productItems(
        products.filter((p) => p.productType === type.id),
        ctx,
      ),
    },
    ctx,
  );
}

export function productHead(
  ctx: SeoContext,
  product: Product,
  seo:
    | (Pick<PublicProductShape, "seo_title" | "seo_description"> &
        Partial<Pick<PublicProductShape, "seo_title_en" | "seo_description_en">>)
    | null,
): RouteHead {
  const { translate } = ctx;
  const type = getProductType(product.productType, ctx.taxonomy);
  const path = "/products/" + encodeURIComponent(product.slug);
  const raw = productSource(product);
  const name = selected(ctx, raw.name.en, tx(product.name));
  const category = selected(ctx, type.seoContent?.name ?? type.name.en, tx(type.name));
  const description = english(ctx)
    ? selected(
        ctx,
        raw.description.en,
        selected(
          ctx,
          raw.short_description_en ?? "",
          raw.description.vi || raw.short_description || raw.description.en,
        ),
      )
    : tx(product.description);
  const resolved = resolveSeo({
    seoTitle: english(ctx) ? seo?.seo_title_en : seo?.seo_title,
    seoDescription: english(ctx) ? seo?.seo_description_en : seo?.seo_description,
    title: english(ctx)
      ? raw.name.en.trim()
        ? raw.name.en + site.seo.titleSuffix
        : site.name
      : `${name} · ${category}${site.seo.titleSuffix}`,
    shortDescription: english(ctx)
      ? raw.description.en.trim() || raw.short_description_en?.trim() || ""
      : description,
  });
  return pageHead(
    {
      kind: "product",
      path,
      ...resolved,
      enContentAvailable: productReady(product),
      image: product.images[0],
      breadcrumbs: [
        { name: translate("products.heading"), url: "/products" },
        ...(getProductTypeBySlug(type.slug, ctx.taxonomy)
          ? [
              {
                name: selected(ctx, type.seoContent?.plural ?? type.plural.en, tx(type.plural)),
                url: "/products/" + encodeURIComponent(type.slug),
                enContentAvailable: typeReady(type),
              },
            ]
          : []),
        { name, url: path, enContentAvailable: productReady(product) },
      ],
      product: {
        name,
        category,
        description,
        images: getProduct(product.slug) ? product.images.slice(0, 1) : [...product.images],
      },
    },
    ctx,
  );
}

export function collectionHead(ctx: SeoContext, id: string, products: Product[]): RouteHead {
  const { translate } = ctx;
  const collection = getCollectionBySlug(id, ctx.taxonomy);
  if (!collection) return notFoundHead(ctx, "/collections/" + encodeURIComponent(id));
  const path = "/collections/" + encodeURIComponent(collection.slug);
  const name = selected(
    ctx,
    collection.seoContent?.name ?? collection.name.en,
    tx(collection.name),
  );
  return pageHead(
    {
      kind: "collection",
      path,
      title: translate("collection.metaTitle", { name }),
      description: selected(
        ctx,
        collection.seoContent?.description ?? collection.intro.en,
        tx(collection.intro),
      ),
      enContentAvailable: collectionReady(collection),
      image: collection.image,
      breadcrumbs: [
        { name: translate("nav.collections"), url: "/collections" },
        { name, url: path, enContentAvailable: collectionReady(collection) },
      ],
      items: productItems(
        products.filter((p) => p.collection === collection.id),
        ctx,
      ),
    },
    ctx,
  );
}

export function postHead(ctx: SeoContext, post: PostView): RouteHead {
  const translate = english(ctx) && !post.enContentAvailable ? ctx.defaultTranslate : ctx.translate;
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
      enContentAvailable: post.enContentAvailable,
      path,
      ...resolved,
      image: post.coverImage,
      breadcrumbs: [
        {
          name: translate("nav.journal"),
          url: "/blog",
          enContentAvailable: post.enContentAvailable,
        },
        { name: post.title, url: path, enContentAvailable: post.enContentAvailable },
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
