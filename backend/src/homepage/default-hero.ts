import type { HeroSettings, HeroSlideInput } from "./contracts";
import { HOME_HERO_BLOCK_ID, heroSettingsSchema, heroSlideInputSchema } from "./definitions";

export interface SeedHomepageHero {
  enabled: boolean;
  settings: HeroSettings;
  slides: (Partial<HeroSlideInput> & Pick<HeroSlideInput, "title" | "imageDesktop">)[];
}

export function validateHomepageHero(hero: SeedHomepageHero) {
  return {
    enabled: hero.enabled,
    settings: heroSettingsSchema.parse(hero.settings),
    slides: hero.slides.map((slide, position) =>
      heroSlideInputSchema.parse({ ...slide, blockId: HOME_HERO_BLOCK_ID, position }),
    ),
  };
}
