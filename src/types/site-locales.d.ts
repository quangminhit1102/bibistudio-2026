declare module "virtual:site-locales" {
  export const availableLocales: readonly string[];
  export const localePublication: import("../../backend/src/seo/model").SeoLocalePublication;
  export function loadLocaleResources(
    locale: string,
  ): Promise<import("../platform/site-contract").Messages>;
}
