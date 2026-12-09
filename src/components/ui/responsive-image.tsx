import { Fragment, createContext, useContext, type ComponentProps } from "react";
import type { ResponsiveImageRecord } from "@/lib/responsive-manifest";

type ResponsiveImageProps = Omit<ComponentProps<"img">, "sizes"> & {
  sizes?: string | ((image: ResponsiveImageRecord) => string);
  coverRatio?: string | number;
  artDirection?: {
    mobile?: { url: string; width: number; height: number; mime: string } | null;
    tablet?: { url: string; width: number; height: number; mime: string } | null;
  };
};

export const ResponsiveImages = createContext<Record<string, ResponsiveImageRecord>>({});
export const ResponsiveImageViewportHeight = createContext<number | undefined>(undefined);

export function ResponsiveImage({
  sizes,
  coverRatio,
  artDirection,
  ...props
}: ResponsiveImageProps) {
  const manifest = useContext(ResponsiveImages);
  const viewportHeight = useContext(ResponsiveImageViewportHeight);
  const stableSizes = (value: string) =>
    viewportHeight === undefined
      ? value
      : value.replace(
          /(\d*\.?\d+)(?:[sld]?vh)\b/g,
          (_, amount: string) => `${(Number(amount) * viewportHeight) / 100}px`,
        );
  const image = props.src ? manifest[props.src] : undefined;
  if ((!image || !sizes) && !artDirection) return <img {...props} />;
  let slots = typeof sizes === "function" ? (image ? sizes(image) : "100vw") : (sizes ?? "100vw");
  if (coverRatio && image) {
    const [width, height = 1] = String(coverRatio).split("/").map(Number);
    const factor = Math.max(1, image.width / image.height / (width / height));
    if (factor > 1 && Number.isFinite(factor))
      slots = slots
        .split(",")
        .map((slot) => {
          const split = slot.trim().startsWith("(") ? slot.indexOf(")") + 1 : 0;
          return `${slot.slice(0, split).trim()} calc((${slot.slice(split).trim()}) * ${factor})`.trim();
        })
        .join(", ");
  }
  return (
    <picture style={{ display: "contents" }}>
      {(["mobile", "tablet"] as const).map((viewport) => {
        const source = artDirection?.[viewport];
        if (!source) return null;
        const record = manifest[source.url];
        const media =
          viewport === "mobile"
            ? "(max-width: 639px)"
            : "(min-width: 640px) and (max-width: 1023px)";
        const sourceSizes =
          typeof sizes === "function"
            ? sizes(record ?? { width: source.width, height: source.height, variants: [] })
            : (sizes ?? "100vw");
        return (
          <Fragment key={viewport}>
            {record &&
              ["avif", "webp"].map((format) => (
                <source
                  key={format}
                  media={media}
                  type={`image/${format}`}
                  srcSet={record.variants
                    .filter((variant) => variant.format === format)
                    .map((variant) => `${variant.url} ${variant.width}w`)
                    .join(", ")}
                  sizes={stableSizes(sourceSizes)}
                />
              ))}
            <source media={media} srcSet={source.url} type={source.mime} />
          </Fragment>
        );
      })}
      {image &&
        ["avif", "webp"].map((format) => (
          <source
            key={format}
            type={`image/${format}`}
            srcSet={image.variants
              .filter((v) => v.format === format)
              .map((v) => `${v.url} ${v.width}w`)
              .join(", ")}
            sizes={stableSizes(slots)}
          />
        ))}
      <img {...props} src={image?.original ?? props.src} />
    </picture>
  );
}
