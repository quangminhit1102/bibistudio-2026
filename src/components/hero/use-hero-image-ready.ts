import { useEffect, useRef, useState } from "react";
export interface HeroImageSource {
  id: string;
  desktop: { url: string };
  tablet?: { url: string } | null;
  mobile?: { url: string } | null;
}

export function useHeroImageReady(slides: HeroImageSource[], selectedId: string, motion: boolean) {
  const [visual, setVisual] = useState({ activeId: selectedId, outgoingId: null as string | null });
  const pending = useRef<HTMLDivElement>(null);
  const activeId = slides.some((slide) => slide.id === visual.activeId)
    ? visual.activeId
    : selectedId;
  const outgoingId =
    motion &&
    visual.outgoingId !== activeId &&
    slides.some((slide) => slide.id === visual.outgoingId)
      ? visual.outgoingId
      : null;
  useEffect(() => {
    if (selectedId === activeId) return;
    let cancelled = false;
    const img = pending.current?.querySelector("img");
    const reveal = () => {
      if (!cancelled) setVisual({ activeId: selectedId, outgoingId: motion ? activeId : null });
    };
    const decoded = () => {
      if (img?.decode) void img.decode().then(reveal, () => {});
      else reveal();
    };
    const timer = window.setTimeout(reveal, 1500);
    img?.addEventListener("load", decoded);
    if (img?.complete && img.naturalWidth) decoded();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      img?.removeEventListener("load", decoded);
    };
  }, [selectedId, activeId, motion]);
  useEffect(() => {
    if (!outgoingId) return;
    const timer = window.setTimeout(() => {
      setVisual((current) => ({ ...current, outgoingId: null }));
    }, 350);
    return () => window.clearTimeout(timer);
  }, [activeId, outgoingId]);

  const sources = JSON.stringify(
    slides.slice(1).map((slide) => ({
      desktop: slide.desktop.url,
      tablet: slide.tablet?.url ?? slide.desktop.url,
      mobile: slide.mobile?.url ?? slide.desktop.url,
    })),
  );
  useEffect(() => {
    let idle: number | undefined;
    let timer: number | undefined;
    const warm = () => {
      const breakpoint = window.matchMedia("(min-width: 1024px)").matches
        ? "desktop"
        : window.matchMedia("(min-width: 640px)").matches
          ? "tablet"
          : "mobile";
      for (const source of JSON.parse(sources)) {
        const img = new Image();
        img.decoding = "async";
        img.fetchPriority = "low";
        img.src = source[breakpoint];
      }
    };
    const schedule = () => {
      if (window.requestIdleCallback) idle = window.requestIdleCallback(warm);
      else timer = window.setTimeout(warm, 0);
    };
    if (document.readyState === "complete") schedule();
    else window.addEventListener("load", schedule, { once: true });
    return () => {
      window.removeEventListener("load", schedule);
      if (idle !== undefined) window.cancelIdleCallback(idle);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [sources]);
  return { activeId, outgoingId, pending };
}
