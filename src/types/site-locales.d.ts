declare module "virtual:site-locales" {
  export const availableLocales: readonly string[];
  export function loadLocaleResources(
    locale: string,
  ): Promise<import("../platform/site-contract").Messages>;
}
