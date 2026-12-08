import { useRef, useState, type HTMLAttributes } from "react";

export function useHeroImage(previous: () => void, next: () => void) {
  const [hovered, setHovered] = useState(false);
  const [held, setHeld] = useState(false);
  const start = useRef<{ x: number; y: number } | null>(null);
  const imageProps: HTMLAttributes<HTMLDivElement> = {
    onPointerEnter: (event) => {
      if (event.pointerType !== "touch") setHovered(true);
    },
    onPointerLeave: (event) => {
      if (event.pointerType !== "touch") setHovered(false);
    },
    onTouchStart: (event) => {
      start.current = null;
      if (
        event.touches.length !== 1 ||
        (event.target as HTMLElement).closest("button, a, input, textarea, select")
      ) {
        setHeld(false);
        return;
      }
      const touch = event.touches[0];
      start.current = { x: touch.clientX, y: touch.clientY };
      setHeld(true);
    },
    onTouchEnd: (event) => {
      const origin = start.current;
      start.current = null;
      setHeld(false);
      const touch = event.changedTouches[0];
      if (!origin || !touch) return;
      const dx = touch.clientX - origin.x,
        dy = touch.clientY - origin.y;
      if (Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy) * 1.25) {
        if (dx < 0) next();
        else previous();
      }
    },
    onTouchCancel: () => {
      start.current = null;
      setHeld(false);
    },
    style: { touchAction: "pan-y pinch-zoom" },
  };
  return { imageProps, imagePaused: hovered || held };
}
