import { resolveFoundationPath } from "./foundation-locale";
import { blogLocaleReady, staticLocaleReady } from "./locale-readiness";
import { SEO_OG_LOCALES, STATIC_SEO_KEYS, seoOrigin, seoPageUrl } from "./model";
import type { SeoSite, SeoPage, SeoLocaleDecision } from "./model";

export type { SeoLocaleDecision } from "./model";

export const isBlogSeoContent = (kind: string): boolean => kind === "blog" || kind === "article";

export function decideSeoLocale(site: SeoSite, page: SeoPage, locale: string): SeoLocaleDecision {
  const origin = seoOrigin(site.origin);
  const config = site.foundationLocales ?? { defaultLocale: site.locale, locales: [site.locale] };
  if (!config.locales.includes(locale)) throw new Error("Unsupported SEO locale");
  const missing = page.kind === "notFound";
  const resolved = resolveFoundationPath(page.path, config, missing);
  if (!resolved) throw new Error("Invalid SEO path");
  const prefix = page.path.split(/[/?#]/)[1];
  if (config.locales.includes(prefix) && prefix !== locale)
    throw new Error("SEO locale does not match path prefix");
  const url = seoPageUrl(origin, resolved.path);
  const path = url.pathname.replace(/\/$/, "") || "/";
  const blog = isBlogSeoContent(page.kind);
  const requested = url.searchParams.getAll("page");
  const number = requested.length === 1 && /^\d+$/.test(requested[0]) ? Number(requested[0]) : 1;
  const query =
    page.kind === "blog" && Number.isSafeInteger(number) && number > 1 ? `?page=${number}` : "";
  const localizedPath = (value: string) =>
    (value === config.defaultLocale ? path : `/${value}${path === "/" ? "" : path}`) + query;
  const published = site.localePublication?.indexableLocales ?? [config.defaultLocale];
  const ready = (value: string) => {
    if (value === config.defaultLocale) return true;
    if (page.kind === "blog")
      return blogLocaleReady(
        site.localePublication,
        value,
        page.enContentAvailable === true,
        config.defaultLocale,
      );
    if (["home", "products", "collections", "about", "contact"].includes(page.kind))
      return (
        Object.hasOwn(STATIC_SEO_KEYS, path) &&
        staticLocaleReady(site.localePublication, path, value)
      );
    return value === "en" && page.enContentAvailable === true;
  };
  const available = [...new Set(config.locales)].filter(
    (value) => published.includes(value) && ready(value),
  );
  const indexable = !missing && available.includes(locale);
  const alternates =
    indexable && available.includes(config.defaultLocale) && available.length > 1
      ? [
          ...available.map((value) => ({
            hreflang: value,
            href: seoPageUrl(origin, localizedPath(value)).href,
          })),
          {
            hreflang: "x-default",
            href: seoPageUrl(origin, localizedPath(config.defaultLocale)).href,
          },
        ]
      : [];
  const contentLanguage = blog && !ready(locale) ? config.defaultLocale : locale;
  return {
    locale,
    contentLanguage,
    canonicalPath: localizedPath(contentLanguage),
    ogLocale:
      site.localeVariants?.[contentLanguage]?.ogLocale ??
      SEO_OG_LOCALES[contentLanguage] ??
      contentLanguage.replaceAll("-", "_"),
    indexable,
    alternates,
  };
}
