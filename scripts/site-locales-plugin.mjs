import { join, resolve } from "node:path";
import { siteBuildOperation } from "./site-html.mjs";
import { materializeSiteMessages } from "../src/platform/site-contract.ts";

const moduleId = "virtual:site-locales";
export function siteLocalesPlugin({ siteDir = process.env.SITE_DIR ?? "site" } = {}) {
  let directory, config, operation;
  return {
    name: "site-locales",
    enforce: "pre",
    async configResolved(vite) {
      directory = resolve(vite.root, siteDir);
      operation = siteBuildOperation(vite, directory);
      config = (await operation.get()).config;
    },
    resolveId(id) {
      if (id === moduleId) return "\0" + moduleId;
    },
    async load(id) {
      if (id !== "\0" + moduleId) return null;
      const { localePublication } = await operation.get();
      this.addWatchFile?.(join(directory, "site.config.ts"));
      for (const locale of config.locales)
        this.addWatchFile?.(join(directory, "locales", locale + ".json"));
      const loaders = config.locales.map(
        (locale) =>
          `${JSON.stringify(locale)}: () => import(${JSON.stringify(join(directory, "locales", locale + ".json"))}).then(module => module.default)`,
      );
      return `export const availableLocales = Object.freeze(${JSON.stringify(config.locales)});\nexport const localePublication = Object.freeze(${JSON.stringify(localePublication)});\nconst loaders = {${loaders.join(",")}};\nexport async function loadLocaleResources(locale) { if (!Object.hasOwn(loaders, locale)) throw new Error("Unconfigured locale: " + locale); return loaders[locale](); }`;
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
      const { bundle } = await operation.get();
      return {
        code: JSON.stringify(materializeSiteMessages(bundle.effective[locale], config)),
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
        operation.invalidate();
        config = (await operation.get()).config;
        context.server.moduleGraph.invalidateAll();
        context.server.ws.send({ type: "full-reload" });
        return [];
      }
    },
  };
}
