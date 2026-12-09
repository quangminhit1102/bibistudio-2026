import type { ReactNode } from "react";
import type { HeroSettings } from "./types";
export interface HeroLayoutProps {
  copy: ReactNode;
  media: ReactNode;
  settings: HeroSettings;
}
const horizontal = {
    left: "text-left items-start",
    center: "text-center items-center",
    right: "text-right items-end",
  },
  vertical = { top: "justify-start", center: "justify-center", bottom: "justify-end" };
const classicHorizontal = {
  left: "text-left items-start [&>div]:items-start",
  center: "text-center items-center [&>div]:items-center",
  right: "text-right items-end [&>div]:items-end",
};
function Copy({ copy, settings, className = "" }: HeroLayoutProps & { className?: string }) {
  return (
    <div
      data-hero-slot="copy"
      className={`flex min-w-0 flex-col gap-6 p-6 sm:p-10 lg:p-14 ${horizontal[settings.alignH]} ${vertical[settings.alignV]} ${className}`}
    >
      {copy}
    </div>
  );
}
function Media({
  children,
  className = "",
  overlay = false,
}: {
  children: ReactNode;
  className?: string;
  overlay?: boolean;
}) {
  return (
    <div
      data-hero-slot="media"
      className={`${overlay ? "absolute inset-0 -z-10" : "relative"} min-w-0 overflow-hidden ${className}`}
    >
      {children}
    </div>
  );
}
export function SplitHero(props: HeroLayoutProps) {
  return (
    <div data-hero-layout="split" className="grid lg:grid-cols-2">
      <Copy {...props} />
      <Media>{props.media}</Media>
    </div>
  );
}
export function FullwidthHero(props: HeroLayoutProps) {
  return (
    <div
      data-hero-layout="fullwidth"
      className="relative isolate grid min-h-[clamp(18rem,45vw,42rem)] bg-foreground text-background"
    >
      <Media overlay>{props.media}</Media>
      <Copy {...props} className="pointer-events-none" />
    </div>
  );
}
export function CenterHero(props: HeroLayoutProps) {
  return (
    <div data-hero-layout="center" className="mx-auto flex max-w-7xl flex-col">
      <Copy {...props} className="mx-auto min-h-96 w-full max-w-4xl sm:min-h-0" />
      <Media className="mx-auto aspect-[32/15] h-[clamp(18rem,45vw,42rem)] min-h-72 w-full max-w-6xl">
        {props.media}
      </Media>
    </div>
  );
}
export function ShowcaseHero(props: HeroLayoutProps) {
  return (
    <div
      data-hero-layout="showcase"
      className="grid items-center gap-8 bg-muted p-6 lg:grid-cols-[3fr_4fr] lg:p-12"
    >
      <Copy {...props} />
      <Media className="rotate-2 scale-95 rounded-xl shadow-xl">{props.media}</Media>
    </div>
  );
}
export function EditorialHero(props: HeroLayoutProps) {
  return (
    <div data-hero-layout="editorial" className="grid border-y border-border lg:grid-cols-12">
      <Copy {...props} className="lg:col-span-7" />
      <Media className="border-border lg:col-span-5 lg:border-l">{props.media}</Media>
    </div>
  );
}

export function ClassicHero(
  props: HeroLayoutProps & { onFocusChange?: (focused: boolean) => void },
) {
  return (
    <section
      className="relative overflow-hidden"
      onFocusCapture={() => props.onFocusChange?.(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) props.onFocusChange?.(false);
      }}
    >
      <div className="grid min-h-[calc(100svh-77px)] lg:grid-cols-[5fr_7fr]">
        <div
          className={
            props.settings.alignH === "left" && props.settings.alignV === "center"
              ? "flex flex-col justify-center px-5 py-14 sm:px-6 sm:py-16 lg:px-12"
              : `flex min-h-[calc(100svh-77px)] min-w-0 flex-col px-5 py-14 sm:px-6 sm:py-16 lg:min-h-0 lg:px-12 ${classicHorizontal[props.settings.alignH]} ${vertical[props.settings.alignV]} [&>*]:max-w-full [&_h1]:break-words [&_a]:break-words [&_a]:max-w-full [&_svg]:self-auto`
          }
        >
          {props.copy}
        </div>
        {props.media}
      </div>
    </section>
  );
}
