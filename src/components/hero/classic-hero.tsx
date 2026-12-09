import { Fragment, useState, type ReactNode } from "react";
import { SplitWords } from "@/components/brand/motion";
import { HeroSlides, type HeroSlide } from "@/components/brand/hero-slides";
import { ClassicEffectSlides } from "./classic-effect-slides";
import { ClassicHero } from "./hero-layouts";
import { heroDefaults } from "./hero-content";
import { heroTitleLines } from "./hero-title";
import { heroHref } from "./hero-links";
import type { HeroSettings } from "./types";

export interface ClassicHeroProps {
  slides: HeroSlide[];
  title: string;
  subtitle: string;
  description: string;
  primaryText: string;
  primaryUrl: string;
  secondaryText: string;
  secondaryUrl: string;
  locale: string;
  settings?: HeroSettings;
  languages?: Partial<
    Record<"title" | "subtitle" | "description" | "primaryText" | "secondaryText", "vi">
  >;
  onClick?: (cta: "primary" | "secondary") => void;
}
export function ClassicHeroContent({
  brand,
  slides,
  title,
  subtitle,
  description,
  primaryText,
  primaryUrl,
  secondaryText,
  secondaryUrl,
  locale,
  languages = {},
  settings = { ...heroDefaults, layout: "classic", delayMs: 5500 },
  onClick,
}: ClassicHeroProps & { brand?: ReactNode }) {
  const [focusWithin, setFocusWithin] = useState(false);
  if (!slides.length) return null;
  return (
    <ClassicHero
      onFocusChange={setFocusWithin}
      settings={settings}
      copy={
        <>
          {brand}
          <p
            lang={languages.subtitle}
            className="eyebrow mt-8 animate-rise [animation-delay:150ms]"
          >
            {subtitle}
          </p>
          <h1
            lang={languages.title}
            className="mt-6 font-display text-[3.35rem] font-normal leading-[0.98] text-foreground sm:text-6xl md:text-7xl"
          >
            {heroTitleLines(title).map(({ text, accent }, index) => {
              const words = (
                <SplitWords text={text} delay={[300, 460, 680][index] ?? 680 + (index - 2) * 160} />
              );
              return (
                <Fragment key={index}>
                  {index > 0 && <br />}
                  {accent ? <em className="text-kraft">{words}</em> : words}
                </Fragment>
              );
            })}
          </h1>
          <p
            lang={languages.description}
            className="mt-8 max-w-sm text-[15px] leading-relaxed text-muted-foreground animate-rise [animation-delay:500ms]"
          >
            {description}
          </p>
          <div className="mt-10 flex flex-col items-start gap-6 animate-rise [animation-delay:700ms] sm:flex-row sm:flex-wrap sm:items-center">
            {primaryText && heroHref(primaryUrl, locale) && (
              <a
                className="bg-foreground px-7 py-3.5 text-[12px] font-medium uppercase tracking-[0.22em] text-background transition hover:bg-accent"
                lang={languages.primaryText}
                onClick={() => onClick?.("primary")}
                href={heroHref(primaryUrl, locale)}
              >
                {primaryText}
              </a>
            )}
            {secondaryText && heroHref(secondaryUrl, locale) && (
              <a
                className="text-[12px] font-medium uppercase tracking-[0.22em] underline underline-offset-8 hover:text-accent"
                lang={languages.secondaryText}
                onClick={() => onClick?.("secondary")}
                href={heroHref(secondaryUrl, locale)}
              >
                {secondaryText}
              </a>
            )}
          </div>
        </>
      }
      media={
        settings.effect === "fade" ? (
          <HeroSlides
            slides={slides}
            delayMs={settings.delayMs}
            autoplay={settings.autoplay}
            dots={settings.dots}
            arrows={settings.arrows}
            focusWithin={focusWithin}
          />
        ) : (
          <ClassicEffectSlides slides={slides} settings={settings} focusWithin={focusWithin} />
        )
      }
    />
  );
}
