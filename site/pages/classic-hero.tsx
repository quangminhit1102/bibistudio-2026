import { ClassicHeroContent, type ClassicHeroProps } from "@/components/hero/classic-hero";
import { ResponsiveImages } from "@/components/ui/responsive-image";
import imageManifest from "@/lib/responsive-manifest?scope=home";
import { BrandMark } from "../assets/brand-logo";

export default function ClassicHero(props: ClassicHeroProps) {
  return (
    <ResponsiveImages.Provider value={imageManifest}>
      <ClassicHeroContent
        {...props}
        brand={<BrandMark className="h-12 w-auto self-start text-kraft animate-rise" />}
      />
    </ResponsiveImages.Provider>
  );
}
