import type { Pool } from "mysql2/promise";
import type { Clock } from "../config";
import { createContentPublicService } from "../content/public-service";
import type { SeoPage, SeoSite, StaticPath } from "./model";
import {
  productLocaleReady,
  typeLocaleReady,
  collectionLocaleReady,
  blogLocaleReady,
} from "./content-readiness";
import { visibleText } from "./rich-content-readiness";
import { isBlogSeoContent } from "./locale-policy";

const staticKinds: Record<StaticPath, SeoPage["kind"]> = {
  "/": "home",
  "/products": "products",
  "/collections": "collections",
  "/blog": "blog",
  "/about": "about",
  "/contact": "contact",
};

function controlCharacters(value: string): boolean {
  return Array.from(value).some(
    (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
  );
}

function parseRequest(value: string) {
  if (typeof value !== "string") return null;
  let pathname = value.split(/[?#]/, 1)[0];
  if (
    !pathname.startsWith("/") ||
    pathname.startsWith("//") ||
    pathname.includes("\\") ||
    pathname.includes(" ") ||
    controlCharacters(pathname)
  )
    return null;
  try {
    if (pathname.length > 1 && pathname.endsWith("/")) pathname = pathname.slice(0, -1);
    const segments = pathname === "/" ? [] : pathname.slice(1).split("/").map(decodeURIComponent);
    if (
      segments.some(
        (part) =>
          !part ||
          part === "." ||
          part === ".." ||
          part.includes("/") ||
          part.includes("\\") ||
          controlCharacters(part) ||
          /%(?:2e|2f|5c|25)/i.test(part),
      )
    )
      return null;
    const url = new URL(value, "https://seo.invalid");
    return {
      segments,
      path: "/" + segments.map(encodeURIComponent).join("/"),
      search: url.searchParams,
    };
  } catch {
    return null;
  }
}

function contentUrl(root: "products" | "collections" | "blog", slug: string): string | undefined {
  return parseRequest(`/${root}/${encodeURIComponent(slug)}`)?.path;
}

function productName(product: { name: { vi: string; en: string } }, english = false): string {
  return (
    (english && product.name.en.trim() ? product.name.en : "") || product.name.vi || product.name.en
  );
}

export function productReady(product: {
  name: { en: unknown };
  description: { en: unknown };
}): boolean {
  return productLocaleReady(product, "en");
}

export const typeReady = (value: { translations: Record<string, Record<string, unknown>> }) =>
  typeLocaleReady(value, "en");
export const collectionReady = (value: { translations: Record<string, Record<string, unknown>> }) =>
  collectionLocaleReady(value, "en");

function productItems(
  products: { slug: string; name: { vi: string; en: string }; description: { en: string } }[],
  english = false,
  typeAvailability?: ReadonlyMap<string, boolean>,
) {
  return products.flatMap((product) => {
    const url = contentUrl("products", product.slug);
    return url
      ? [
          {
            name: productName(product, english),
            url,
            ...(english
              ? { enContentAvailable: typeAvailability?.get(product.slug) ?? productReady(product) }
              : {}),
          },
        ]
      : [];
  });
}

export function seoSiteForLocale(
  site: SeoSite,
  locale: string,
  page?: Pick<SeoPage, "kind" | "enContentAvailable">,
): SeoSite {
  const config = site.foundationLocales ?? { defaultLocale: site.locale, locales: [site.locale] };
  if (!config.locales.includes(locale)) throw new Error("Unsupported SEO locale");
  if (
    page &&
    isBlogSeoContent(page.kind) &&
    locale !== config.defaultLocale &&
    !(page.kind === "blog"
      ? blogLocaleReady(
          site.localePublication,
          locale,
          page.enContentAvailable === true,
          config.defaultLocale,
        )
      : locale === "en" && page.enContentAvailable === true)
  )
    locale = config.defaultLocale;
  const variant = site.localeVariants?.[locale];
  if (!variant) return site;
  const text = (value: string | undefined, fallback: string) => (value?.trim() ? value : fallback);
  return {
    ...site,
    locale,
    description: text(variant.description, site.description),
    ...(variant.ogImage ? { ogImage: variant.ogImage } : {}),
    messages: {
      ...site.messages,
      ...Object.fromEntries(Object.entries(variant.messages).filter(([, value]) => value.trim())),
    },
    staticPages: Object.fromEntries(
      Object.entries(site.staticPages).map(([path, page]) => {
        const localized = variant.staticPages[path as StaticPath];
        return [
          path,
          {
            ...page,
            ...localized,
            title: text(localized?.title, page.title),
            description: text(localized?.description, page.description),
          },
        ];
      }),
    ) as SeoSite["staticPages"],
    notFound: {
      title: text(variant.notFound.title, site.notFound.title),
      description: text(variant.notFound.description, site.notFound.description),
    },
  };
}

function isoDate(value: string | null): string | undefined {
  if (!value) return undefined;
  const date = new Date(value.includes("T") ? value : value.replace(" ", "T") + "Z");
  return Number.isFinite(+date) ? date.toISOString() : undefined;
}

function primaryImage(site: SeoSite, key: string, fallback: string | null): string | undefined {
  return (
    (Object.hasOwn(site.imageOverrides, key) ? site.imageOverrides[key] : fallback) || undefined
  );
}

export async function resolveSeoPage(
  pool: Pool,
  requestPath: string,
  site: SeoSite,
  clock: Clock,
  locale = site.foundationLocales?.defaultLocale ?? site.locale,
): Promise<SeoPage | null> {
  const request = parseRequest(requestPath);
  if (!request) return null;
  const { path, segments } = request;
  const sourceSite = site;
  site = seoSiteForLocale(
    site,
    locale,
    segments[0] === "blog"
      ? { kind: segments.length === 1 ? "blog" : "article", enContentAvailable: false }
      : undefined,
  );
  const english =
    locale === "en" && locale !== (site.foundationLocales?.defaultLocale ?? site.locale);
  const translated = (
    value: { name: string; tagline: string; translations: Record<string, Record<string, string>> },
    field: string,
    fallback: string,
  ) =>
    english && value.translations.en?.[field]?.trim() ? value.translations.en[field] : fallback;
  const service = createContentPublicService(pool, clock);
  let typesRead: ReturnType<typeof service.listProductTypes> | undefined;
  const productTypes = () => (typesRead ??= service.listProductTypes());
  const targetAvailability = async () =>
    english
      ? new Map((await productTypes()).map((type) => [type.slug, typeReady(type)]))
      : undefined;
  const base = (
    kind: SeoPage["kind"],
    pagePath: string,
    title: string,
    description: string,
  ): SeoPage => ({ kind, path: pagePath, title, description, breadcrumbs: [] });

  if (Object.hasOwn(staticKinds, path)) {
    const staticPath = path as StaticPath;
    const page = base(
      staticKinds[staticPath],
      path,
      site.staticPages[staticPath].title,
      site.staticPages[staticPath].description,
    );
    if (path === "/products")
      page.items = productItems(
        [...(await service.listProducts())].reverse().slice(0, 12),
        english,
        await targetAvailability(),
      );
    if (path === "/collections")
      page.items = (await service.listCollections()).flatMap((collection) => {
        const url = contentUrl("collections", collection.slug);
        return url
          ? [
              {
                name: translated(collection, "name", collection.name),
                url,
                enContentAvailable: collectionReady(collection),
              },
            ]
          : [];
      });
    if (path === "/blog") {
      const [listed, hasEnglishPosts] = await Promise.all([
        service.listPosts(),
        service.hasEnglishPosts(),
      ]);
      site = seoSiteForLocale(sourceSite, locale, {
        kind: "blog",
        enContentAvailable: hasEnglishPosts,
      });
      page.enContentAvailable = hasEnglishPosts;
      page.title = site.staticPages["/blog"].title;
      page.description = site.staticPages["/blog"].description;
      const posts = [...listed].sort(
        (a, b) =>
          Date.parse(isoDate(b.publish_at) ?? "1970-01-01") -
          Date.parse(isoDate(a.publish_at) ?? "1970-01-01"),
      );
      const requested = request.search.getAll("page");
      const number = requested.length === 1 ? Number(requested[0]) : 1;
      const validPage = Number.isSafeInteger(number) && number >= 1 ? number : 1;
      const safePage = Math.min(validPage, Math.max(1, Math.ceil(posts.length / 9)));
      page.path = safePage > 1 ? "/blog?page=" + safePage : "/blog";
      page.items = posts.slice((safePage - 1) * 9, safePage * 9).flatMap((post) => {
        const url = contentUrl("blog", post.slug);
        return url
          ? [
              {
                name: english && post.en_content_available ? post.title_en : post.title,
                url,
                enContentAvailable: post.en_content_available,
              },
            ]
          : [];
      });
    }
    return page;
  }

  if (segments.length !== 2) return null;
  const [root, slug] = segments;
  if (root === "products") {
    const types = await productTypes();
    const type = types.find((value) => value.slug === slug);
    if (type) {
      const pagePath = contentUrl("products", type.slug);
      if (!pagePath) return null;
      return {
        ...base(
          "productType",
          pagePath,
          (english
            ? translated(type, "plural", type.translations.vi?.plural || type.name)
            : type.translations.vi?.plural || type.name) + site.titleSuffix,
          translated(type, "tagline", type.tagline),
        ),
        enContentAvailable: typeReady(type),
        image: type.image ?? undefined,
        items: productItems(
          (await service.listProducts()).filter((product) => product.product_type === type.code),
          english,
          await targetAvailability(),
        ),
      };
    }
    const product = await service.getProduct(slug);
    if (!product) return null;
    const pagePath = contentUrl("products", product.slug);
    if (!pagePath) return null;
    const productType = types.find((value) => value.code === product.product_type);
    const category =
      (productType ? translated(productType, "name", productType.name) : "") ||
      product.product_type;
    const name = productName(product, english);
    const description =
      (english &&
        (product.description.en.trim()
          ? product.description.en
          : product.short_description_en?.trim()
            ? product.short_description_en
            : "")) ||
      product.description.vi ||
      product.short_description ||
      product.description.en;
    const key = "product:" + product.slug;
    const cover = primaryImage(site, key, product.images[0]);
    const images = Object.hasOwn(site.imageOverrides, key)
      ? cover
        ? [cover]
        : []
      : [...product.images];
    const breadcrumbs: SeoPage["breadcrumbs"] = [
      { name: site.messages["products.heading"], url: "/products" },
    ];
    const typePath = productType && contentUrl("products", productType.slug);
    if (productType && typePath)
      breadcrumbs.push({
        name: english
          ? translated(
              productType,
              "plural",
              productType.translations.vi?.plural || productType.name,
            )
          : productType.translations.vi?.plural || productType.name,
        url: typePath,
        enContentAvailable: typeReady(productType),
      });
    breadcrumbs.push({ name, url: pagePath, enContentAvailable: productReady(product) });
    return {
      ...base(
        "product",
        pagePath,
        (english
          ? product.seo_title_en.trim() ||
            (product.name.en.trim() ? product.name.en + site.titleSuffix : site.name)
          : product.seo_title.trim() || `${name} · ${category}${site.titleSuffix}`
        ).trim(),
        (english
          ? product.seo_description_en.trim() ||
            product.description.en.trim() ||
            product.short_description_en?.trim() ||
            ""
          : product.seo_description.trim() || description
        ).trim(),
      ),
      enContentAvailable: productReady(product),
      image: cover,
      breadcrumbs,
      product: { name, category, images, description },
    };
  }

  if (root === "collections") {
    const collection = (await service.listCollections()).find((value) => value.slug === slug);
    if (!collection) return null;
    const pagePath = contentUrl("collections", collection.slug);
    if (!pagePath) return null;
    const name = translated(collection, "name", collection.name);
    const title = site.messages["collection.metaTitle"].replaceAll("{name}", () => name);
    return {
      ...base("collection", pagePath, title, translated(collection, "intro", collection.tagline)),
      enContentAvailable: collectionReady(collection),
      image: collection.image ?? primaryImage(site, "collection:" + collection.slug, null),
      breadcrumbs: [
        { name: site.messages["nav.collections"], url: "/collections" },
        { name, url: pagePath, enContentAvailable: collectionReady(collection) },
      ],
      items: productItems(
        (await service.listProducts()).filter((product) => product.collection === collection.slug),
        english,
        await targetAvailability(),
      ),
    };
  }

  if (root === "blog") {
    const post = await service.getPost(slug);
    if (!post) return null;
    const pagePath = contentUrl("blog", post.slug);
    if (!pagePath) return null;
    const enContentAvailable = post.en_content_available;
    site = seoSiteForLocale(sourceSite, locale, { kind: "article", enContentAvailable });
    const useEnglish = english && enContentAvailable;
    const title = useEnglish ? post.title_en : post.title;
    const excerpt = useEnglish
      ? visibleText(post.excerpt_en)
        ? post.excerpt_en
        : ""
      : post.excerpt;
    return {
      ...base(
        "article",
        pagePath,
        (
          (useEnglish ? post.seo_title_en : post.seo_title).trim() || title + site.titleSuffix
        ).trim(),
        (
          (useEnglish ? post.seo_description_en : post.seo_description).trim() ||
          excerpt ||
          ""
        ).trim(),
      ),
      enContentAvailable,
      image: primaryImage(site, "article:" + post.slug, post.cover_url),
      breadcrumbs: [
        { name: site.messages["nav.journal"], url: "/blog", enContentAvailable },
        { name: title, url: pagePath, enContentAvailable },
      ],
      article: {
        headline: title,
        author: post.author_name || site.name,
        authorType: post.author_name ? "Person" : "Organization",
        datePublished: isoDate(post.publish_at),
      },
    };
  }
  return null;
}
