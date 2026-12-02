import { foundationMessageKeys, indexableLocalesFor, type SiteConfig } from "./site-contract.ts";
import type {
  SeoLocalePublication,
  StaticPath,
  STATIC_SEO_KEYS,
} from "../../backend/src/seo/model";

type StaticKeys = typeof STATIC_SEO_KEYS;

export function localePublicationFor(
  config: Pick<SiteConfig, "defaultLocale" | "locales" | "seo">,
  raw: Record<string, Record<string, string>>,
  keys: StaticKeys,
): SeoLocalePublication {
  return {
    indexableLocales: indexableLocalesFor(config),
    readyStaticPaths: Object.fromEntries(
      config.locales.map((locale) => [
        locale,
        (Object.entries(keys) as [StaticPath, readonly string[]][])
          .filter(
            ([path, fields]) =>
              path !== "/blog" &&
              fields.every((key) =>
                /[\p{L}\p{N}]/u.test((raw[locale]?.[key] ?? "").replace(/\{[^{}]+\}/g, "")),
              ),
          )
          .map(([path]) => path),
      ]),
    ),
  };
}

export function seoSnapshotMessages(
  messages: Record<string, string>,
  keys: StaticKeys,
): Record<string, string> {
  const selected = new Set<string>([
    ...Object.values(keys).flat(),
    "notFound.metaTitle",
    "blog.notFoundMetaTitle",
    "products.heading",
    "collection.metaTitle",
    "nav.collections",
    "nav.journal",
  ]);
  return Object.fromEntries(Object.entries(messages).filter(([key]) => selected.has(key)));
}

const snapshotKeys = new Set<string>(foundationMessageKeys);

export function foundationSnapshotMessages(
  messages: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(Object.entries(messages).filter(([key]) => snapshotKeys.has(key)));
}
