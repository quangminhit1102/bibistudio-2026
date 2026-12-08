import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type HTMLAttributes,
} from "react";
import { prefersReducedMotion } from "@/components/brand/motion";
import type { HeroSettings } from "./types";
import { useHeroImage } from "./use-hero-image";

interface Selection {
  id: string | null;
  index: number;
  outgoing: string | null;
}
function selectedIndex(selection: Selection, ids: readonly string[]) {
  const index = selection.id === null ? -1 : ids.indexOf(selection.id);
  return index >= 0 ? index : Math.max(0, Math.min(selection.index, ids.length - 1));
}
function subscribeMotion(notify: () => void) {
  const query = window.matchMedia("(prefers-reduced-motion: reduce)");
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
}
export function useHeroSlider({
  slideIds,
  settings,
  onImpression,
}: {
  slideIds: readonly string[];
  settings: HeroSettings;
  onImpression?: (id: string) => void;
}) {
  const signature = JSON.stringify(slideIds),
    ids = useMemo<readonly string[]>(() => JSON.parse(signature), [signature]);
  const reduced = useSyncExternalStore(subscribeMotion, prefersReducedMotion, () => true),
    motion = !reduced,
    transitionMs = motion ? 350 : 0;
  const [selection, setSelection] = useState<Selection>(() => ({
    id: ids[0] ?? null,
    index: 0,
    outgoing: null,
  }));
  const [focused, setFocused] = useState(false),
    [userPaused, setUserPaused] = useState(false);
  const stage = useRef<HTMLElement | null>(null);
  const clearFocusPause = useCallback(() => setFocused(false), []);
  const index = selectedIndex(selection, ids),
    activeId = ids[index] ?? null,
    outgoingId =
      motion &&
      selection.outgoing !== activeId &&
      selection.outgoing &&
      ids.includes(selection.outgoing)
        ? selection.outgoing
        : null;
  useEffect(() => {
    const root = stage.current;
    if (!focused || !root) return;
    const active = root.ownerDocument.activeElement;
    if (active === root.ownerDocument.body) root.focus({ preventScroll: true });
    else if (!root.contains(active)) clearFocusPause();
  });
  const togglePause = useCallback(() => setUserPaused((current) => !current), []);
  useEffect(() => {
    setSelection((current) => {
      const index = selectedIndex(current, ids),
        id = ids[index] ?? null,
        outgoing =
          motion && current.outgoing !== id && current.outgoing && ids.includes(current.outgoing)
            ? current.outgoing
            : null;
      return current.id === id && current.index === index && current.outgoing === outgoing
        ? current
        : { id, index, outgoing };
    });
  }, [ids, motion]);
  const select = useCallback(
    (target: number, relative: boolean) => {
      if (!Number.isInteger(target) || !ids.length) return;
      setSelection((current) => {
        const before = selectedIndex(current, ids),
          index = relative ? (before + target + ids.length) % ids.length : target;
        if (index < 0 || index >= ids.length || index === before) return current;
        return { id: ids[index], index, outgoing: motion ? ids[before] : null };
      });
    },
    [ids, motion],
  );
  const activate = useCallback((index: number) => select(index, false), [select]),
    next = useCallback(() => select(1, true), [select]),
    previous = useCallback(() => select(-1, true), [select]);
  const { imageProps, imagePaused } = useHeroImage(previous, next);
  const paused = imagePaused || focused || reduced || userPaused;
  useEffect(() => {
    if (paused || !settings.autoplay || ids.length < 2) return;
    const timer = window.setInterval(next, settings.delayMs);
    return () => window.clearInterval(timer);
  }, [paused, settings.autoplay, settings.delayMs, ids.length, next, index]);
  const finishTransition = useCallback(
    () => setSelection((current) => (current.outgoing ? { ...current, outgoing: null } : current)),
    [],
  );
  useEffect(() => {
    if (!outgoingId) return;
    const timer = window.setTimeout(finishTransition, transitionMs);
    return () => window.clearTimeout(timer);
  }, [outgoingId, transitionMs, finishTransition]);
  const impression = useRef(onImpression);
  const lastImpression = useRef<string | null>(null);
  useEffect(() => {
    impression.current = onImpression;
  }, [onImpression]);
  useEffect(() => {
    if (lastImpression.current === activeId) return;
    lastImpression.current = activeId;
    if (activeId) impression.current?.(activeId);
  }, [activeId]);
  const stageProps: HTMLAttributes<HTMLElement> & {
    "data-hero-motion": HeroSettings["effect"] | "none";
  } = {
    tabIndex: 0,
    "data-hero-motion": motion ? settings.effect : "none",
    style: { "--hero-transition-ms": `${transitionMs}ms` } as CSSProperties,
    onFocusCapture: (event) => {
      stage.current = event.currentTarget;
      setFocused(true);
    },
    onBlurCapture: (event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) clearFocusPause();
    },
    onKeyDown: (event) => {
      const target = event.target as HTMLElement;
      if (
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        target.isContentEditable ||
        ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)
      )
        return;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        previous();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        next();
      }
    },
    onTransitionEnd: (event) => {
      if (event.target === event.currentTarget) finishTransition();
    },
  };
  return {
    index,
    activate,
    next,
    previous,
    paused,
    userPaused,
    togglePause,
    stageProps,
    imageProps,
    outgoingId,
    motion,
    transitionMs,
  };
}
