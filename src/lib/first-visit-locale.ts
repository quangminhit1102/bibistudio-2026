import type { SiteConfig } from "@/platform/site-contract";
import { resolveFoundationPath } from "../../backend/src/seo/foundation-locale";
import { prefixPublicLocalePath } from "../../backend/src/seo/public-path";
import { STATIC_SEO_KEYS, type SeoLocalePublication } from "../../backend/src/seo/model";
import { staticLocaleReady } from "../../backend/src/seo/locale-readiness";
import { readLocalePreference, storeLocalePreference } from "./locale-preference";

type Config = Pick<SiteConfig, "locales" | "defaultLocale" | "i18n">;
type Visit = {
  path: string;
  languages?: readonly unknown[];
  preference?: string | null;
  userAgent: string;
  webdriver: boolean;
  basepath?: string;
};
const automated =
  /bot|crawler|spider|bingpreview|google-inspectiontool|googleother|lighthouse|pagespeed|facebookexternalhit|whatsapp|zalo|yeti|headlesschrome|mediapartners-google|google-pagerenderer|google-read-aloud|prerender/i;

function checkedUnavailable(key: string): boolean {
  try {
    return sessionStorage.getItem(key) === "not-ready";
  } catch {
    return false;
  }
}

function rememberUnavailable(key: string) {
  try {
    sessionStorage.setItem(key, "not-ready");
  } catch {
    // Session caching is optional.
  }
}

function visitPath(config: Config, input: Visit) {
  const base = (input.basepath ?? "/").replace(/\/$/, "");
  const pathname = input.path.split(/[?#]/, 1)[0];
  if (base && !pathname.startsWith(`${base}/`) && pathname !== base) return null;
  let path = base ? input.path.slice(base.length) || "/" : input.path;
  if (/^[?#]/.test(path)) path = "/" + path;
  return resolveFoundationPath(path, config);
}

export function firstVisitCandidate(config: Config, input: Visit): string | null {
  if (!config.i18n?.autoDetect?.enabled || input.webdriver || automated.test(input.userAgent))
    return null;
  if (input.preference && config.locales.includes(input.preference)) return null;
  const resolved = visitPath(config, input);
  if (!resolved || resolved.prefixed) return null;
  const primary = (value: string) => value.toLowerCase().split("-")[0];
  const languages = Array.isArray(input.languages)
    ? input.languages.filter((value): value is string => typeof value === "string")
    : [];
  if (languages.some((value) => primary(value) === primary(config.defaultLocale)))
    return config.defaultLocale;
  for (const language of languages) {
    const locale = config.locales.find((value) => primary(value) === primary(language));
    if (locale) return locale;
  }
  const fallback = config.i18n.autoDetect.fallbackLocale;
  return config.locales.includes(fallback) ? fallback : null;
}

export async function prepareLocaleVisit(
  config: Config,
  input: Visit & {
    counterpart: (path: string, locale: string) => Promise<{ exists: boolean; ready: boolean }>;
    publication?: SeoLocalePublication;
    replace: (path: string) => void;
  },
): Promise<boolean> {
  if (input.webdriver || automated.test(input.userAgent)) return false;
  const resolved = visitPath(config, input);
  if (resolved?.prefixed) {
    if (!/^\/blog(?:[/?#]|$)/.test(resolved.path)) storeLocalePreference(resolved.locale, config);
    return false;
  }
  const locale = firstVisitCandidate(config, {
    ...input,
    preference: readLocalePreference(config),
  });
  if (!locale || !resolved) return false;
  let ready = false;
  const pathname = resolved.path.split(/[?#]/, 1)[0].replace(/\/$/, "") || "/";
  const base = (input.basepath ?? "/").replace(/\/$/, "");
  const cacheKey = `site.locale.checked:${locale}:${base}${pathname}`;
  if (
    locale !== config.defaultLocale &&
    pathname !== "/blog" &&
    input.publication &&
    Object.hasOwn(STATIC_SEO_KEYS, pathname)
  ) {
    ready = staticLocaleReady(input.publication, pathname, locale);
  } else if (locale !== config.defaultLocale) {
    if (checkedUnavailable(cacheKey)) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        input.counterpart(resolved.path, locale),
        new Promise<{ exists: boolean; ready: boolean }>((resolve) => {
          timer = setTimeout(() => resolve({ exists: false, ready: false }), 1000);
        }),
      ]);
      ready = result?.exists === true && result?.ready === true;
    } catch {
      ready = false;
    } finally {
      clearTimeout(timer);
    }
    if (!ready) rememberUnavailable(cacheKey);
  }
  if (locale === config.defaultLocale) {
    storeLocalePreference(locale, config);
    return false;
  }
  if (!ready || readLocalePreference(config) || !storeLocalePreference(locale, config))
    return false;
  input.replace(base + prefixPublicLocalePath(resolved.path, locale, config.defaultLocale));
  return true;
}
