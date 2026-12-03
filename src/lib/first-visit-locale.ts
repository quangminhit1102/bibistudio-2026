import type { SiteConfig } from "@/platform/site-contract";
import { resolveFoundationPath } from "../../backend/src/seo/foundation-locale";
import { prefixPublicLocalePath } from "../../backend/src/seo/public-path";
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
  if (!resolved || resolved.prefixed || /^\/blog(?:[/?#]|$)/.test(resolved.path)) return null;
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
    replace: (path: string) => void;
  },
): Promise<boolean> {
  if (input.webdriver || automated.test(input.userAgent)) return false;
  const resolved = visitPath(config, input);
  if (resolved?.prefixed) {
    storeLocalePreference(resolved.locale, config);
    return false;
  }
  const locale = firstVisitCandidate(config, {
    ...input,
    preference: readLocalePreference(config),
  });
  if (!locale || !resolved) return false;
  let ready = false;
  if (locale !== config.defaultLocale) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        input.counterpart(resolved.path, locale),
        new Promise<{ exists: boolean; ready: boolean }>((resolve) => {
          timer = setTimeout(() => resolve({ exists: false, ready: false }), 1000);
        }),
      ]);
      ready = result.exists && result.ready;
    } catch {
      ready = false;
    } finally {
      clearTimeout(timer);
    }
  }
  if (locale === config.defaultLocale) {
    storeLocalePreference(locale, config);
    return false;
  }
  if (!ready || readLocalePreference(config) || !storeLocalePreference(locale, config))
    return false;
  const base = (input.basepath ?? "/").replace(/\/$/, "");
  input.replace(base + prefixPublicLocalePath(resolved.path, locale, config.defaultLocale));
  return true;
}
