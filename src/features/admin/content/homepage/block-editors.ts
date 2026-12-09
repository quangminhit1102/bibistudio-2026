import { blockRegistry } from "@/platform/blocks/registry";
import type { HeroSlideInput } from "../../../../../backend/src/homepage/contracts";
import { HOME_HERO_BLOCK_ID } from "./service";
export function emptyHeroInput(): HeroSlideInput {
  return {
    blockId: HOME_HERO_BLOCK_ID,
    design: null,
    position: 0,
    active: false,
    title: "",
    titleEn: "",
    subtitle: "",
    subtitleEn: "",
    description: "",
    descriptionEn: "",
    primaryText: "",
    primaryTextEn: "",
    primaryUrl: "",
    secondaryText: "",
    secondaryTextEn: "",
    secondaryUrl: "",
    imageDesktop: "",
    imageTablet: null,
    imageMobile: null,
    alt: "",
    altEn: "",
    imageTitle: "",
    imageTitleEn: "",
    trackingKey: null,
    focalX: 50,
    focalY: 50,
    publishAt: null,
    expireAt: null,
  };
}
export function toLocalDateTime(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
export const blockEditors = {
  hero_slider: { ...blockRegistry.hero_slider, editor: "hero-slide" },
} as const;
export type HeroDraft = {
  block: import("../../../../../backend/src/homepage/contracts").PublicHeroBlock;
  locale: "vi" | "en";
};
