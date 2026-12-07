import { useEffect, useState } from "react";
import { useSiteTranslation } from "@/lib/use-site-translation";
import { Parallax, prefersReducedMotion } from "./motion";
import { ResponsiveImage } from "@/components/ui/responsive-image";
export type HeroSlide = {
  id?: string;
  src: string;
  alt: string;
  label?: string;
  slug?: string;
  tablet?: { url: string; width: number; height: number; mime: string } | null;
  mobile?: { url: string; width: number; height: number; mime: string } | null;
  focalX?: number;
  focalY?: number;
  imageTitle?: string;
  altLang?: string;
};
export function HeroSlides({
  slides,
  delayMs = 5500,
  autoplay = true,
  dots = true,
  arrows = false,
}: {
  slides: HeroSlide[];
  delayMs?: number;
  autoplay?: boolean;
  dots?: boolean;
  arrows?: boolean;
}) {
  const t = useSiteTranslation();
  const [index, setIndex] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [userPaused, setUserPaused] = useState(false);
  const [keyboardNavigation, setKeyboardNavigation] = useState(false);
  const paused = hovered || focused || userPaused;
  useEffect(() => {
    if (!autoplay || slides.length < 2) return;
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === "Tab") setKeyboardNavigation(true);
    };
    document.addEventListener("keydown", keyboard);
    return () => document.removeEventListener("keydown", keyboard);
  }, [autoplay, slides.length]);
  useEffect(() => {
    if (!autoplay || paused || prefersReducedMotion() || slides.length < 2) return;
    const timer = setInterval(() => setIndex((value) => (value + 1) % slides.length), delayMs);
    return () => clearInterval(timer);
  }, [slides.length, delayMs, autoplay, paused]);
  if (!slides.length) return null;
  const selected = index % slides.length;
  return (
    <div
      className="relative min-h-[50vh]"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      <div className="absolute inset-0 overflow-hidden">
        <Parallax strength={90} className="relative h-full w-full">
          <div className="absolute inset-0 animate-unveil">
            {slides.map((slide, k) => (
              <ResponsiveImage
                sizes={({ width, height }) =>
                  `(min-width: 1024px) max(65.34vw, calc((100svh - 77px) * ${(width / height) * 1.12})), max(112vw, ${(56 * width) / height}vh)`
                }
                key={slide.id ?? slide.src}
                src={slide.src}
                artDirection={
                  slide.mobile || slide.tablet
                    ? { mobile: slide.mobile, tablet: slide.tablet }
                    : undefined
                }
                lang={slide.altLang}
                title={slide.imageTitle || undefined}
                style={
                  slide.focalX !== undefined && (slide.focalX !== 50 || slide.focalY !== 50)
                    ? { objectPosition: `${slide.focalX}% ${slide.focalY ?? 50}%` }
                    : undefined
                }
                alt={k === selected ? slide.alt : ""}
                aria-hidden={k !== selected}
                loading={k === 0 ? "eager" : "lazy"}
                className={`absolute inset-0 h-full w-full object-cover transition-[opacity,transform] duration-[1800ms] ease-out motion-reduce:transition-none ${k === selected ? "scale-100 opacity-100" : "scale-[1.05] opacity-0"}`}
              />
            ))}
          </div>
        </Parallax>
      </div>
      {arrows && slides.length > 1 && (
        <div className="relative z-30 mx-auto flex w-fit justify-center gap-4 p-4 [body:has(.floating-contact)_&]:sticky [body:has(.floating-contact)_&]:bottom-20 xl:[body:has(.floating-contact)_&]:relative xl:[body:has(.floating-contact)_&]:bottom-auto">
          <button
            type="button"
            className="grid size-11 place-items-center rounded-full bg-background/95"
            aria-label={t("hero.previous")}
            onClick={() => setIndex((selected + slides.length - 1) % slides.length)}
          >
            ←
          </button>
          <button
            type="button"
            className="grid size-11 place-items-center rounded-full bg-background/95"
            aria-label={t("hero.next")}
            onClick={() => setIndex((selected + 1) % slides.length)}
          >
            →
          </button>
        </div>
      )}
      {dots && (
        <div
          role="group"
          aria-label={t("heroSlides.choose")}
          className="absolute inset-x-0 bottom-5 z-10 flex justify-center gap-1 sm:bottom-6"
        >
          {slides.map((slide, k) => (
            <button
              key={slide.id ?? slide.src}
              type="button"
              aria-label={t("gallery.image", { number: k + 1 })}
              aria-current={selected === k ? "true" : undefined}
              onClick={() => setIndex(k)}
              className="group grid size-11 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              <span
                className={`block size-2.5 rounded-full border border-white shadow-[0_0_0_1px_rgba(0,0,0,0.3)] transition-[background-color,transform] duration-200 group-hover:scale-110 motion-reduce:transition-none ${selected === k ? "bg-white" : "bg-black/20"}`}
              />
            </button>
          ))}
        </div>
      )}
      {autoplay && slides.length > 1 && (keyboardNavigation || focused || userPaused) && (
        <button
          type="button"
          className="sr-only focus:not-sr-only focus:absolute focus:bottom-20 focus:left-1/2 focus:z-30 focus:-translate-x-1/2 focus:rounded focus:bg-background focus:p-3"
          onClick={() => setUserPaused((value) => !value)}
        >
          {t(userPaused ? "hero.play" : "hero.pause")}
        </button>
      )}
    </div>
  );
}
