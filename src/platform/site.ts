// The only core module allowed to import from `@site/*`.
import catalogueConfig from "@site/catalogue.config";
import customerConfig from "@site/customers.config";
import config from "@site/site.config";
import type defaultLocaleResources from "@site/locales/vi.json";

export const site = config;
export const heroFonts = {
  sans: "var(--font-sans)",
  display: "var(--font-display)",
} as const satisfies Record<
  (typeof import("../../backend/src/homepage/design").heroFontKeys)[number],
  string
>;
export { localeResourceError } from "@site/locale-fallback";
export const catalogue = catalogueConfig;
export const customers = customerConfig;
export type DefaultLocaleResources = typeof defaultLocaleResources;
export { availableLocales, loadLocaleResources, localePublication } from "virtual:site-locales";
export { BrandLogo, BrandMark } from "@site/assets/brand-logo";
