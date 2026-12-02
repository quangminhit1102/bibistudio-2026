import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { defineMessages } from "../src/platform/site-contract.ts";
import { loadSiteConfig, loadSiteMessages } from "./site-html.mjs";
import { buildContentImageOverrides, readCatalogueAssets } from "./generate-content-seed.mjs";
import { root } from "./runtime.mjs";

// The pure model lives in a CommonJS package; build scripts run before its dist exists.
const { seoOrigin } = await import(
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
    messages: texts,
    ...(siteConfig.seo.logo ? { logo: siteConfig.seo.logo } : {}),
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
        { title: texts[title], description: texts[description] },
      ]),
    ),
    notFound: { title: texts["notFound.metaTitle"], description: siteConfig.seo.description },
    imageOverrides,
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
  const bodyConfig = join(directory, "prerender.config.ts");
  if (existsSync(bodyConfig)) {
    const { default: paths } = await import(pathToFileURL(bodyConfig).href);
    if (
      !Array.isArray(paths) ||
      paths.some((path) => typeof path !== "string" || !path.startsWith("/"))
    )
      throw new Error("Invalid body prerender paths");
    snapshot.bodyPaths = [...new Set(paths)];
  }
  await writeFile(outputFile, JSON.stringify(snapshot, null, 2) + "\n");
  return snapshot;
}
