import { readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  defineMessages,
  materializeSiteMessages,
  localizedSiteSeo,
} from "../src/platform/site-contract.ts";
import {
  foundationSnapshotMessages,
  seoSnapshotMessages,
  localePublicationFor,
} from "../src/platform/seo-messages.ts";
import { createSiteOperation } from "./site-html.mjs";
import { STATIC_SEO_KEYS, SEO_OG_LOCALES, seoOrigin, resolveShareImage } from "./seo-model.mjs";
import { buildContentImageOverrides, readCatalogueAssets } from "./generate-content-seed.mjs";
import { root } from "./runtime.mjs";

export function renderRobots(source, origin) {
  const base = seoOrigin(origin);
  const policy = source
    .split(/\r?\n/)
    .filter((line) => !/^\s*sitemap\s*:/i.test(line))
    .join("\n")
    .trimEnd();
  return policy + `\n\nSitemap: ${new URL("/sitemap.xml", base).href}\n`;
}

/** @returns {import("../backend/src/seo/model.ts").SeoSite} */
export function makeSeoSite(siteConfig, messages, imageOverrides, bundle) {
  const texts = defineMessages(messages);
  const seo = localizedSiteSeo(siteConfig, siteConfig.defaultLocale);
  const staticPagesFor = (texts, localized = seo) =>
    Object.fromEntries(
      Object.entries(STATIC_SEO_KEYS).map(([path, [title, description]]) => [
        path,
        {
          title: texts[title],
          description: texts[description],
          ...(localized.pageImages[path] ? { image: localized.pageImages[path] } : {}),
        },
      ]),
    );
  return structuredClone({
    origin: siteConfig.url,
    name: siteConfig.name,
    description: seo.description,
    locale: siteConfig.defaultLocale,
    titleSuffix: siteConfig.seo.titleSuffix,
    messages: foundationSnapshotMessages(texts),
    ...(siteConfig.seo.logo ? { logo: siteConfig.seo.logo } : {}),
    ...(seo.ogImage ? { ogImage: seo.ogImage } : {}),
    contactPoint: {
      "@type": "ContactPoint",
      telephone: siteConfig.contact.phoneInternational ?? siteConfig.contact.phone,
      contactType: "customer service",
      email: siteConfig.contact.email,
      availableLanguage: siteConfig.locales,
    },
    sameAs: siteConfig.contact.social.map((item) => item.href),
    ...(siteConfig.seo.googleSiteVerification
      ? { googleSiteVerification: siteConfig.seo.googleSiteVerification }
      : {}),
    staticPages: staticPagesFor(texts),
    notFound: { title: texts["notFound.metaTitle"], description: seo.description },
    imageOverrides,
    foundationLocales: {
      defaultLocale: siteConfig.defaultLocale,
      locales: [...siteConfig.locales],
    },
    ...(bundle
      ? {
          localeVariants: Object.fromEntries(
            siteConfig.locales.map((locale) => {
              const localized = localizedSiteSeo(siteConfig, locale);
              const effective =
                locale === siteConfig.defaultLocale
                  ? texts
                  : defineMessages(materializeSiteMessages(bundle.effective[locale], siteConfig));
              return [
                locale,
                {
                  locale,
                  description: localized.description,
                  ...(localized.ogImage ? { ogImage: localized.ogImage } : {}),
                  ogLocale: SEO_OG_LOCALES[locale] ?? locale.replaceAll("-", "_"),
                  messages: seoSnapshotMessages(effective, STATIC_SEO_KEYS),
                  staticPages: staticPagesFor(effective, localized),
                  notFound: {
                    title: effective["notFound.metaTitle"],
                    description: localized.description,
                  },
                },
              ];
            }),
          ),
          localePublication: localePublicationFor(siteConfig, bundle.raw, STATIC_SEO_KEYS),
        }
      : {}),
  });
}

export async function writeSeoSite({
  siteDir = process.env.SITE_DIR ?? "site",
  outputFile,
  rootDir = root,
}) {
  const directory = resolve(rootDir, siteDir);
  const { config, bundle } = await createSiteOperation(directory).get();
  const messages = materializeSiteMessages(bundle.effective[config.defaultLocale], config);
  const [catalogue, blog] = await Promise.all([
    readFile(join(rootDir, "src/data/catalogue.ts"), "utf8"),
    readFile(join(rootDir, "src/data/blog.ts"), "utf8"),
  ]);
  const overrides = buildContentImageOverrides(
    catalogue,
    blog,
    await readCatalogueAssets(catalogue, rootDir),
  );
  const snapshot = makeSeoSite(config, messages, overrides, bundle);
  await validateShareImages(snapshot, rootDir);
  await writeFile(outputFile, JSON.stringify(snapshot, null, 2) + "\n");
  return snapshot;
}

export async function validateShareImages(site, rootDir = root) {
  for (const value of [
    site.ogImage,
    ...Object.values(site.staticPages).map((page) => page.image),
  ]) {
    if (value === undefined) continue;
    const image = resolveShareImage(seoOrigin(site.origin), value);
    if (!image) throw new Error("Invalid share image configuration");
    const file = join(rootDir, "public", decodeURIComponent(new URL(image.url).pathname));
    if (!(await stat(file)).isFile()) throw new Error("Invalid share image file");
  }
}
