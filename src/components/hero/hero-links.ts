import { localizedHref } from "@/lib/locale-path";
import { site } from "@/platform/site";
import type { SiteConfig } from "@/platform/site-contract";
export function heroHref(
  url: string,
  locale: string,
  config: Pick<SiteConfig, "defaultLocale" | "locales"> = site,
): string {
  if (!url || /[\\\s\p{C}\p{Z}]/u.test(url)) return "";
  if (url.startsWith("#")) return url;
  if (url.startsWith("/"))
    return url.startsWith("//")
      ? ""
      : localizedHref(url, config.locales.includes(locale) ? locale : config.defaultLocale, config);
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) &&
      !parsed.username &&
      !parsed.password &&
      !url.split(/[/?#]/).slice(2, 3).join("").includes("@")
      ? url
      : "";
  } catch {
    return "";
  }
}
