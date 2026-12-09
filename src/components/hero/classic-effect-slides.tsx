import { Parallax } from "@/components/brand/motion";
import type { HeroSlide } from "@/components/brand/hero-slides";
import { ResponsiveImage } from "@/components/ui/responsive-image";
import { useSiteTranslation } from "@/lib/use-site-translation";
import { HeroControls } from "./hero-controls";
import { HeroTransition } from "./hero-transition";
import { useHeroSlider } from "./use-hero-slider";
import type { HeroSettings } from "./types";

export function ClassicEffectSlides({
  slides,
  settings,
  focusWithin,
}: {
  slides: HeroSlide[];
  settings: HeroSettings;
  focusWithin: boolean;
}) {
  const t = useSiteTranslation();
  const images = slides.map((slide, index) => ({
    ...slide,
    id: slide.id ?? `${index}:${slide.src}`,
    desktop: { url: slide.src },
  }));
  const engine = useHeroSlider({
    slideIds: images.map((image) => image.id),
    settings: { ...settings, autoplay: settings.autoplay && !focusWithin },
  });
  if (!images.length) return null;
  const image = (
    <HeroTransition
      slides={images}
      selected={images[engine.index]}
      motion={engine.motion}
      effect={settings.effect}
      fill
      renderImage={(slide, eager) => (
        <ResponsiveImage
          sizes={({ width, height }) =>
            `(min-width: 1024px) max(65.34vw, calc((100svh - 77px) * ${(width / height) * 1.12})), max(112vw, ${(56 * width) / height}vh)`
          }
          src={slide.src}
          artDirection={
            slide.mobile || slide.tablet
              ? { mobile: slide.mobile, tablet: slide.tablet }
              : undefined
          }
          lang={slide.altLang}
          title={slide.imageTitle || undefined}
          alt={slide.alt}
          style={
            slide.focalX !== undefined && (slide.focalX !== 50 || slide.focalY !== 50)
              ? { objectPosition: `${slide.focalX}% ${slide.focalY ?? 50}%` }
              : undefined
          }
          loading={slide.id === images[0].id || eager ? "eager" : "lazy"}
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}
    />
  );
  return (
    <div
      {...engine.stageProps}
      {...engine.imageProps}
      data-hero-image
      className="relative min-h-[50vh]"
    >
      <div className="absolute inset-0 overflow-hidden">
        {settings.effect === "parallax" && engine.motion ? (
          <Parallax strength={12} className="h-full">
            {image}
          </Parallax>
        ) : (
          image
        )}
      </div>
      <HeroControls
        count={images.length}
        index={engine.index}
        arrows={settings.arrows}
        dots={settings.dots}
        autoplay={settings.autoplay && engine.motion}
        userPaused={engine.userPaused}
        previous={engine.previous}
        next={engine.next}
        activate={engine.activate}
        togglePause={engine.togglePause}
        dotLabel={(position) => t("gallery.image", { number: position + 1 })}
        dotGroupLabel={t("heroSlides.choose")}
      />
    </div>
  );
}
