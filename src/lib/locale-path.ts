import { site } from "@/platform/site";
import type { SiteConfig } from "@/platform/site-contract";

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
type StaticPublicTo = Exclude<PublicTo, DynamicPublicTo>;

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

function localeParam(locale: string): string | undefined {
  if (!site.locales.includes(locale)) throw new Error(`Unsupported locale: ${locale}`);
  return locale === site.defaultLocale ? undefined : locale;
}

export function publicLinkOptions(
  destination: PublicDestination,
  locale: string,
): LocalizedDestination {
  const $locale = localeParam(locale);
  return {
    to: destination.to === "/" ? "/{-$locale}" : `/{-$locale}${destination.to}`,
    params: { locale: $locale, ...destination.params },
  } as LocalizedDestination;
}

const staticPaths = new Set<string>([
  "/",
  "/products",
  "/collections",
  "/blog",
  "/about",
  "/contact",
]);
const mediaExtension =
  /\.(?:avif|webp|jpe?g|png|gif|svg|ico|bmp|tiff?|woff2?|ttf|otf|eot|mp[34]|webm|ogg|wav|pdf|zip|css|m?js|json|xml|txt|map)$/i;

function isPublicPath(path: string): boolean {
  const normalized = path.replace(/\/$/, "") || "/";
  return (
    staticPaths.has(normalized) ||
    (/^\/(?:products|collections|blog)\/[^/]+$/.test(normalized) &&
      !mediaExtension.test(normalized))
  );
}

export function localizedHref(path: string, locale: string, basepath = "/"): string {
  const $locale = localeParam(locale);
  if (!path.startsWith("/") || path.startsWith("//")) return path;
  const suffixAt = path.search(/[?#]/);
  const pathname = suffixAt === -1 ? path : path.slice(0, suffixAt);
  const suffix = suffixAt === -1 ? "" : path.slice(suffixAt);
  const base = basepath.replace(/\/+$/, "");
  const mounted = Boolean(base && (pathname === base || pathname.startsWith(base + "/")));
  const appPath = mounted ? pathname.slice(base.length) || "/" : pathname;
  const prefix = /^\/([^/]+)(\/.*)?$/.exec(appPath);
  const sourceLocale = prefix ? resolveLocale(prefix[1], site) : null;
  const publicPath = sourceLocale ? prefix![2] || "/" : appPath;
  if (!isPublicPath(publicPath)) return path;
  if (sourceLocale === locale || (!sourceLocale && $locale === undefined))
    return (mounted ? "" : base) + path;
  const localizedPath = $locale ? `/${$locale}${publicPath === "/" ? "" : publicPath}` : publicPath;
  return base + localizedPath + suffix;
}
