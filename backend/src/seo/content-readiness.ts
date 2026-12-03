import type { SeoLocalePublication, StaticPath } from "./model";
import { meaningfulHtml, visibleText } from "./rich-content-readiness";

const hasText = (value: unknown): boolean => typeof value === "string" && Boolean(value.trim());

export function postLocaleReady(
  value: { title_en?: unknown; content_en?: unknown },
  locale: string,
): boolean {
  if (locale === "vi") return true;
  if (locale !== "en" || !visibleText(value.title_en) || typeof value.content_en !== "string")
    return false;
  let body: unknown;
  try {
    body = JSON.parse(value.content_en);
  } catch {
    return false;
  }
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== 2 ||
    !("format" in body) ||
    body.format !== "html-v1" ||
    !("html" in body) ||
    typeof body.html !== "string"
  )
    return false;
  return meaningfulHtml(body.html);
}

export function productLocaleReady(
  value: { name: Record<string, unknown>; description: Record<string, unknown> },
  locale: string,
): boolean {
  return hasText(value.name[locale]) && hasText(value.description[locale]);
}
export function typeLocaleReady(
  value: { translations?: Record<string, Record<string, unknown>> },
  locale: string,
): boolean {
  return (
    hasText(value.translations?.[locale]?.plural) && hasText(value.translations?.[locale]?.tagline)
  );
}
export function collectionLocaleReady(
  value: { translations?: Record<string, Record<string, unknown>> },
  locale: string,
): boolean {
  return (
    hasText(value.translations?.[locale]?.name) && hasText(value.translations?.[locale]?.intro)
  );
}
export function staticLocaleReady(
  publication: SeoLocalePublication | undefined,
  path: string,
  locale: string,
): boolean {
  return publication?.readyStaticPaths[locale]?.includes(path as StaticPath) === true;
}
