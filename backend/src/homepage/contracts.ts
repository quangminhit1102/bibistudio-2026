export const HERO_DESCRIPTION_MAX_LENGTH = 10000;

export type HeroLayout =
  "split" | "fullwidth" | "center" | "showcase" | "editorial" | "classic" | "custom";
export type HeroEffect = "fade" | "slide" | "zoom" | "parallax";
export type HeroStatus = "archived" | "inactive" | "expired" | "scheduled" | "active";

export interface HeroSettings {
  layout: HeroLayout;
  arrows: boolean;
  dots: boolean;
  autoplay: boolean;
  delayMs: number;
  effect: HeroEffect;
  alignH: "left" | "center" | "right";
  alignV: "top" | "center" | "bottom";
}

export interface HeroSlideInput {
  design?: import("./design").HeroDesign | null;
  blockId: string;
  position: number;
  active: boolean;
  title: string;
  titleEn: string;
  subtitle: string;
  subtitleEn: string;
  description: string;
  descriptionEn: string;
  primaryText: string;
  primaryTextEn: string;
  primaryUrl: string;
  secondaryText: string;
  secondaryTextEn: string;
  secondaryUrl: string;
  imageDesktop: string;
  imageTablet: string | null;
  imageMobile: string | null;
  alt: string;
  altEn: string;
  imageTitle: string;
  imageTitleEn: string;
  trackingKey: string | null;
  focalX: number;
  focalY: number;
  publishAt: string | null;
  expireAt: string | null;
}

export interface PageBlockDto<TSettings = HeroSettings> {
  id: string;
  pageKey: string;
  blockType: string;
  position: number;
  enabled: boolean;
  settings: TSettings;
  revision: number;
  createdAt: string;
  updatedAt: string;
  createdBy: string | null;
  updatedBy: string | null;
}

export interface HeroSlideDto extends HeroSlideInput {
  id: string;
  revision: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  createdBy: string | null;
  updatedBy: string | null;
  createdByLabel?: string;
  updatedByLabel?: string;
}

export interface HeroImage {
  url: string;
  width: number;
  height: number;
  mime: string;
}

export type PublicHeroSlide = Omit<
  HeroSlideDto,
  "createdBy" | "updatedBy" | "createdByLabel" | "updatedByLabel"
> & {
  desktop: HeroImage;
  tablet: HeroImage | null;
  mobile: HeroImage | null;
};
export type PublicHeroBlock = Omit<PageBlockDto, "createdBy" | "updatedBy"> & {
  blockType: "hero_slider";
  slides: PublicHeroSlide[];
};
export interface PublicHomepage {
  blocks: PublicHeroBlock[];
  generatedAt: string;
}

export interface ListSlidesQuery {
  blockId: string;
  search?: string;
  status?: HeroStatus | "all";
  page?: number;
  pageSize?: number;
  sort?: {
    field: "title" | "status" | "publishAt" | "expireAt" | "position" | "createdAt";
    direction: "asc" | "desc";
  };
}

export interface HeroEvent {
  type: "impression" | "click";
  blockId: string;
  slideId: string;
  trackingKey: string | null;
  cta?: "primary" | "secondary";
}
