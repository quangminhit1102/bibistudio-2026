import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path, { join, resolve } from "node:path";

export function isPathInside(root, file, paths = path) {
  const relative = paths.relative(paths.resolve(root), paths.resolve(file));
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(".." + paths.sep) &&
    !paths.isAbsolute(relative)
  );
}

export async function loadSharp() {
  try {
    return (await import("sharp")).default;
  } catch (cause) {
    throw new Error(
      "Sharp is unavailable; responsive images require the build-only sharp dependency",
      {
        cause,
      },
    );
  }
}

export async function buildImageVariants({ inputs, outputDir, widths, quality }) {
  if (!widths?.length || widths.some((width) => !Number.isInteger(width) || width <= 0))
    throw new Error("Invalid responsive image widths");
  for (const format of ["avif", "webp"])
    if (!Number.isInteger(quality?.[format]) || quality[format] < 1 || quality[format] > 100)
      throw new Error("Invalid responsive image quality");
  const result = [];
  if (!inputs.length) return result;
  const sharp = await loadSharp();
  for (const { source, file } of inputs) {
    const original = await readFile(file);
    const metadata = await sharp(original).metadata();
    if (!["jpeg", "png", "webp", "avif"].includes(metadata.format) || (metadata.pages ?? 1) > 1)
      throw new Error(`Unsupported responsive image: ${source}`);
    const rotated = [5, 6, 7, 8].includes(metadata.orientation);
    const width = rotated ? metadata.height : metadata.width;
    const height = rotated ? metadata.width : metadata.height;
    const selected = [
      ...new Set([
        ...widths.filter((value) => value < width),
        Math.min(width, Math.max(...widths)),
      ]),
    ].sort((a, b) => a - b);
    const variants = [];
    await mkdir(outputDir, { recursive: true });
    for (const target of selected)
      for (const format of ["avif", "webp"]) {
        const bytes = await sharp(original)
          .autoOrient()
          .resize({ width: target, withoutEnlargement: true })
          .keepMetadata()
          .toFormat(format, {
            quality: quality[format],
            ...(format === "avif" ? { effort: 2 } : {}),
          })
          .toBuffer();
        const sha256 = createHash("sha256").update(bytes).digest("hex");
        const name = `${sha256}.${format}`;
        const destination = join(outputDir, name);
        if (resolve(destination) === resolve(file)) throw new Error("Cannot overwrite original");
        await writeFile(destination, bytes);
        variants.push({ format, width: target, url: `/assets/responsive/${name}`, sha256 });
      }
    result.push({ source, width, height, variants });
  }
  return result;
}

export async function validateResponsiveAssets(frontend) {
  const directory = join(frontend, "assets/responsive");
  const manifests = (await readdir(directory)).filter((name) =>
    /^manifest-[a-f0-9]{64}\.json$/.test(name),
  );
  if (manifests.length !== 1) throw new Error("Expected one responsive image manifest");
  const bytes = await readFile(join(directory, manifests[0]));
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (manifests[0] !== `manifest-${digest}.json`)
    throw new Error("Responsive manifest hash mismatch");
  for (const image of JSON.parse(bytes)) {
    const original = resolve(frontend, "." + image.source);
    if (!isPathInside(frontend, original))
      throw new Error("Invalid original image path");
    await readFile(original);
    for (const variant of image.variants) {
      if (
        !/^\/assets\/responsive\/[a-f0-9]{64}\.(avif|webp)$/.test(variant.url) ||
        variant.width > image.width
      )
        throw new Error("Invalid responsive variant");
      const data = await readFile(join(frontend, variant.url.slice(1)));
      const hash = createHash("sha256").update(data).digest("hex");
      if (hash !== variant.sha256 || !variant.url.includes(hash))
        throw new Error("Responsive variant hash mismatch");
    }
  }
}
