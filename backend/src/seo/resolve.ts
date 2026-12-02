import type { Pool } from "mysql2/promise";
import type { Clock } from "../config";
import { createContentPublicService } from "../content/public-service";
import type { SeoPage, SeoSite, StaticPath } from "./model";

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

function productName(product: { name: { vi: string; en: string } }): string {
  return product.name.vi || product.name.en;
}

function productItems(products: { slug: string; name: { vi: string; en: string } }[]) {
  return products.flatMap((product) => {
    const url = contentUrl("products", product.slug);
    return url ? [{ name: productName(product), url }] : [];
  });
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
): Promise<SeoPage | null> {
  const request = parseRequest(requestPath);
  if (!request) return null;
  const { path, segments } = request;
  const service = createContentPublicService(pool, clock);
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
    if (path === "/products") {
      const products = [...(await service.listProducts())].reverse();
      page.items = productItems(products.slice(0, 12));
      page.criticalImages = products.slice(0, 2).flatMap((product) => product.images.slice(0, 1));
    }
    if (path === "/collections") {
      const collections = await service.listCollections();
      page.criticalImages = collections.slice(0, 1).flatMap((collection) => {
        const image = collection.image ?? primaryImage(site, "collection:" + collection.slug, null);
        return image ? [image] : [];
      });
      page.items = collections.flatMap((collection) => {
        const url = contentUrl("collections", collection.slug);
        return url ? [{ name: collection.name, url }] : [];
      });
    }
    if (path === "/blog") {
      const posts = [...(await service.listPosts())].sort(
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
        return url ? [{ name: post.title, url }] : [];
      });
    }
    return page;
  }

  if (segments.length !== 2) return null;
  const [root, slug] = segments;
  if (root === "products") {
    const types = await service.listProductTypes();
    const type = types.find((value) => value.slug === slug);
    if (type) {
      const pagePath = contentUrl("products", type.slug);
      if (!pagePath) return null;
      const products = (await service.listProducts()).filter(
        (product) => product.product_type === type.code,
      );
      return {
        ...base(
          "productType",
          pagePath,
          (type.translations.vi?.plural || type.name) + site.titleSuffix,
          type.tagline,
        ),
        image: type.image ?? undefined,
        items: productItems(products),
        criticalImages: products.slice(0, 2).flatMap((product) => product.images.slice(0, 1)),
      };
    }
    const product = await service.getProduct(slug);
    if (!product) return null;
    const pagePath = contentUrl("products", product.slug);
    if (!pagePath) return null;
    const productType = types.find((value) => value.code === product.product_type);
    const category = productType?.name || product.product_type;
    const name = productName(product);
    const description =
      product.description.vi || product.short_description || product.description.en;
    const key = "product:" + product.slug;
    const cover = primaryImage(site, key, product.images[0]);
    const images = Object.hasOwn(site.imageOverrides, key)
      ? cover
        ? [cover]
        : []
      : [...product.images];
    const breadcrumbs = [{ name: site.messages["products.heading"], url: "/products" }];
    const typePath = productType && contentUrl("products", productType.slug);
    if (productType && typePath)
      breadcrumbs.push({
        name: productType.translations.vi?.plural || productType.name,
        url: typePath,
      });
    breadcrumbs.push({ name, url: pagePath });
    return {
      ...base(
        "product",
        pagePath,
        (product.seo_title.trim() || `${name} · ${category}${site.titleSuffix}`).trim(),
        (product.seo_description.trim() || description).trim(),
      ),
      image: cover,
      criticalImages: product.images.slice(0, 1),
      breadcrumbs,
      product: { name, category, images, description },
    };
  }

  if (root === "collections") {
    const collection = (await service.listCollections()).find((value) => value.slug === slug);
    if (!collection) return null;
    const pagePath = contentUrl("collections", collection.slug);
    if (!pagePath) return null;
    const title = site.messages["collection.metaTitle"].replaceAll("{name}", () => collection.name);
    return {
      ...base("collection", pagePath, title, collection.tagline),
      image: collection.image ?? primaryImage(site, "collection:" + collection.slug, null),
      criticalImages: [
        collection.image ?? primaryImage(site, "collection:" + collection.slug, null),
      ].filter((image): image is string => Boolean(image)),
      breadcrumbs: [
        { name: site.messages["nav.collections"], url: "/collections" },
        { name: collection.name, url: pagePath },
      ],
      items: productItems(
        (await service.listProducts()).filter((product) => product.collection === collection.slug),
      ),
    };
  }

  if (root === "blog") {
    const post = await service.getPost(slug);
    if (!post) return null;
    const pagePath = contentUrl("blog", post.slug);
    if (!pagePath) return null;
    return {
      ...base(
        "article",
        pagePath,
        (post.seo_title.trim() || post.title + site.titleSuffix).trim(),
        (post.seo_description.trim() || post.excerpt || "").trim(),
      ),
      image: primaryImage(site, "article:" + post.slug, post.cover_url),
      criticalImages: post.cover_url ? [post.cover_url] : [],
      breadcrumbs: [
        { name: site.messages["nav.journal"], url: "/blog" },
        { name: post.title, url: pagePath },
      ],
      article: {
        headline: post.title,
        author: post.author_name || site.name,
        authorType: post.author_name ? "Person" : "Organization",
        datePublished: isoDate(post.publish_at),
      },
    };
  }
  return null;
}
