import { useEffect, useState, useSyncExternalStore } from "react";
import { useSiteTranslation } from "@/lib/use-site-translation";
import { Parallax, prefersReducedMotion } from "./motion";
import { ResponsiveImage } from "@/components/ui/responsive-image";
import { HeroControls } from "@/components/hero/hero-controls";
import { useHeroImage } from "@/components/hero/use-hero-image";
function subscribeMotion(notify: () => void) {
  const query = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  query?.addEventListener?.("change", notify);
  return () => query?.removeEventListener?.("change", notify);
}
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
  arrows = true,
  focusWithin = false,
}: {
  slides: HeroSlide[];
  delayMs?: number;
  autoplay?: boolean;
  dots?: boolean;
  arrows?: boolean;
  focusWithin?: boolean;
}) {
  const t = useSiteTranslation();
  const reduced = useSyncExternalStore(subscribeMotion, prefersReducedMotion, () => false);
  const [index, setIndex] = useState(0);
  const [focused, setFocused] = useState(false);
  const [userPaused, setUserPaused] = useState(false);
  const previous = () => setIndex((value) => (value + slides.length - 1) % slides.length);
  const next = () => setIndex((value) => (value + 1) % slides.length);
  const { imageProps, imagePaused } = useHeroImage(previous, next);
  const paused = imagePaused || focused || focusWithin || userPaused;
  useEffect(() => {
    if (!autoplay || paused || prefersReducedMotion() || slides.length < 2) return;
    const timer = setInterval(() => setIndex((value) => (value + 1) % slides.length), delayMs);
    return () => clearInterval(timer);
  }, [slides.length, delayMs, autoplay, paused, reduced]);
  if (!slides.length) return null;
  const selected = index % slides.length;
  return (
    <div
      {...imageProps}
      data-hero-image
      className="relative min-h-[50vh]"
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
      <HeroControls
        count={slides.length}
        index={selected}
        arrows={arrows}
        dots={dots}
        autoplay={autoplay && !reduced}
        userPaused={userPaused}
        previous={previous}
        next={next}
        activate={setIndex}
        togglePause={() => setUserPaused((value) => !value)}
        dotLabel={(position) => t("gallery.image", { number: position + 1 })}
        dotGroupLabel={t("heroSlides.choose")}
      />
    </div>
  );
}
