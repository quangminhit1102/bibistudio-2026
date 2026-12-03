import { STATIC_SEO_KEYS, type SeoLocalePublication } from "../../backend/src/seo/model";
import {
  productLocaleReady,
  typeLocaleReady,
  collectionLocaleReady,
  staticLocaleReady,
} from "../../backend/src/seo/content-readiness";
import { findPublicProduct, getPublicProductTypes, getPublicCollections } from "./content-api";

export async function resolveLocaleCounterpart(
  path: string,
  locale: string,
  publication: SeoLocalePublication,
): Promise<{ exists: boolean; ready: boolean }> {
  const pathname = path.split(/[?#]/, 1)[0].replace(/\/$/, "") || "/";
  if (Object.hasOwn(STATIC_SEO_KEYS, pathname))
    return {
      exists: pathname !== "/blog",
      ready: staticLocaleReady(publication, pathname, locale),
    };
  const match = /^\/(products|collections)\/([^/]+)$/.exec(pathname);
  if (!match) return { exists: false, ready: false };
  const slug = decodeURIComponent(match[2]);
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
