import { site } from "@/platform/site";
import type { SiteConfig } from "@/platform/site-contract";
import { isPublicPagePath, prefixPublicLocalePath } from "../../backend/src/seo/public-path";

export function resolveLocale(
  param: string | undefined,
  config: Pick<SiteConfig, "defaultLocale" | "locales">,
): string | null {
  if (param === undefined) return config.defaultLocale;
  return param !== config.defaultLocale && config.locales.includes(param) ? param : null;
}

export type PublicTo =
  | "/"
  | "/products"
  | "/products/$slug"
  | "/collections"
  | "/collections/$slug"
  | "/blog"
  | "/blog/$slug"
  | "/about"
  | "/contact";

type DynamicPublicTo = "/products/$slug" | "/collections/$slug" | "/blog/$slug";
export type StaticPublicTo = Exclude<PublicTo, DynamicPublicTo>;

export type PublicDestination =
  { to: StaticPublicTo; params?: never } | { to: DynamicPublicTo; params: { slug: string } };

export type LocalizedDestination = {
  [To in PublicTo]: {
    to: To extends "/" ? "/{-$locale}" : `/{-$locale}${To}`;
    params: To extends DynamicPublicTo
      ? { locale: string | undefined; slug: string }
      : { locale: string | undefined };
  };
}[PublicTo];

function localeParam(
  locale: string,
  config: Pick<SiteConfig, "defaultLocale" | "locales"> = site,
): string | undefined {
  if (!config.locales.includes(locale)) throw new Error(`Unsupported locale: ${locale}`);
  return locale === config.defaultLocale ? undefined : locale;
}

export function publicLinkOptions(
  destination: PublicDestination,
  locale: string,
): LocalizedDestination {
  const prefix = localeParam(locale);
  if (destination.params)
    return {
      to: `/{-$locale}${destination.to}`,
      params: { locale: prefix, slug: destination.params.slug },
    };
  return {
    to: destination.to === "/" ? "/{-$locale}" : `/{-$locale}${destination.to}`,
    params: { locale: prefix },
  };
}

const mediaExtension =
  /\.(?:avif|webp|jpe?g|png|gif|svg|ico|bmp|tiff?|woff2?|ttf|otf|eot|mp[34]|webm|ogg|wav|pdf|zip|css|m?js|json|xml|txt|map)$/i;

function isPublicPath(path: string): boolean {
  const normalized = path.replace(/\/$/, "") || "/";
  return (
    isPublicPagePath(normalized === "/" ? [] : normalized.slice(1).split("/")) &&
    !mediaExtension.test(normalized)
  );
}

export function localizedHref(
  path: string,
  locale: string,
  config: Pick<SiteConfig, "defaultLocale" | "locales"> = site,
): string {
  const $locale = localeParam(locale, config);
  if (!path.startsWith("/") || path.startsWith("//")) return path;
  const suffixAt = path.search(/[?#]/);
  const pathname = suffixAt === -1 ? path : path.slice(0, suffixAt);
  const suffix = suffixAt === -1 ? "" : path.slice(suffixAt);
  const appPath = pathname;
  const prefix = /^\/([^/]+)(\/.*)?$/.exec(appPath);
  const sourceLocale = prefix ? resolveLocale(prefix[1], config) : null;
  const publicPath = sourceLocale ? prefix![2] || "/" : appPath;
  if (!isPublicPath(publicPath)) return path;
  if (sourceLocale === locale || (!sourceLocale && $locale === undefined)) return path;
  return prefixPublicLocalePath(publicPath + suffix, locale, config.defaultLocale);
}

export function articleHref(path: string, locale: string): string {
  if (locale === site.defaultLocale) return path;
  const pathname = path.split(/[?#]/, 1)[0];
  if (/(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(pathname)) return path;
  const defaultHref = localizedHref(path, site.defaultLocale);
  const blog = /^\/blog(?:\/|$)/.test(defaultHref.split(/[?#]/, 1)[0]);
  return blog ? defaultHref : localizedHref(path, locale);
}

export function switcherHref(path: string, locale: string, basepath = "/"): string {
  const base = basepath.replace(/\/$/, "");
  const appPath =
    base && (path === base || path.startsWith(`${base}/`)) ? path.slice(base.length) || "/" : path;
  const mapped = localizedHref(appPath, locale);
  const unprefixed = localizedHref(appPath, site.defaultLocale);
  const pathname = unprefixed.split(/[?#]/, 1)[0];
  if (!isPublicPath(pathname)) {
    const suffix = appPath.match(/[?#].*$/)?.[0] ?? "";
    return base + localizedHref("/", locale) + suffix;
  }
  return base + mapped;
}
