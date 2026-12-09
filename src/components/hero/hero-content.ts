import { z } from "zod/v4";
import type { PublicHeroSlide } from "../../../backend/src/homepage/contracts";
import type { HeroSettings, HeroSlideView } from "./types";
export type {
  PublicHeroBlock,
  PublicHeroSlide,
  HeroEvent,
} from "../../../backend/src/homepage/contracts";
export const heroDefaults: Readonly<HeroSettings> = Object.freeze({
  layout: "split",
  arrows: true,
  dots: true,
  autoplay: true,
  delayMs: 5000,
  effect: "fade",
  alignH: "left",
  alignV: "center",
});
export const heroSettingsSchema = z
  .object({
    layout: z
      .enum(["split", "fullwidth", "center", "showcase", "editorial", "classic", "custom"])
      .default("split"),
    arrows: z.boolean().default(true),
    dots: z.boolean().default(true),
    autoplay: z.boolean().default(true),
    delayMs: z.number().int().min(2000).max(15000).optional(),
    effect: z.enum(["fade", "slide", "zoom", "parallax"]).default("fade"),
    alignH: z.enum(["left", "center", "right"]).default("left"),
    alignV: z.enum(["top", "center", "bottom"]).default("center"),
  })
  .strict()
  .transform((settings) => ({
    ...settings,
    delayMs: settings.delayMs ?? (settings.layout === "classic" ? 5500 : 5000),
  }));
type CopyField =
  "title" | "subtitle" | "description" | "primaryText" | "secondaryText" | "alt" | "imageTitle";
export type LocalizedHeroSlide = HeroSlideView & { languages: Partial<Record<CopyField, "vi">> };
export function localizeHeroSlide(slide: PublicHeroSlide, locale: string): LocalizedHeroSlide {
  const languages: LocalizedHeroSlide["languages"] = {};
  const copy = (field: CopyField) => {
    const en = slide[`${field}En`].trim();
    if (locale === "en" && en) return en;
    const vi = slide[field].trim();
    if (locale === "en" && vi) languages[field] = "vi";
    return vi;
  };
  return {
    id: slide.id,
    design: slide.design ?? null,
    title: copy("title"),
    subtitle: copy("subtitle"),
    description: copy("description"),
    primaryText: copy("primaryText"),
    secondaryText: copy("secondaryText"),
    alt: copy("alt"),
    imageTitle: copy("imageTitle"),
    primaryUrl: slide.primaryUrl,
    secondaryUrl: slide.secondaryUrl,
    desktop: slide.desktop,
    tablet: slide.tablet,
    mobile: slide.mobile,
    trackingKey: slide.trackingKey,
    focalX: slide.focalX,
    focalY: slide.focalY,
    languages,
  };
}
