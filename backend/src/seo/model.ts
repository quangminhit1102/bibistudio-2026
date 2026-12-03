export type StaticPath = "/" | "/products" | "/collections" | "/blog" | "/about" | "/contact";

export const STATIC_SEO_KEYS = {
  "/": ["home.title", "home.description"],
  "/products": ["products.metaTitle", "products.metaDescription"],
  "/collections": ["collections.metaTitle", "collections.metaDescription"],
  "/blog": ["blog.metaTitle", "blog.metaDescription"],
  "/about": ["about.title", "about.description"],
  "/contact": ["contact.title", "contact.description"],
} as const;

export const SEO_OG_LOCALES: Readonly<Record<string, string>> = { vi: "vi_VN", en: "en_US" };

export type SeoLocalePublication = {
  indexableLocales: readonly string[];
  readyStaticPaths: Record<string, readonly StaticPath[]>;
};

export type SeoLocaleVariant = {
  locale: string;
  description?: string;
  ogImage?: string | ShareImage;
  ogLocale: string;
  messages: Record<string, string>;
  staticPages: SeoSite["staticPages"];
  notFound: SeoSite["notFound"];
};

export type ShareImage = { url: string; width?: number; height?: number; alt?: string };

export type SeoSite = {
  origin: string;
  name: string;
  description: string;
  locale: string;
  titleSuffix: string;
  messages: Record<string, string>;
  logo?: string;
  contactPoint?: Record<string, string | string[]>;
  sameAs?: string[];
  googleSiteVerification?: string;
  ogImage?: string | ShareImage;
  staticPages: Record<
    StaticPath,
    { title: string; description: string; image?: string | ShareImage }
  >;
  notFound: { title: string; description: string };
  imageOverrides: Record<string, string>;
  foundationLocales?: { defaultLocale: string; locales: string[] };
  localeVariants?: Record<string, SeoLocaleVariant>;
  localePublication?: SeoLocalePublication;
};

export type SeoPage = {
  enContentAvailable?: boolean;
  kind:
    | "home"
    | "products"
    | "productType"
    | "product"
    | "collections"
    | "collection"
    | "blog"
    | "article"
    | "about"
    | "contact"
    | "notFound";
  path: string;
  title: string;
  description: string;
  image?: string;
  breadcrumbs: { name: string; url: string; enContentAvailable?: boolean }[];
  items?: { name: string; url: string; enContentAvailable?: boolean }[];
  product?: {
    name: string;
    sku?: string;
    category?: string;
    images: string[];
    description: string;
  };
  article?: {
    headline: string;
    datePublished?: string;
    dateModified?: string;
    author?: string;
    authorType?: "Person" | "Organization";
  };
  updatedAt?: string;
};

export type SeoLocaleDecision = {
  locale: string;
  contentLanguage: string;
  canonicalPath: string;
  ogLocale: string;
  indexable: boolean;
  alternates: { hreflang: string; href: string }[];
};

export type HeadModel = {
  language?: string;
  alternates?: SeoLocaleDecision["alternates"];
  title: string;
  canonical: string;
  meta: { name?: string; property?: string; content: string }[];
  jsonLd: Record<string, unknown>[];
};

export function seoOrigin(value: string): string {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error("Invalid SEO origin");
  return url.origin;
}

function hasControlCharacters(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127;
  });
}

