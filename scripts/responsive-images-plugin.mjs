import { existsSync } from "node:fs";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { availableParallelism } from "node:os";
import { buildImageVariants, isPathInside, loadSharp } from "./responsive-images.mjs";

const moduleId = "\0responsive-manifest";
export function responsiveImagesPlugin({
  siteDir = process.env.SITE_DIR ?? "site",
  required = Boolean(process.env.CI || process.env.BIBI_RELEASE_BUILD),
  sharpLoader = loadSharp,
} = {}) {
  let root,
    base,
    records = [],
    refs = new Map(),
    scopes = null,
    widths = [],
    aliases = {};
  return {
    name: "responsive-images",
    apply: "build",
    configResolved(config) {
      root = config.root;
      base = config.base;
    },
    resolveId(id) {
      const [path, query = ""] = id.split("?");
      if (
        path === moduleId ||
        path.endsWith("/lib/responsive-manifest") ||
        path.endsWith("/lib/responsive-manifest.ts")
      )
        return moduleId + "?" + query;
    },
    async buildStart() {
      records = [];
      refs = new Map();
      scopes = null;
      const configPath = resolve(root, siteDir, "performance.config.ts");
      if (!existsSync(configPath)) return;
      const { default: config } = await import(pathToFileURL(configPath).href);
      scopes = config.scopes ?? null;
      widths = config.widths;
      aliases = config.publicPaths ?? {};
      for (const [path, source] of Object.entries(aliases)) {
        if (!path.startsWith("/") || path.startsWith("//") || !config.images.includes(source))
          throw new Error("Invalid public image alias");
        const file = resolve(root, "public", path.slice(1));
        if (
          !isPathInside(resolve(root, "public"), file) ||
          !(await readFile(file)).equals(await readFile(resolve(root, source)))
        )
          throw new Error("Public image alias must match its responsive original");
      }
      if (config.images.length) {
        try {
          await sharpLoader();
        } catch (error) {
          if (required) throw error;
          this.warn(`${error.message}; serving original images instead.`);
          return;
        }
      }
      const cache = join(root, "node_modules/.cache/responsive-images");
      await mkdir(cache, { recursive: true });
      const settings = { widths: config.widths, quality: config.quality };
      const processImage = async (source, index) => {
        const file = resolve(root, source);
        if (!isPathInside(root, file)) throw new Error("Image outside site source");
        const bytes = await readFile(file);
        const key = createHash("sha256")
          .update(bytes)
          .update(JSON.stringify(settings))
          .update("sharp-0.34.5-avif-effort2-v2")
          .digest("hex");
        const cached = join(cache, key + ".json");
        let record;
        if (existsSync(cached)) record = JSON.parse(await readFile(cached, "utf8"));
        else {
          [record] = await buildImageVariants({
            inputs: [{ source, file }],
            outputDir: cache,
            ...settings,
          });
          await writeFile(cached, JSON.stringify(record));
        }
        record = { ...record, source };
        const publicSource = source.startsWith("public/") ? source.slice(6) : null;
        const ref =
          publicSource ?? this.emitFile({ type: "asset", name: basename(source), source: bytes });
        refs.set(source, { publicSource, ref });
        for (const variant of record.variants)
          this.emitFile({
            type: "asset",
            fileName: variant.url.slice(1),
            source: await readFile(join(cache, basename(variant.url))),
          });
        records[index] = record;
      };
      let next = 0;
      await Promise.all(
        Array.from(
          { length: Math.min(4, availableParallelism(), config.images.length) },
          async () => {
            while (next < config.images.length) {
              const index = next++;
              await processImage(config.images[index], index);
            }
          },
        ),
      );
    },
    load(id) {
      const [path, query = ""] = id.split("?");
      if (path !== moduleId && path !== resolve(root, "src/lib/responsive-manifest.ts")) return;
      const group = new URLSearchParams(query).get("lazy-scope");
      if (group) {
        const entries = Object.keys(scopes ?? {})
          .filter((key) => key.startsWith(group + ":"))
          .map(
            (key) =>
              `${JSON.stringify(key.slice(group.length + 1))}:()=>import(${JSON.stringify(moduleId + "?scope=" + encodeURIComponent(key))})`,
          );
        return `const loaders={${entries.join(",")}};export async function loadResponsiveImages(key){return Object.hasOwn(loaders,key)?(await loaders[key]()).default:{};}`;
      }
      const scope = new URLSearchParams(query).get("scope");
      if (scope && scopes && !Object.hasOwn(scopes, scope)) return "export default {};";
      const selected =
        scope && scopes
          ? records.filter(({ source }) =>
              scopes[scope].some((prefix) => source.startsWith(prefix)),
            )
          : [];
      if (!selected.length) return "export default {};";
      const originals = [];
      const entries = selected.map((record) => {
        const { publicSource, ref } = refs.get(record.source);
        if (!publicSource)
          originals.push(`[${JSON.stringify(record.source)}]:import.meta.ROLLUP_FILE_URL_${ref}`);
        const value = {
          w: record.width,
          h: record.height,
          a: record.variants.filter((v) => v.format === "avif").map((v) => v.sha256),
          v: record.variants.filter((v) => v.format === "webp").map((v) => v.sha256),
        };
        return [record.source, value];
      });
      return `import {decodeResponsiveImages} from ${JSON.stringify(resolve(root, "src/lib/responsive-image-data.ts"))};export default decodeResponsiveImages(JSON.parse(${JSON.stringify(JSON.stringify(Object.fromEntries(entries)))}),${JSON.stringify(widths)},${JSON.stringify(base)},{${originals.join(",")}},${JSON.stringify(aliases)});`;
    },
    resolveFileUrl({ fileName }) {
      return JSON.stringify(base + fileName);
    },
    generateBundle() {
      const manifest = records.map((record) => {
        const { publicSource, ref } = refs.get(record.source);
        return {
          ...record,
          source: base + (publicSource ? publicSource.slice(1) : this.getFileName(ref)),
          variants: record.variants.map((v) => ({ ...v, url: base + v.url.slice(1) })),
        };
      });
      const source = JSON.stringify(manifest);
      const hash = createHash("sha256").update(source).digest("hex");
      this.emitFile({ type: "asset", fileName: `assets/responsive/manifest-${hash}.json`, source });
    },
  };
}
