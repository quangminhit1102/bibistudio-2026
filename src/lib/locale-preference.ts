import type { SiteConfig } from "@/platform/site-contract";

const key = "site.locale.preference";
type LocaleConfig = Pick<SiteConfig, "locales">;

export function readLocalePreference(config: LocaleConfig): string | null {
  try {
    const value = window.localStorage.getItem(key);
    return value && config.locales.includes(value) ? value : null;
  } catch {
    return null;
  }
}

export function storeLocalePreference(locale: string, config: LocaleConfig): boolean {
  if (!config.locales.includes(locale)) return false;
  try {
    window.localStorage.setItem(key, locale);
    return readLocalePreference(config) === locale;
  } catch {
    return false;
  }
}
