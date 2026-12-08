import { useState, type CSSProperties, type ReactElement, type SyntheticEvent } from "react";
import type { HeroSlideView } from "./types";
const frame: CSSProperties = {
  display: "block",
  position: "relative",
  width: "100%",
  height: "clamp(18rem, 45vw, 42rem)",
  aspectRatio: "32 / 15",
  overflow: "hidden",
};
const focal = (value: number) => (Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 50);
export function HeroPicture({
  slide,
  first,
  fill = false,
  altLang,
  eager = false,
}: {
  slide: HeroSlideView;
  first: boolean;
  fill?: boolean;
  altLang?: string;
  eager?: boolean;
}): ReactElement {
  const key = JSON.stringify([slide.id, slide.desktop.url, slide.tablet?.url, slide.mobile?.url]);
  const [failure, setFailure] = useState({ key: "", level: 0 }),
    level = failure.key === key ? failure.level : 0;
  const desktop = slide.desktop,
    tablet = slide.tablet ?? desktop,
    mobile = level ? desktop : (slide.mobile ?? desktop),
    label = slide.alt,
    style = fill ? { ...frame, height: "100%", aspectRatio: undefined } : frame;
  function fail(event: SyntheticEvent<HTMLImageElement>) {
    let desktopFailed = level === 1;
    try {
      desktopFailed ||=
        (event.currentTarget.currentSrc || event.currentTarget.src) ===
        new URL(desktop.url, event.currentTarget.ownerDocument.baseURI).href;
    } catch {
      desktopFailed = true;
    }
    setFailure({ key, level: desktopFailed ? 2 : 1 });
  }
  if (level === 2)
    return (
      <div
        style={style}
        lang={altLang}
        className="bg-muted"
        role={label ? "img" : undefined}
        aria-label={label || undefined}
        aria-hidden={!label || undefined}
        data-hero-image-unavailable="true"
      />
    );
  return (
    <picture style={style}>
      {level === 0 && (
        <>
          <source
            media="(min-width: 1024px)"
            srcSet={desktop.url}
            type={desktop.mime}
            width={desktop.width}
            height={desktop.height}
          />
          <source
            media="(min-width: 640px)"
            srcSet={tablet.url}
            type={tablet.mime}
            width={tablet.width}
            height={tablet.height}
          />
        </>
      )}
      <img
        src={mobile.url}
        width={mobile.width}
        height={mobile.height}
        alt={slide.alt}
        lang={altLang}
        title={slide.imageTitle || undefined}
        loading={first || eager ? "eager" : "lazy"}
        fetchPriority={first ? "high" : "auto"}
        decoding="async"
        onError={fail}
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          objectFit: "cover",
          objectPosition: `${focal(slide.focalX)}% ${focal(slide.focalY)}%`,
        }}
      />
    </picture>
  );
}
