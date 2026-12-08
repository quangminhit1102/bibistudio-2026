import ClassicHeroPage from "@/platform/pages/classic-hero";
import { useId, type ReactElement } from "react";
import { Parallax } from "@/components/brand/motion";
import { useSiteTranslation } from "@/lib/use-site-translation";
import { HeroPicture } from "./hero-picture";
import { useHeroSlider } from "./use-hero-slider";
import { useHeroImageReady } from "./use-hero-image-ready";
import {
  SplitHero,
  FullwidthHero,
  CenterHero,
  ShowcaseHero,
  EditorialHero,
  ClassicHero,
} from "./hero-layouts";
import {
  localizeHeroSlide,
  type PublicHeroBlock,
  type HeroEvent,
  type LocalizedHeroSlide,
} from "./hero-content";
import { plainHeroTitle } from "./hero-title";
import { heroHref } from "./hero-links";
import { HeroControls } from "./hero-controls";
interface Props {
  block: PublicHeroBlock;
  locale: string;
  onHeroEvent?: (event: HeroEvent) => void;
}
const noop = () => {};
const heroLayouts = {
  split: SplitHero,
  fullwidth: FullwidthHero,
  center: CenterHero,
  showcase: ShowcaseHero,
  editorial: EditorialHero,
  classic: ClassicHero,
};
const effects = {
  fade: "animate-in fade-in duration-[350ms]",
  slide: "animate-in fade-in slide-in-from-right-8 duration-[350ms]",
  zoom: "animate-in fade-in zoom-in-95 duration-[350ms]",
  parallax: "animate-in fade-in duration-[350ms]",
};
export function HeroSliderBlock({ block, locale, onHeroEvent = noop }: Props): ReactElement | null {
  const slides = block.slides
    .filter(
      (s) =>
        s.active && !s.archivedAt && s.desktop?.url && s.desktop.width > 0 && s.desktop.height > 0,
    )
    .map((s) => localizeHeroSlide(s, locale));
  if (block.enabled && slides.length && block.settings.layout === "classic") {
    const first = slides[0];
    return (
      <ClassicHeroPage
        {...first}
        locale={locale}
        settings={block.settings}
        slides={slides.map((slide) => ({
          id: slide.id,
          src: slide.desktop.url,
          alt: slide.alt,
          tablet: slide.tablet,
          mobile: slide.mobile,
          focalX: slide.focalX,
          focalY: slide.focalY,
          imageTitle: slide.imageTitle,
          altLang: slide.languages.alt,
        }))}
        onClick={(cta) =>
          onHeroEvent({
            type: "click",
            blockId: block.id,
            slideId: first.id,
            trackingKey: first.trackingKey,
            cta,
          })
        }
      />
    );
  }
  return block.enabled && slides.length ? (
    <ActiveHero block={block} locale={locale} onHeroEvent={onHeroEvent} slides={slides} />
  ) : null;
}
function ActiveHero({
  block,
  locale,
  onHeroEvent = noop,
  slides,
}: Props & { slides: LocalizedHeroSlide[] }) {
  const headingId = useId();
  const t = useSiteTranslation(),
    emit = (type: HeroEvent["type"], id: string, cta?: HeroEvent["cta"]) => {
      const slide = slides.find((s) => s.id === id);
      if (slide)
        onHeroEvent({
          type,
          blockId: block.id,
          slideId: id,
          trackingKey: slide.trackingKey,
          ...(cta ? { cta } : {}),
        });
    };
  const engine = useHeroSlider({
      slideIds: slides.map((s) => s.id),
      settings: block.settings,
      onImpression: (id) => emit("impression", id),
    }),
    slide = slides[engine.index],
    Layout = heroLayouts[block.settings.layout];
  const visual = useHeroImageReady(slides, slide.id, engine.motion);
  const displayed = slides.find((s) => s.id === visual.activeId) ?? slide;
  const outgoing = slides.find((s) => s.id === visual.outgoingId);
  const fill = block.settings.layout === "fullwidth";
  const image = (
    <div className={fill ? "relative h-full" : "relative"}>
      {[outgoing, displayed, slide.id !== displayed.id ? slide : null]
        .filter((s): s is LocalizedHeroSlide => s !== null && s !== undefined)
        .filter((s, index, all) => all.findIndex((other) => other.id === s.id) === index)
        .map((imageSlide) =>
          imageSlide.id === outgoing?.id ? (
            <div
              key={imageSlide.id}
              ref={imageSlide.id === slide.id ? visual.pending : undefined}
              aria-hidden="true"
              inert
              className="absolute inset-0 animate-out fade-out duration-[350ms] fill-mode-forwards"
            >
              <HeroPicture
                slide={imageSlide}
                first={imageSlide.id === slides[0].id}
                fill={fill}
                altLang={imageSlide.languages.alt}
              />
            </div>
          ) : imageSlide.id !== displayed.id ? (
            <div
              key={imageSlide.id}
              ref={visual.pending}
              aria-hidden="true"
              inert
              className="absolute inset-0 opacity-0"
            >
              <HeroPicture
                slide={imageSlide}
                first={imageSlide.id === slides[0].id}
                eager
                fill={fill}
                altLang={imageSlide.languages.alt}
              />
            </div>
          ) : (
            <div
              key={imageSlide.id}
              data-hero-effect={engine.motion ? block.settings.effect : "none"}
              className={`${fill ? "h-full " : ""}${engine.motion ? effects[block.settings.effect] : ""}`}
            >
              <HeroPicture
                slide={imageSlide}
                first={imageSlide.id === slides[0].id}
                fill={fill}
                altLang={imageSlide.languages.alt}
              />
            </div>
          ),
        )}
    </div>
  );
  const photograph =
    block.settings.effect === "parallax" && engine.motion ? (
      <Parallax strength={12} className={fill ? "h-full" : undefined}>
        {image}
      </Parallax>
    ) : (
      image
    );
  const media = (
    <div {...engine.imageProps} data-hero-image className={fill ? "relative h-full" : "relative"}>
      {photograph}
      {fill && <div className="pointer-events-none absolute inset-0 bg-black/40" />}
      <HeroControls
        count={slides.length}
        index={engine.index}
        arrows={block.settings.arrows}
        dots={block.settings.dots}
        autoplay={block.settings.autoplay && engine.motion}
        userPaused={engine.userPaused}
        previous={engine.previous}
        next={engine.next}
        activate={engine.activate}
        togglePause={engine.togglePause}
      />
    </div>
  );
  const copy = (
    <>
      <div
        data-hero-slide-id={slide.id}
        data-tracking-key={slide.trackingKey ?? undefined}
        className="contents"
      >
        {slide.subtitle && (
          <p lang={slide.languages.subtitle} className="text-sm uppercase tracking-widest">
            {slide.subtitle}
          </p>
        )}
        <h1
          id={headingId}
          lang={slide.languages.title}
          className={
            block.settings.layout === "editorial"
              ? "font-display max-w-full text-4xl uppercase leading-none tracking-tight sm:text-6xl md:text-8xl break-words hyphens-auto"
              : `font-display max-w-full break-words text-4xl leading-tight md:text-6xl ${block.settings.layout === "center" ? "min-h-[2.5em] sm:min-h-0" : ""}`
          }
        >
          {plainHeroTitle(slide.title)}
        </h1>
        {slide.description && (
          <p
            lang={slide.languages.description}
            className="max-w-xl whitespace-pre-line text-base leading-relaxed opacity-90"
          >
            {slide.description}
          </p>
        )}
        <div className="flex flex-wrap gap-4">
          {(["primary", "secondary"] as const).map((cta) => {
            const field = `${cta}Text` as const,
              href = heroHref(slide[`${cta}Url`], locale);
            return slide[field] && href ? (
              <a
                key={cta}
                lang={slide.languages[field]}
                href={href}
                onClick={() => emit("click", slide.id, cta)}
                className={
                  cta === "primary"
                    ? "pointer-events-auto border border-current bg-foreground px-6 py-3 text-background"
                    : "pointer-events-auto border border-current px-6 py-3 underline underline-offset-4"
                }
              >
                {slide[field]}
              </a>
            ) : null;
          })}
        </div>
      </div>
    </>
  );
  return (
    <section
      {...engine.stageProps}
      aria-roledescription="carousel"
      aria-label={t("hero.carousel")}
      data-hero-block-id={block.id}
    >
      <div
        role="group"
        aria-roledescription="slide"
        aria-label={t("hero.slideOf", { number: engine.index + 1, total: slides.length })}
        aria-live={
          block.settings.autoplay && slides.length > 1 && !engine.paused && engine.motion
            ? "off"
            : "polite"
        }
        aria-atomic="true"
      >
        <Layout settings={block.settings} copy={copy} media={media} />
      </div>
    </section>
  );
}
