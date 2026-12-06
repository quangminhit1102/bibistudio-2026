import type { SeoLocalePublication, StaticPath } from "./model";

const hasText = (value: unknown): boolean => typeof value === "string" && Boolean(value.trim());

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
export function blogLocaleReady(
  publication: SeoLocalePublication | undefined,
  locale: string,
  hasEnglishPosts: boolean,
  defaultLocale: string,
): boolean {
  return (
    locale === defaultLocale ||
    (locale === "en" && hasEnglishPosts && staticLocaleReady(publication, "/blog", locale))
  );
}
