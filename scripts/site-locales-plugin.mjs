import { join, resolve } from "node:path";
import { loadSiteConfig } from "./site-html.mjs";
import { readSiteLocales } from "./site-locales.mjs";
import { materializeSiteMessages } from "../src/platform/site-contract.ts";

const moduleId = "virtual:site-locales";
export function siteLocalesPlugin({ siteDir = process.env.SITE_DIR ?? "site" } = {}) {
  let directory, config;
  return {
    name: "site-locales",
    enforce: "pre",
    async configResolved(vite) {
      directory = resolve(vite.root, siteDir);
      config = await loadSiteConfig(directory);
    },
    resolveId(id) {
      if (id === moduleId) return "\0" + moduleId;
    },
    load(id) {
      if (id !== "\0" + moduleId) return null;
      const loaders = config.locales.map(
        (locale) =>
          `${JSON.stringify(locale)}: () => import(${JSON.stringify(join(directory, "locales", locale + ".json"))}).then(module => module.default)`,
      );
      return `export const availableLocales = Object.freeze(${JSON.stringify(config.locales)});\nconst loaders = {${loaders.join(",")}};\nexport async function loadLocaleResources(locale) { if (!Object.hasOwn(loaders, locale)) throw new Error("Unconfigured locale: " + locale); return loaders[locale](); }`;
    },
    async transform(_source, id) {
      const path = id.split("?")[0];
      const locale = config.locales.find(
        (locale) => path === join(directory, "locales", locale + ".json"),
      );
      if (!locale) return null;
      this.addWatchFile(join(directory, "site.config.ts"));
      for (const locale of config.locales)
        this.addWatchFile(join(directory, "locales", locale + ".json"));
      const resources = await readSiteLocales(directory, config);
      return {
        code: JSON.stringify(materializeSiteMessages(resources[locale], config)),
        map: null,
      };
    },
    async handleHotUpdate(context) {
      if (
        context.file === join(directory, "site.config.ts") ||
        config.locales.some(
          (locale) => context.file === join(directory, "locales", locale + ".json"),
        )
      ) {
        config = await loadSiteConfig(directory);
        context.server.moduleGraph.invalidateAll();
        context.server.ws.send({ type: "full-reload" });
        return [];
      }
    },
  };
}
