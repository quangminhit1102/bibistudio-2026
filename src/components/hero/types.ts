export type HeroLayout =
  "split" | "fullwidth" | "center" | "showcase" | "editorial" | "classic" | "custom";
export type HeroEffect = "fade" | "slide" | "zoom" | "parallax";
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
export interface HeroImage {
  url: string;
  width: number;
  height: number;
  mime: string;
}
export interface HeroSlideView {
  design?: import("../../../backend/src/homepage/design").HeroDesign | null;
  id: string;
  title: string;
  subtitle: string;
  description: string;
  primaryText: string;
  primaryUrl: string;
  secondaryText: string;
  secondaryUrl: string;
  alt: string;
  imageTitle: string;
  trackingKey: string | null;
  desktop: HeroImage;
  tablet: HeroImage | null;
  mobile: HeroImage | null;
  focalX: number;
  focalY: number;
}
