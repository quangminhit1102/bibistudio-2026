import { createContext, useContext, type ComponentProps } from "react";
import type { ResponsiveImageRecord } from "@/lib/responsive-manifest";

type ResponsiveImageProps = Omit<ComponentProps<"img">, "sizes"> & {
  sizes?: string | ((image: ResponsiveImageRecord) => string);
  coverRatio?: string | number;
};

export const ResponsiveImages = createContext<Record<string, ResponsiveImageRecord>>({});

export function ResponsiveImage({ sizes, coverRatio, ...props }: ResponsiveImageProps) {
  const manifest = useContext(ResponsiveImages);
  const image = props.src ? manifest[props.src] : undefined;
  if (!image || !sizes) return <img {...props} />;
  let slots = typeof sizes === "function" ? sizes(image) : sizes;
  if (coverRatio) {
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
      {["avif", "webp"].map((format) => (
        <source
          key={format}
          type={`image/${format}`}
          srcSet={image.variants
            .filter((v) => v.format === format)
            .map((v) => `${v.url} ${v.width}w`)
            .join(", ")}
          sizes={slots}
        />
      ))}
      <img {...props} />
    </picture>
  );
}
