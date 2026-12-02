import { createContext, useContext, type ComponentProps } from "react";
import type { ResponsiveImageRecord } from "@/lib/responsive-manifest";
import { imageSizes } from "@/lib/image-sizes";
import { site } from "@/platform/site";

type ResponsiveImageProps = Omit<ComponentProps<"img">, "sizes"> & {
  sizes?: string | ((image: ResponsiveImageRecord) => string);
  coverRatio?: string | number;
  delivery?: string;
  critical?: boolean;
};

export const ResponsiveImages = createContext<Record<string, ResponsiveImageRecord>>({});

export function ResponsiveImage({
  sizes,
  coverRatio,
  delivery,
  critical,
  ...props
}: ResponsiveImageProps) {
  const manifest = useContext(ResponsiveImages);
  const image = props.src ? manifest[props.src] : undefined;
  const policy = delivery ? site.imageDelivery?.policies[delivery] : undefined;
  const hints =
    critical && policy ? { loading: "eager" as const, fetchPriority: "high" as const } : {};
  if (!image || !sizes) return <img {...props} {...hints} />;
  const slots = imageSizes(
    policy ?? { sizes: typeof sizes === "function" ? sizes(image) : sizes, coverRatio },
    image,
  );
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
      <img {...props} {...hints} />
    </picture>
  );
}
