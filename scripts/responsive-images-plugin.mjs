import { existsSync } from "node:fs";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { availableParallelism } from "node:os";
import { buildImageVariants } from "./responsive-images.mjs";

const moduleId = "\0responsive-manifest";
export function responsiveImagesPlugin({ siteDir = process.env.SITE_DIR ?? "site" } = {}) {
  let root,
    base,
    records = [],
    refs = new Map(),
    scopes = null;
  return {
    name: "responsive-images",
    apply: "build",
    configResolved(config) {
      root = config.root;
      base = config.base;
    },
    resolveId(id) {
      const [path, query = ""] = id.split("?");
      if (path.endsWith("/lib/responsive-manifest") || path.endsWith("/lib/responsive-manifest.ts"))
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
      const cache = join(root, "node_modules/.cache/responsive-images");
      await mkdir(cache, { recursive: true });
      const settings = { widths: config.widths, quality: config.quality };
      const processImage = async (source, index) => {
        const file = resolve(root, source);
        if (!file.startsWith(resolve(root) + "/")) throw new Error("Image outside site source");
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
      const scope = new URLSearchParams(query).get("scope");
      if (scope && scopes && !Object.hasOwn(scopes, scope))
        throw new Error("Unknown responsive image scope: " + scope);
      const selected =
        scope && scopes
          ? records.filter(({ source }) =>
              scopes[scope].some((prefix) => source.startsWith(prefix)),
            )
          : [];
      const entries = selected.map((record) => {
        const { publicSource, ref } = refs.get(record.source);
        const key = publicSource
          ? JSON.stringify(base + publicSource.slice(1))
          : `import.meta.ROLLUP_FILE_URL_${ref}`;
        const value = {
          width: record.width,
          height: record.height,
          variants: record.variants.map(({ format, width, url }) => ({
            format,
            width,
            url: base + url.slice(1),
          })),
        };
        return `[${key}]:${JSON.stringify(value)}`;
      });
      return `export default {${entries.join(",")}};`;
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
