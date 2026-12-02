import { readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import ts from "typescript";
import { defineMessages } from "../src/platform/site-contract.ts";
import { loadSiteConfig, loadSiteMessages } from "./site-html.mjs";
import { buildContentImageOverrides, readCatalogueAssets } from "./generate-content-seed.mjs";
import { root } from "./runtime.mjs";

const { foundationSnapshotMessages } = await import(
  "data:text/javascript;base64," +
    Buffer.from(
      ts.transpileModule(
        await readFile(join(root, "backend/src/seo/foundation-locale.ts"), "utf8"),
        { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
      ).outputText,
    ).toString("base64")
);

// The pure model lives in a CommonJS package; build scripts run before its dist exists.
const { seoOrigin, resolveShareImage } = await import(
  "data:text/javascript;base64," +
    Buffer.from(
      ts.transpileModule(await readFile(join(root, "backend/src/seo/model.ts"), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    ).toString("base64")
);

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
export function makeSeoSite(siteConfig, messages, imageOverrides) {
  const texts = defineMessages(messages);
  const staticKeys = {
    "/": ["home.title", "home.description"],
    "/products": ["products.metaTitle", "products.metaDescription"],
    "/collections": ["collections.metaTitle", "collections.metaDescription"],
    "/blog": ["blog.metaTitle", "blog.metaDescription"],
    "/about": ["about.title", "about.description"],
    "/contact": ["contact.title", "contact.description"],
  };
  return structuredClone({
    origin: siteConfig.url,
    name: siteConfig.name,
    description: siteConfig.seo.description,
    locale: siteConfig.defaultLocale,
    titleSuffix: siteConfig.seo.titleSuffix,
    messages: foundationSnapshotMessages(texts),
    ...(siteConfig.seo.logo ? { logo: siteConfig.seo.logo } : {}),
    ...(siteConfig.seo.ogImage ? { ogImage: siteConfig.seo.ogImage } : {}),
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
    staticPages: Object.fromEntries(
      Object.entries(staticKeys).map(([path, [title, description]]) => [
        path,
        {
          title: texts[title],
          description: texts[description],
          ...(siteConfig.seo.pageImages?.[path] ? { image: siteConfig.seo.pageImages[path] } : {}),
        },
      ]),
    ),
    notFound: { title: texts["notFound.metaTitle"], description: siteConfig.seo.description },
    imageOverrides,
    foundationLocales: {
      defaultLocale: siteConfig.defaultLocale,
      locales: [...siteConfig.locales],
    },
  });
}

export async function writeSeoSite({
  siteDir = process.env.SITE_DIR ?? "site",
  outputFile,
  rootDir = root,
}) {
  const directory = resolve(rootDir, siteDir);
  const config = await loadSiteConfig(directory);
  const messages = await loadSiteMessages(directory);
  const [catalogue, blog] = await Promise.all([
    readFile(join(rootDir, "src/data/catalogue.ts"), "utf8"),
    readFile(join(rootDir, "src/data/blog.ts"), "utf8"),
  ]);
  const overrides = buildContentImageOverrides(
    catalogue,
    blog,
    await readCatalogueAssets(catalogue, rootDir),
  );
  const snapshot = makeSeoSite(config, messages, overrides);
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