export function seoPageUrl(origin: string, path: string): URL {
  if (
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.includes(" ") ||
    path.includes("\\") ||
    hasControlCharacters(path)
  )
    throw new Error("Invalid SEO path");
  const pathname = path.split(/[?#]/, 1)[0];
  try {
    if (
      /%2f|%5c/i.test(pathname) ||
      pathname.split("/").some((part) => {
        const decoded = decodeURIComponent(part);
        return decoded === "." || decoded === ".." || hasControlCharacters(decoded);
      })
    )
      throw new Error("Invalid SEO path");
  } catch {
    throw new Error("Invalid SEO path");
  }
  const url = new URL(path, origin);
  if (url.origin !== origin) throw new Error("Invalid SEO path");
  return url;
}

function imageUrl(origin: string, value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value, origin);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

export function resolveShareImage(
  origin: string,
  value?: string | ShareImage,
): ShareImage | undefined {
  if (!value) return undefined;
  const image = typeof value === "string" ? { url: value } : value;
  if (typeof image.url !== "string" || !image.url.trim()) return undefined;
  try {
    const url = new URL(image.url, origin);
    if (
      url.protocol !== "https:" ||
      url.origin !== origin ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      [image.width, image.height].some(
        (size) => size !== undefined && (!Number.isSafeInteger(size) || size <= 0),
      ) ||
      (image.alt !== undefined && !image.alt.trim())
    )
      return undefined;
    return { ...image, url: seoPageUrl(origin, url.pathname).href };
  } catch {
    return undefined;
  }
}

export function buildSeoHead(
  site: SeoSite,
  page: SeoPage,
  decision?: SeoLocaleDecision,
): HeadModel {
  const origin = seoOrigin(site.origin);
  const url = seoPageUrl(origin, decision?.canonicalPath ?? page.path);
  const requestedPage = url.searchParams.get("page") ?? "";
  const pageNumber = /^\d+$/.test(requestedPage) ? Number(requestedPage) : 1;
  url.search = "";
  url.hash = "";
  if (page.kind === "blog" && Number.isSafeInteger(pageNumber) && pageNumber > 1)
    url.searchParams.set("page", String(pageNumber));
  const canonical = url.href;
  const title = page.title.trim() ? page.title : site.name;
  const description = page.description.trim() ? page.description : site.description;
  const defaultLocale = site.foundationLocales?.defaultLocale ?? site.locale;
  const locales = site.foundationLocales?.locales ?? [defaultLocale];
  const unprefixedPath = (path: string) => {
    const segments = path.split("/");
    return locales.includes(decodeURIComponent(segments[1]))
      ? "/" + segments.slice(2).join("/")
      : path;
  };
  const contentUrl = (path: string, enContentAvailable = false) => {
    const value = seoPageUrl(
      origin,
      path.startsWith(origin + "/") ? path.slice(origin.length) : path,
    );
    if (decision) {
      const base = unprefixedPath(value.pathname).replace(/\/$/, "") || "/";
      const requestedLocale = ["blog", "article"].includes(page.kind)
        ? decision.contentLanguage
        : decision.locale;
      const eligible = Object.hasOwn(STATIC_SEO_KEYS, base)
        ? (base !== "/blog" || enContentAvailable) &&
          site.localePublication?.readyStaticPaths[requestedLocale]?.includes(
            base as StaticPath,
          ) === true
        : requestedLocale === "en" && enContentAvailable;
      const locale =
        !eligible ||
        !(site.localePublication?.indexableLocales ?? [defaultLocale]).includes(requestedLocale)
          ? defaultLocale
          : requestedLocale;
      value.pathname = locale === defaultLocale ? base : `/${locale}${base === "/" ? "" : base}`;
    }
    return value.href;
  };
  const staticPath = decision ? unprefixedPath(url.pathname) : url.pathname;
  const share = ["home", "products", "collections", "blog", "about", "contact"].includes(page.kind)
    ? resolveShareImage(origin, site.staticPages[staticPath as StaticPath]?.image ?? site.ogImage)
    : undefined;
  const image = imageUrl(origin, page.image) ?? share?.url;
  const meta: HeadModel["meta"] = [
    { name: "description", content: description },
    { property: "og:title", content: title },
    { property: "og:description", content: description },
    {
      property: "og:type",
      content:
        page.kind === "article" ? "article" : page.kind === "product" ? "product" : "website",
    },
    { property: "og:url", content: canonical },
    { property: "og:site_name", content: site.name },
    { property: "og:locale", content: decision?.ogLocale ?? site.locale },
    { name: "twitter:card", content: "summary_large_image" },
    { name: "twitter:title", content: title },
    { name: "twitter:description", content: description },
  ];
  if (image) {
    meta.push({ property: "og:image", content: image }, { name: "twitter:image", content: image });
    if (image === share?.url) {
      if (share.width !== undefined)
        meta.push({ property: "og:image:width", content: String(share.width) });
      if (share.height !== undefined)
        meta.push({ property: "og:image:height", content: String(share.height) });
      if (share.alt)
        meta.push(
          { property: "og:image:alt", content: share.alt },
          { name: "twitter:image:alt", content: share.alt },
        );
    }
  }
  if (page.kind === "article" && page.article?.author)
    meta.push({ name: "author", content: page.article.author });
  if (site.googleSiteVerification?.trim())
    meta.push({ name: "google-site-verification", content: site.googleSiteVerification });
  if (page.kind === "notFound" || (decision && !decision.indexable))
    meta.push({ name: "robots", content: "noindex, follow" });

  const organizationId = origin + "/#organization";
  const logo = imageUrl(origin, site.logo);
  const jsonLd: HeadModel["jsonLd"] = [
    {
      "@context": "https://schema.org",
      "@type": "Organization",
      "@id": organizationId,
      name: site.name,
      url: origin + "/",
      ...(logo ? { logo } : {}),
      ...(site.contactPoint
        ? { contactPoint: { ...structuredClone(site.contactPoint), "@type": "ContactPoint" } }
        : {}),
      ...(site.sameAs?.length ? { sameAs: [...site.sameAs] } : {}),
    },
  ];
  if (page.kind === "home")
    jsonLd.push({
      "@context": "https://schema.org",
      "@type": "WebSite",
      url: decision ? canonical : origin + "/",
      name: site.name,
      inLanguage: decision?.contentLanguage ?? site.locale,
      publisher: { "@id": organizationId },
    });
  if (["product", "collection", "article"].includes(page.kind) && page.breadcrumbs.length)
    jsonLd.push({
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: page.breadcrumbs.map((crumb, index) => ({
        "@type": "ListItem",
        position: index + 1,
        name: crumb.name,
        item: contentUrl(crumb.url, crumb.enContentAvailable),
      })),
    });
  if (page.kind === "product" && page.product) {
    const product = page.product;
    const images = [
      ...new Set(
        product.images
          .map((value) => imageUrl(origin, value))
          .filter((value): value is string => Boolean(value)),
      ),
    ];
    jsonLd.push({
      "@context": "https://schema.org",
      "@type": "Product",
      name: product.name,
      url: canonical,
      description: product.description,
      brand: { "@type": "Brand", name: site.name },
      ...(product.sku ? { sku: product.sku } : {}),
      ...(product.category ? { category: product.category } : {}),
      ...(images.length ? { image: images } : {}),
    });
  }
  if (page.kind === "article" && page.article) {
    const article = page.article;
    jsonLd.push({
      "@context": "https://schema.org",
      "@type": "Article",
      headline: article.headline,
      url: canonical,
      mainEntityOfPage: canonical,
      description,
      publisher: { "@id": organizationId },
      ...(image ? { image } : {}),
      author: {
        "@type": article.author ? (article.authorType ?? "Person") : "Organization",
        name: article.author || site.name,
      },
      ...(article.datePublished ? { datePublished: article.datePublished } : {}),
      ...(article.dateModified ? { dateModified: article.dateModified } : {}),
    });
  }
  if (["products", "productType", "collections", "collection", "blog"].includes(page.kind))
    jsonLd.push({
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: title,
      description,
      url: canonical,
      mainEntity: {
        "@type": "ItemList",
        numberOfItems: page.items?.length ?? 0,
        itemListElement: (page.items ?? []).map((item, index) => ({
          "@type": "ListItem",
          position: index + 1,
          name: item.name,
          url: contentUrl(item.url, item.enContentAvailable),
        })),
      },
    });
  if (decision)
    for (const node of jsonLd)
      if (["WebSite", "WebPage", "Article", "CollectionPage"].includes(String(node["@type"])))
        node.inLanguage = decision.contentLanguage;
  return {
    title,
    canonical,
    meta,
    jsonLd,
    ...(decision
      ? {
          language: decision.locale,
          alternates: decision.alternates.map((link) => ({ ...link })),
        }
      : {}),
  };
}
