import { useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { heroFonts } from "@/platform/site";
import type { LocalizedHeroSlide } from "../hero-content";
import { plainHeroTitle } from "../hero-title";
import { heroHref } from "../hero-links";
import { designCells, resolvedDesign } from "./design-tokens";
import type { DesignElement } from "../../../../backend/src/homepage/design";
import "./custom-hero.css";
const query = "(max-width: 767px)";
function subscribe(changed: () => void) {
  const media = window.matchMedia(query);
  media.addEventListener("change", changed);
  return () => media.removeEventListener("change", changed);
}
export function CustomHero({
  slide,
  media,
  locale,
  onClick,
}: {
  slide: LocalizedHeroSlide;
  media: ReactNode;
  locale: string;
  onClick: (cta: "primary" | "secondary") => void;
}) {
  const mobile = useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false,
  );
  const design = resolvedDesign(slide.design);
  const renderElement = (element: DesignElement) => {
    const { style, type } = element;
    const custom = type === "text" || type === "badge";
    const cta = type === "primary" || type === "secondary" ? type : null;
    const field = cta
      ? (`${cta}Text` as const)
      : type === "title" || type === "subtitle" || type === "description"
        ? type
        : null;
    const english = custom && locale === "en" && element.textEn.trim();
    const text = custom ? english || element.text : field ? slide[field] : "";
    if (!text) return null;
    const className = `hd-element hd-size-${style.size} hd-tracking-${style.tracking} ${style.uppercase ? "hd-uppercase" : ""} ${cta ? `hd-button hd-${style.variant ?? "solid"}` : type === "badge" ? `hd-badge hd-${style.variant ?? "solid"}` : ""}`;
    const properties = {
      "--hd-font": heroFonts[style.font],
      "--hd-weight": style.weight,
      "--hd-color": style.color,
      "--hd-align": style.align,
      "--hd-self": { left: "flex-start", center: "center", right: "flex-end" }[style.align],
      "--hd-bg": style.bg ?? "#000000",
      "--hd-fg": style.fg ?? style.color,
      "--hd-radius": { none: "0", sm: ".35rem", full: "9999px" }[style.radius ?? "sm"],
    } as CSSProperties;
    const lang = custom
      ? locale === "en" && !english
        ? "vi"
        : undefined
      : field
        ? slide.languages[field]
        : undefined;
    const common = {
      key: element.id,
      className,
      style: properties,
      lang,
      "data-design-element": element.id,
    };
    if (cta) {
      const href = heroHref(slide[`${cta}Url`], locale);
      return href ? (
        <a {...common} href={href} onClick={() => onClick(cta)}>
          {text}
        </a>
      ) : null;
    }
    return type === "title" ? (
      <h1 {...common}>{plainHeroTitle(text)}</h1>
    ) : (
      <p {...common}>{text}</p>
    );
  };
  return (
    <div className="hd-stage" data-hero-custom data-hero-slide-id={slide.id}>
      <div className="hd-media">{media}</div>
      <div
        className="hd-overlay"
        style={
          {
            "--hd-overlay": design.overlay.color,
            "--hd-opacity": design.overlay.opacity,
          } as CSSProperties
        }
      />
      <div className={`hd-grid hd-width-${design.contentWidth} hd-padding-${design.padding}`}>
        {[...designCells(design, mobile)].map(([place, elements]) => (
          <div key={place} className={`hd-cell hd-place-${place}`}>
            {elements.map(renderElement)}
          </div>
        ))}
      </div>
    </div>
  );
}
