// The only core module allowed to import from `@site/*`.
import catalogueConfig from "@site/catalogue.config";
import customerConfig from "@site/customers.config";
import siteMessages from "@site/messages/vi";
import config from "@site/site.config";
import type defaultLocaleResources from "@site/locales/vi.json";

export const site = config;
export const catalogue = catalogueConfig;
export const customers = customerConfig;
export const messages = siteMessages;
export type DefaultLocaleResources = typeof defaultLocaleResources;
export { availableLocales, loadLocaleResources } from "virtual:site-locales";
export { BrandLogo, BrandMark } from "@site/assets/brand-logo";
