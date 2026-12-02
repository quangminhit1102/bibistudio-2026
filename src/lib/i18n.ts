import { createInstance, type i18n } from "i18next";
import { initReactI18next } from "react-i18next";
import { loadLocaleResources, site } from "@/platform/site";
import type { Messages } from "@/platform/site-contract";
import type { Translate } from "./messages";

export type LocaleCache = { get(locale: string): Promise<i18n> };

export function createLocaleCache(
  load: (locale: string) => Promise<Messages> = loadLocaleResources,
): LocaleCache {
  const instances = new Map<string, Promise<i18n>>();
  return {
    get(locale) {
      let pending = instances.get(locale);
      if (!pending) {
        pending = (async () => {
          const resources = await load(locale);
          const instance = createInstance();
          await instance.use(initReactI18next).init({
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

export function translatorFor(instance: i18n): Translate {
  if (!instance.isInitialized) throw new Error("Site translations are not initialized");
  const translate = instance.getFixedT(instance.language, "translation");
  return (key, values) => translate(key, values ?? {});
}

export function bootstrapLocale(pathname: string, basepath = "/"): string {
  const base = basepath.replace(/\/$/, "");
  const path =
    base && (pathname === base || pathname.startsWith(base + "/"))
      ? pathname.slice(base.length)
      : pathname;
  const [locale, ...segments] = path.split("/").filter(Boolean);
  const publicPath =
    !segments.length ||
    (["products", "collections", "blog"].includes(segments[0]) && segments.length <= 2) ||
    (["about", "contact"].includes(segments[0]) && segments.length === 1);
  return locale !== site.defaultLocale && site.locales.includes(locale) && publicPath
    ? locale
    : site.defaultLocale;
}
