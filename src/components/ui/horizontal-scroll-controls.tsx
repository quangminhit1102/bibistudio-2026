import { useEffect, useState, type RefObject } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useSiteTranslation } from "@/lib/use-site-translation";

export function HorizontalScrollControls({
  scrollRef,
  scrollId,
}: {
  scrollRef: RefObject<HTMLElement | null>;
  scrollId: string;
}) {
  const t = useSiteTranslation();
  const [ends, setEnds] = useState({ previous: false, next: false });

  useEffect(() => {
    const track = scrollRef.current;
    if (!track) return;
    const update = () => {
      const previous = track.scrollLeft > 1;
      const next = track.scrollLeft < track.scrollWidth - track.clientWidth - 1;
      setEnds((current) =>
        current.previous === previous && current.next === next ? current : { previous, next },
      );
    };
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(update);
    const observe = () => {
      observer?.disconnect();
      observer?.observe(track);
      for (const child of track.children) observer?.observe(child);
      update();
    };
    const mutations = new MutationObserver(observe);
    mutations.observe(track, { childList: true });
    observe();
    track.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      observer?.disconnect();
      mutations.disconnect();
      track.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [scrollRef]);

  const scroll = (direction: number) => {
    const track = scrollRef.current;
    track?.scrollBy({
      left: direction * track.clientWidth,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
    });
  };
  const buttonClass =
    "grid size-11 place-items-center rounded-full transition-colors hover:bg-current/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current disabled:cursor-default disabled:opacity-25";

  return (
    <div className="flex shrink-0 gap-1">
      <button
        type="button"
        className={buttonClass}
        aria-label={t("gallery.previousImage")}
        aria-controls={scrollId}
        disabled={!ends.previous}
        onClick={() => scroll(-1)}
      >
        <ChevronLeft className="size-6" strokeWidth={1.5} aria-hidden="true" />
      </button>
      <button
        type="button"
        className={buttonClass}
        aria-label={t("gallery.nextImage")}
        aria-controls={scrollId}
        disabled={!ends.next}
        onClick={() => scroll(1)}
      >
        <ChevronRight className="size-6" strokeWidth={1.5} aria-hidden="true" />
      </button>
    </div>
  );
}
