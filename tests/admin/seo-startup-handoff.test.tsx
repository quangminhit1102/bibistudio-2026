import { expect, it, vi } from "vitest";
import ReactDOM from "react-dom/client";
import type { ReactElement, ReactNode } from "react";
import { site } from "@/platform/site";
import { render as renderApp, waitFor } from "@testing-library/react";

vi.mock("@/platform/pages/about", () => ({ default: () => null }));

vi.mock("@/platform/site", async (original) => {
  const actual = await original<typeof import("@/platform/site")>();
  return {
    ...actual,
    site: { ...actual.site, fonts: [], locales: [...new Set([...actual.site.locales, "en"])] },
    loadLocaleResources: () => actual.loadLocaleResources(actual.site.defaultLocale),
  };
});

it("real CSR startup retains the server head until the client commits", async () => {
  vi.stubEnv("VITE_BIBI_CSR", "true");
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const previous = window.location.href;
  window.history.replaceState({}, "", "/en/about");
  const container = document.createElement("div");
  container.id = "root";
  document.body.append(container);
  const canonical = document.createElement("link");
  canonical.rel = "canonical";
  canonical.href = site.url + "/en/about";
  canonical.dataset.seo = "ssr";
  document.head.append(canonical);
  const render = vi.fn();
  const create = vi.spyOn(ReactDOM, "createRoot").mockReturnValue({ render, unmount: vi.fn() });
  let view: ReturnType<typeof renderApp> | undefined;
  try {
    await import("../../src/main");
    const strict = render.mock.calls[0][0] as ReactElement<{
      children: ReactElement<{ initialize: (current: () => boolean) => Promise<ReactNode> }>;
    }>;
    const app = await strict.props.children.props.initialize(() => true);
    expect(app).not.toBeNull();
    expect(canonical.isConnected).toBe(true);
    create.mockRestore();
    view = renderApp(app);
    await waitFor(() => {
      expect(document.head.querySelectorAll('link[rel="canonical"]')).toHaveLength(1);
      expect(document.head.querySelector('link[rel="canonical"]')?.getAttribute("href")).toBe(
        site.url + "/en/about",
      );
      expect(document.head.querySelector('[data-seo="ssr"]')).toBeNull();
    });
  } finally {
    create.mockRestore();
    view?.unmount();
    canonical.remove();
    container.remove();
    window.history.replaceState({}, "", previous);
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  }
});
