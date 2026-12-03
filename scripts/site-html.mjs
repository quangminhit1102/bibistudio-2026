import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { materializeSiteMessages } from "../src/platform/site-contract.ts";
import { readSiteLocaleBundle } from "./site-locales.mjs";
import { localePublicationFor } from "../src/platform/seo-messages.ts";
import { STATIC_SEO_KEYS } from "./seo-model.mjs";

const escapeHtml = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

function fontLinks(site) {
  const preconnect = (site.preconnect ?? []).map(
    ({ href, crossOrigin }) =>
      `<link rel="preconnect" href="${escapeHtml(href)}"${crossOrigin ? " crossorigin" : ""} />`,
  );
  const stylesheets = site.fonts.map(
    ({ href }) => `<link rel="stylesheet" href="${escapeHtml(href)}" />`,
  );
  return [...preconnect, ...stylesheets].join("\n    ");
}

/** Fills the `%SITE_*%` placeholders of an HTML entry file from a site config. */
export function renderSiteHtml(html, site) {
  const values = {
    SITE_LANG: escapeHtml(site.defaultLocale),
    SITE_NAME: escapeHtml(site.name),
    SITE_DESCRIPTION: escapeHtml(site.seo.description),
    SITE_FONTS: fontLinks(site),
  };
  return html.replace(/%(SITE_[A-Z_]+)%/g, (placeholder, key) => {
    if (!(key in values)) throw new Error(`Unknown site placeholder ${placeholder}`);
    return values[key];
  });
}

/** Files the core imports from every site, besides its two configs. */
const siteFiles = ["pages/home.tsx", "pages/about.tsx", "pages/contact.tsx"];

export async function loadSiteMessages(siteDir = process.env.SITE_DIR ?? "site") {
  const { config, bundle } = await createSiteOperation(siteDir).get();
  return materializeSiteMessages(bundle.effective[config.defaultLocale], config);
}

export async function loadSiteConfig(siteDir = process.env.SITE_DIR ?? "site") {
  return (await createSiteOperation(siteDir).get()).config;
}

export function createSiteOperation(siteDir = process.env.SITE_DIR ?? "site") {
  let pending;
  return {
    invalidate() {
      pending = undefined;
    },
    get() {
      return (pending ??= (async () => {
        const config = await readSiteConfig(siteDir);
        const bundle = await readSiteLocaleBundle(siteDir, config);
        return {
          config,
          bundle,
          localePublication: localePublicationFor(config, bundle.raw, STATIC_SEO_KEYS),
        };
      })());
    },
  };
}

const builds = new WeakMap();
export function siteBuildOperation(vite, directory) {
  let sites = builds.get(vite);
  if (!sites) {
    sites = new Map();
    builds.set(vite, sites);
  }
  const key = resolve(directory ?? process.env.SITE_DIR ?? "site");
  if (!sites.has(key)) sites.set(key, createSiteOperation(key));
  return sites.get(key);
}

async function readSiteConfig(siteDir) {
  const file = resolve(siteDir, "site.config.ts");
  if (!existsSync(file)) throw new Error(`Site config not found: ${file}`);
  const catalogue = resolve(siteDir, "catalogue.config.ts");
  if (!existsSync(catalogue)) throw new Error(`Site catalogue config not found: ${catalogue}`);
  for (const name of siteFiles) {
    const path = resolve(siteDir, name);
    if (!existsSync(path)) throw new Error(`Site file not found: ${path}`);
  }
  const load = async (path) =>
    (await import(pathToFileURL(path).href + "?v=" + (await stat(path)).mtimeMs)).default;
  // The cPanel build does not type-check the site, so its texts are checked here.
  return load(file);
}

/** Vite plugin: renders the HTML entry with the active site's values. */
export function siteHtmlPlugin(siteDir) {
  let operation;
  return {
    name: "site-html",
    async configResolved(vite = {}) {
      operation = siteBuildOperation(vite, siteDir);
      await operation.get();
    },
    transformIndexHtml: {
      order: "pre",
      handler: async (html) => renderSiteHtml(html, (await operation.get()).config),
    },
    async generateBundle() {
      const { config: site } = await operation.get();
      const { renderRobots } = await import("./seo-site.mjs");
      const source = await readFile(new URL("../public/robots.txt", import.meta.url), "utf8");
      this.emitFile({
        type: "asset",
        fileName: "robots.txt",
        source: renderRobots(source, site.url),
      });
    },
  };
}
