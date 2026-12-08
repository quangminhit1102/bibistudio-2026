import { useRef } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useSiteTranslation } from "@/lib/use-site-translation";
import "./hero-controls.css";

export function HeroControls({
  count,
  index,
  arrows,
  dots,
  autoplay,
  userPaused,
  previous,
  next,
  activate,
  togglePause,
  dotLabel,
  dotGroupLabel,
}: {
  count: number;
  index: number;
  arrows: boolean;
  dots: boolean;
  autoplay: boolean;
  userPaused: boolean;
  previous: () => void;
  next: () => void;
  activate: (index: number) => void;
  togglePause: () => void;
  dotLabel?: (index: number) => string;
  dotGroupLabel?: string;
}) {
  const t = useSiteTranslation();
  const dotRefs = useRef<Array<HTMLButtonElement | null>>([]);
  if (count < 2) return null;
  return (
    <div data-hero-controls className="hero-controls">
      {arrows && (
        <>
          <button
            type="button"
            className="hero-arrow hero-previous"
            aria-label={t("hero.previous")}
            onClick={previous}
          >
            <ChevronLeft size={26} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="hero-arrow hero-next"
            aria-label={t("hero.next")}
            onClick={next}
          >
            <ChevronRight size={26} aria-hidden="true" />
          </button>
        </>
      )}
      {dots && (
        <div
          className="hero-dots"
          role="group"
          aria-label={dotGroupLabel ?? t("hero.carousel")}
          onKeyDown={(event) => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            event.stopPropagation();
            const step = event.key === "ArrowLeft" ? -1 : 1;
            if (event.key === "ArrowLeft") previous();
            else next();
            dotRefs.current[(index + step + count) % count]?.focus();
          }}
        >
          {Array.from({ length: count }, (_, position) => (
            <button
              key={position}
              ref={(node) => {
                dotRefs.current[position] = node;
              }}
              type="button"
              className="hero-dot"
              aria-label={dotLabel?.(position) ?? t("hero.chooseSlide", { number: position + 1 })}
              aria-current={index === position ? "true" : undefined}
              onClick={() => activate(position)}
            >
              <span aria-hidden="true" />
            </button>
          ))}
        </div>
      )}
      {autoplay && (
        <button
          type="button"
          className="hero-pause sr-only focus:not-sr-only"
          onClick={togglePause}
        >
          {t(userPaused ? "hero.play" : "hero.pause")}
        </button>
      )}
    </div>
  );
}
