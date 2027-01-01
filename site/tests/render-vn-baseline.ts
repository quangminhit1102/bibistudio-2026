import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { vi } from "vitest";

export function renderVietnameseBaseline(element: ReactNode) {
  // The frozen HTML includes the current year in the footer.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-06-15T12:00:00Z") });
  try {
    return renderToStaticMarkup(element);
  } finally {
    vi.useRealTimers();
  }
}
