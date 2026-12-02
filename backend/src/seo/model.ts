export type StaticPath = "/" | "/products" | "/collections" | "/blog" | "/about" | "/contact";

export type SeoSite = {
  bodyPaths?: string[];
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
  staticPages: Record<StaticPath, { title: string; description: string }>;
  notFound: { title: string; description: string };
  imageOverrides: Record<string, string>;
};

export type SeoPage = {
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
  breadcrumbs: { name: string; url: string }[];
  items?: { name: string; url: string }[];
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

export type HeadModel = {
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

function pageUrl(origin: string, path: string): URL {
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

export function buildSeoHead(site: SeoSite, page: SeoPage): HeadModel {
  const origin = seoOrigin(site.origin);
  const url = pageUrl(origin, page.path);
  const requestedPage = url.searchParams.get("page") ?? "";
  const pageNumber = /^\d+$/.test(requestedPage) ? Number(requestedPage) : 1;
  url.search = "";
  url.hash = "";
  if (page.kind === "blog" && Number.isSafeInteger(pageNumber) && pageNumber > 1)
    url.searchParams.set("page", String(pageNumber));
  const canonical = url.href;
  const title = page.title.trim() ? page.title : site.name;
  const description = page.description.trim() ? page.description : site.description;
  const image = imageUrl(origin, page.image);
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
    { property: "og:locale", content: site.locale },
    { name: "twitter:card", content: "summary_large_image" },
    { name: "twitter:title", content: title },
    { name: "twitter:description", content: description },
  ];
  if (image)
    meta.push({ property: "og:image", content: image }, { name: "twitter:image", content: image });
  if (page.kind === "article" && page.article?.author)
    meta.push({ name: "author", content: page.article.author });
  if (site.googleSiteVerification?.trim())
    meta.push({ name: "google-site-verification", content: site.googleSiteVerification });
  if (page.kind === "notFound") meta.push({ name: "robots", content: "noindex, follow" });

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
      url: origin + "/",
      name: site.name,
      inLanguage: site.locale,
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
        item: pageUrl(
          origin,
          crumb.url.startsWith(origin + "/") ? crumb.url.slice(origin.length) : crumb.url,
        ).href,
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
          url: pageUrl(
            origin,
            item.url.startsWith(origin + "/") ? item.url.slice(origin.length) : item.url,
          ).href,
        })),
      },
    });
  return { title, canonical, meta, jsonLd };
}
