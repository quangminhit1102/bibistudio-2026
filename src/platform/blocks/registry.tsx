import { HeroSliderBlock } from "@/components/hero/hero-slider-block";
import {
  heroDefaults,
  heroSettingsSchema,
  type PublicHeroBlock,
  type HeroEvent,
} from "@/components/hero/hero-content";
export const blockRegistry = {
  hero_slider: {
    settingsSchema: heroSettingsSchema,
    defaults: heroDefaults,
    Renderer: HeroSliderBlock,
    adminEditor: "hero_slider",
  },
} as const;
export function renderBlock(
  block: unknown,
  context: { locale: string; onHeroEvent?: (event: HeroEvent) => void },
) {
  if (
    !block ||
    typeof block !== "object" ||
    !("blockType" in block) ||
    block.blockType !== "hero_slider"
  )
    return null;
  const hero = block as PublicHeroBlock,
    settings = blockRegistry.hero_slider.settingsSchema.safeParse(hero.settings);
  if (!settings.success || !Array.isArray(hero.slides)) return null;
  return <HeroSliderBlock block={{ ...hero, settings: settings.data }} {...context} />;
}
