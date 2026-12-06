import { STATIC_SEO_KEYS, type SeoLocalePublication } from "../../backend/src/seo/model";
import {
  productLocaleReady,
  typeLocaleReady,
  collectionLocaleReady,
  staticLocaleReady,
} from "../../backend/src/seo/locale-readiness";
import {
  findPublicProduct,
  getPublicProductTypes,
  getPublicCollections,
  findPublicPost,
  getPublicBlogReadiness,
} from "./content-api";

export async function resolveLocaleCounterpart(
  path: string,
  locale: string,
  publication: SeoLocalePublication,
): Promise<{ exists: boolean; ready: boolean }> {
  const pathname = path.split(/[?#]/, 1)[0].replace(/\/$/, "") || "/";
  if (pathname === "/blog") {
    if (locale !== "en") return { exists: true, ready: false };
    const value = await getPublicBlogReadiness();
    return { exists: value !== null, ready: value?.enContentAvailable === true };
  }
  if (Object.hasOwn(STATIC_SEO_KEYS, pathname))
    return {
      exists: true,
      ready: staticLocaleReady(publication, pathname, locale),
    };
  const match = /^\/(products|collections|blog)\/([^/]+)$/.exec(pathname);
  if (!match) return { exists: false, ready: false };
  const slug = decodeURIComponent(match[2]);
  if (match[1] === "blog") {
    const post = await findPublicPost(slug);
    if (post.status !== "found") return { exists: false, ready: false };
    const { postLocaleReady } = await import("../../backend/src/seo/content-readiness");
    return {
      exists: true,
      ready: post.value.en_content_available === true && postLocaleReady(post.value, locale),
    };
  }
  if (match[1] === "collections") {
    const value = (await getPublicCollections())?.find((value) => value.slug === slug);
    return {
      exists: Boolean(value),
      ready: Boolean(value && collectionLocaleReady(value, locale)),
    };
  }
  const [types, product] = await Promise.all([getPublicProductTypes(), findPublicProduct(slug)]);
  if (!Array.isArray(types)) return { exists: false, ready: false };
  const type = types.find((value) => value.slug === slug);
  if (type) return { exists: true, ready: typeLocaleReady(type, locale) };
  return product.status === "found"
    ? { exists: true, ready: productLocaleReady(product.value, locale) }
    : { exists: false, ready: false };
}
