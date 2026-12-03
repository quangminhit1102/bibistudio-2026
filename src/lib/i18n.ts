import { createInstance, type i18n } from "i18next";
import { loadLocaleResources, site } from "@/platform/site";
import type { Messages } from "@/platform/site-contract";
import type { Translate } from "./messages";
import type { SeoContext } from "./seo";
import { isPublicPagePath } from "../../backend/src/seo/public-path";
import type { Taxonomy } from "./catalogue-taxonomy";

export type LocaleCache = { get(locale: string): Promise<i18n>; read(locale: string): i18n };

export function createLocaleCache(
  load: (locale: string) => Promise<Messages> = loadLocaleResources,
): LocaleCache {
  const instances = new Map<string, Promise<i18n>>();
  const ready = new Map<string, i18n>();
  return {
    read(locale) {
      const instance = ready.get(locale);
      if (!instance) throw new Error(`Site translations are not initialized for ${locale}`);
      return instance;
    },
    get(locale) {
      let pending = instances.get(locale);
      if (!pending) {
        pending = (async () => {
          const resources = await load(locale);
          const instance = createInstance();
          await instance.init({
            lng: locale,
            fallbackLng: false,
            resources: { [locale]: { translation: resources } },
            defaultNS: "translation",
            keySeparator: false,
            nsSeparator: false,
            returnNull: false,
            returnEmptyString: false,
            missingInterpolationHandler: (_text, match) => match[0],
            interpolation: {
              prefix: "{",
              suffix: "}",
              escapeValue: false,
              skipOnVariables: true,
            },
          });
          ready.set(locale, instance);
          return instance;
        })().catch((error) => {
          instances.delete(locale);
          throw error;
        });
        instances.set(locale, pending);
      }
      return pending;
    },
  };
}

export function i18nFor(context: { locale: string; localeCache: LocaleCache }): i18n {
  return context.localeCache.read(context.locale);
}

export function translatorFor(instance: i18n): Translate {
  if (!instance.isInitialized) throw new Error("Site translations are not initialized");
  const translate = instance.getFixedT(instance.language, "translation");
  return (key, values) => translate(key, values ?? {});
}

export function seoContextFor(
  context: { locale: string; localeCache: LocaleCache; seoPath?: string; seoLocale?: string },
  taxonomy?: Taxonomy,
): SeoContext {
  return {
    locale: context.locale,
    translate: translatorFor(i18nFor({ ...context, locale: context.seoLocale ?? context.locale })),
    defaultTranslate: (key, values) =>
      translatorFor(context.localeCache.read(site.defaultLocale))(key, values),
    ...(context.seoPath ? { path: context.seoPath } : {}),
    ...(taxonomy ? { taxonomy } : {}),
  };
}

export function bootstrapLocale(pathname: string, basepath = "/"): string {
  const base = basepath.replace(/\/$/, "");
  const path =
    base && (pathname === base || pathname.startsWith(base + "/"))
      ? pathname.slice(base.length)
      : pathname;
  const [locale, ...segments] = path.split("/").filter(Boolean);
  const publicPath = isPublicPagePath(segments);
  return locale !== site.defaultLocale && site.locales.includes(locale) && publicPath
    ? locale
    : site.defaultLocale;
}
