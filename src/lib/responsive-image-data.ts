import type { ResponsiveImageRecord } from "./responsive-manifest";

type CompactImage = { w: number; h: number; a: string[]; v: string[] };

export function decodeResponsiveImages(
  records: Record<string, CompactImage>,
  widths: number[],
  base: string,
  originals: Record<string, string>,
  aliases: Record<string, string> = {},
): Record<string, ResponsiveImageRecord> {
  return Object.fromEntries(
    Object.entries(records).flatMap(([source, image]) => {
      const selected = [
        ...new Set([
          ...widths.filter((width) => width < image.w),
          Math.min(image.w, Math.max(...widths)),
        ]),
      ].sort((a, b) => a - b);
      const original = source.startsWith("public/") ? base + source.slice(7) : originals[source];
      const imageRecord: ResponsiveImageRecord = {
        width: image.w,
        height: image.h,
        variants: (["avif", "webp"] as const).flatMap((format) =>
          image[format === "avif" ? "a" : "v"].map((hash, index) => ({
            format,
            width: selected[index],
            url: `${base}assets/responsive/${hash}.${format}`,
          })),
        ),
      };
      return [
        [original, imageRecord],
        ...Object.entries(aliases)
          .filter(([, target]) => target === source)
          .map(([path]) => [base + path.slice(1), { ...imageRecord, original }]),
      ];
    }),
  );
}
