import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { imageSizes } from "../src/lib/image-sizes.ts";

export async function buildImagePreloads(config, frontendDir) {
  if (!config || !frontendDir) return undefined;
  let files;
  try {
    files = await readdir(join(frontendDir, "assets/responsive"));
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
  const manifests = files.filter((file) => /^manifest-[a-f0-9]+\.json$/.test(file));
  if (!manifests.length) return undefined;
  if (manifests.length !== 1) throw new Error("Ambiguous responsive image manifest");
  const records = JSON.parse(
    await readFile(join(frontendDir, "assets/responsive", manifests[0]), "utf8"),
  );
  const policies = Object.fromEntries(
    Object.entries(config.policies).map(([key, policy]) => {
      const selected = records.filter((r) =>
        policy.source ? r.input === policy.source : r.scopes?.includes(policy.scope),
      );
      const images = Object.fromEntries(
        selected.flatMap((r) => {
          const variants = r.variants.filter((v) => v.format === "avif");
          const type = policy.original
            ? {
                ".webp": "image/webp",
                ".jpg": "image/jpeg",
                ".jpeg": "image/jpeg",
                ".png": "image/png",
              }[r.source.slice(r.source.lastIndexOf("."))]
            : "image/avif";
          if (!type || (!policy.original && !variants.length)) return [];
          return [
            [
              r.source,
              {
                imageSrcSet: policy.original
                  ? `${r.source} ${r.width}w`
                  : variants.map((v) => `${v.url} ${v.width}w`).join(", "),
                imageSizes: imageSizes(policy, r),
                type,
              },
            ],
          ];
        }),
      );
      return [key, { images, sources: policy.source ? selected.map((r) => r.source) : [] }];
    }),
  );
  return { kinds: config.kinds, paths: config.paths ?? {}, policies };
}
