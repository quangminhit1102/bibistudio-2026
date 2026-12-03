import type { SiteConfig } from "@/platform/site-contract";

const key = "site.locale.preference";
type LocaleConfig = Pick<SiteConfig, "locales">;

export function storeLocalePreference(locale: string, config: LocaleConfig): void {
  if (!config.locales.includes(locale)) return;
  try {
    window.localStorage.setItem(key, locale);
  } catch {
    // Storage can be blocked independently of navigation.
  }
}
