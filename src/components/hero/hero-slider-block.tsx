import ClassicHeroPage from "@/platform/pages/classic-hero";
import { useId, type ReactElement } from "react";
import { Parallax } from "@/components/brand/motion";
import { useSiteTranslation } from "@/lib/use-site-translation";
import { HeroPicture } from "./hero-picture";
import { useHeroSlider } from "./use-hero-slider";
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
  const outgoing = slides.find((s) => s.id === engine.outgoingId);
  const fill = block.settings.layout === "fullwidth";
  const image = (
    <div className={fill ? "relative h-full" : "relative"}>
      {outgoing && (
        <div
          aria-hidden="true"
          inert
          className="absolute inset-0 animate-out fade-out duration-[350ms] fill-mode-forwards"
        >
          <HeroPicture
            slide={outgoing}
            first={outgoing.id === slides[0].id}
            fill={fill}
            altLang={outgoing.languages.alt}
          />
        </div>
      )}
      <div
        key={slide.id}
        data-hero-effect={engine.motion ? block.settings.effect : "none"}
        className={`${fill ? "h-full " : ""}${engine.motion ? effects[block.settings.effect] : ""}`}
      >
        <HeroPicture
          slide={slide}
          first={slide.id === slides[0].id}
          fill={fill}
          altLang={slide.languages.alt}
        />
      </div>
    </div>
  );
  const media =
    block.settings.effect === "parallax" && engine.motion ? (
      <Parallax strength={12} className={fill ? "h-full" : undefined}>
        {image}
      </Parallax>
    ) : (
      image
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
                    ? "border border-current bg-foreground px-6 py-3 text-background"
                    : "border border-current px-6 py-3 underline underline-offset-4"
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
      {slides.length > 1 && (
        <div className="z-30 mx-auto flex w-fit max-w-full flex-wrap items-center justify-center gap-3 bg-background/95 p-4 [body:has(.floating-contact)_&]:sticky [body:has(.floating-contact)_&]:bottom-20 xl:[body:has(.floating-contact)_&]:static">
          {block.settings.autoplay && engine.motion && (
            <button type="button" onClick={engine.togglePause} className="rounded border px-4 py-2">
              {t(engine.userPaused ? "hero.play" : "hero.pause")}
            </button>
          )}
          {block.settings.arrows && (
            <button
              type="button"
              aria-label={t("hero.previous")}
              onClick={engine.previous}
              className="rounded border px-4 py-2"
            >
              ←
            </button>
          )}
          {block.settings.dots &&
            slides.map((s, index) => (
              <button
                type="button"
                key={s.id}
                onClick={() => engine.activate(index)}
                aria-label={t("hero.chooseSlide", { number: index + 1 })}
                aria-current={engine.index === index ? "true" : undefined}
                className="grid h-11 w-11 place-items-center rounded"
              >
                <span
                  aria-hidden="true"
                  className={`h-3 w-3 rounded-full border border-current ${engine.index === index ? "bg-foreground" : ""}`}
                />
              </button>
            ))}
          {block.settings.arrows && (
            <button
              type="button"
              aria-label={t("hero.next")}
              onClick={engine.next}
              className="rounded border px-4 py-2"
            >
              →
            </button>
          )}
        </div>
      )}
    </section>
  );
}
