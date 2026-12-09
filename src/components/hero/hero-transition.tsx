import type { ReactNode } from "react";
import { useHeroImageReady, type HeroImageSource } from "./use-hero-image-ready";
import type { HeroEffect } from "./types";

const effects = {
  fade: "animate-in fade-in duration-[350ms]",
  slide: "animate-in fade-in slide-in-from-right-8 duration-[350ms]",
  zoom: "animate-in fade-in zoom-in-95 duration-[350ms]",
  parallax: "animate-in fade-in duration-[350ms]",
};

export function HeroTransition<T extends HeroImageSource>({
  slides,
  selected,
  motion,
  effect,
  fill = false,
  renderImage,
}: {
  slides: T[];
  selected: T;
  motion: boolean;
  effect: HeroEffect;
  fill?: boolean;
  renderImage: (slide: T, eager: boolean) => ReactNode;
}) {
  const visual = useHeroImageReady(slides, selected.id, motion);
  const displayed = slides.find((slide) => slide.id === visual.activeId) ?? selected;
  const outgoing = slides.find((slide) => slide.id === visual.outgoingId);
  const images = [outgoing, displayed, selected.id !== displayed.id ? selected : null]
    .filter((slide): slide is T => slide !== null && slide !== undefined)
    .filter((slide, index, all) => all.findIndex((other) => other.id === slide.id) === index);
  return (
    <div className={fill ? "relative h-full" : "relative"}>
      {images.map((slide) =>
        slide.id === outgoing?.id ? (
          <div
            key={slide.id}
            ref={slide.id === selected.id ? visual.pending : undefined}
            aria-hidden="true"
            inert
            className="absolute inset-0 animate-out fade-out duration-[350ms] fill-mode-forwards"
          >
            {renderImage(slide, false)}
          </div>
        ) : slide.id !== displayed.id ? (
          <div
            key={slide.id}
            ref={visual.pending}
            aria-hidden="true"
            inert
            className="absolute inset-0 opacity-0"
          >
            {renderImage(slide, true)}
          </div>
        ) : (
          <div
            key={slide.id}
            data-hero-effect={motion ? effect : "none"}
            className={`${fill ? "h-full " : ""}${motion ? effects[effect] : ""}`}
          >
            {renderImage(slide, false)}
          </div>
        ),
      )}
    </div>
  );
}
