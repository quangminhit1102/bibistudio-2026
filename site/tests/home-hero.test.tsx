import { act, cleanup, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { I18nextProvider } from "react-i18next";
import { createLocaleCache } from "@/lib/i18n";
import HomePage from "@/platform/pages/home";
import { getAllProducts } from "@/data/catalogue";
import type { HomePageProps } from "@/platform/site-contract";
import type { ReactNode } from "react";
import { heroBlock, heroSlide, publicHomepage } from "../../tests/admin/helpers/hero-fixtures";
import BlankHome from "../../tests/fixtures/site-blank/pages/home";
import { staticHead } from "@/lib/seo";
import { translatorFor } from "@/lib/i18n";
const cache = createLocaleCache(),
  viI18n = await cache.get("vi"),
  enI18n = await cache.get("en");
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => null,
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => ({
      ok: true,
      json: async () => (url === "/api/public/homepage" ? publicHomepage([]) : []),
    })),
  );
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const page = (homepage?: HomePageProps["homepage"], locale = "vi") => (
  <I18nextProvider i18n={locale === "en" ? enI18n : viI18n}>
    <HomePage products={getAllProducts()} homepage={homepage} />
  </I18nextProvider>
);
it("empty, disabled, invalid and ineffective data produce exactly the same legacy markup with no wrapper", () => {
  const legacy = renderToStaticMarkup(page());
  for (const value of [
    publicHomepage([]),
    publicHomepage([heroBlock({ enabled: false })]),
    publicHomepage([heroBlock({ slides: [] })]),
    publicHomepage([heroBlock({ slides: [heroSlide({ active: false })] })]),
    publicHomepage([heroBlock({ slides: [heroSlide({ publishAt: "2099-01-01T00:00:00Z" })] })]),
  ])
    expect(renderToStaticMarkup(page(value))).toBe(legacy);
});
it("renders a registered hero with a single H1 and independent EN fallbacks; English control chrome remains outside VI content", () => {
  render(page(publicHomepage(), "en"));
  expect(screen.getByRole("heading", { level: 1, name: "English title" })).toBeTruthy();
  expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  expect(screen.getByText("Phụ đề").closest("[lang]")).toHaveAttribute("lang", "vi");
  expect(screen.getByRole("button", { name: "Next slide" }).closest('[lang="vi"]')).toBeNull();
  expect(screen.getByRole("link", { name: "Xem" })).toHaveAttribute("href", "/en/products?q=x#y");
  expect(screen.getByRole("link", { name: "Xem" })).toHaveAttribute("lang", "vi");
  expect(screen.getByRole("img", { name: "Ảnh" })).toHaveAttribute("title", "Image title");
});
it("trims meaningful Vietnamese fallbacks independently and scopes the fallback image language, never the controls", () => {
  render(
    page(
      publicHomepage([
        heroBlock({
          slides: [
            heroSlide({
              title: " Tiêu đề ",
              titleEn: " ",
              subtitle: " Phụ đề ",
              subtitleEn: " ",
              primaryText: " Xem ",
              primaryTextEn: " ",
            }),
            heroSlide({ id: "10000000-0000-4000-8000-000000000002" }),
          ],
        }),
      ]),
      "en",
    ),
  );
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Tiêu đề");
  expect(screen.getByText("Phụ đề").textContent).toBe("Phụ đề");
  expect(screen.getByRole("link", { name: "Xem" }).textContent).toBe("Xem");
  expect(screen.getByRole("img", { name: "Ảnh" }).closest('[lang="vi"]')).not.toBeNull();
  expect(screen.getByRole("button", { name: "Next slide" }).closest('[lang="vi"]')).toBeNull();
});
it("an active-to-empty API refresh restores the literal legacy subtree", async () => {
  const baseline = render(page());
  const expected = baseline.container.innerHTML;
  baseline.unmount();
  const view = render(page(publicHomepage()));
  expect(view.container.querySelector("[data-hero-block-id]")).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(60000));
  expect(view.container.querySelector("[data-hero-block-id]")).toBeNull();
  expect(view.container.innerHTML).toBe(expected);
});
it("keeps the live CMS hero through failed refreshes and replaces it only after a valid empty success", async () => {
  let mode = "network";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url !== "/api/public/homepage") return { ok: true, json: async () => [] };
      if (mode === "network") throw Error("offline");
      return {
        ok: mode !== "503",
        json: async () => (mode === "invalid" ? { blocks: [] } : publicHomepage([])),
      };
    }),
  );
  const view = render(page(publicHomepage()));
  for (mode of ["network", "503", "invalid"]) {
    await act(() => vi.advanceTimersByTimeAsync(60000));
    expect(view.container.querySelector("[data-hero-block-id]")).not.toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Tiêu đề" })).toBeInTheDocument();
  }
  mode = "empty";
  await act(() => vi.advanceTimersByTimeAsync(60000));
  expect(view.container.querySelector("[data-hero-block-id]")).toBeNull();
});
it("does not change head, canonical, alternates or readiness when translated slides are present, and the blank home needs no homepage prop", () => {
  const context = {
      locale: "en",
      translate: translatorFor(enI18n),
      defaultTranslate: translatorFor(viI18n),
    },
    before = staticHead(context, "/");
  const view = render(page(publicHomepage(), "en"));
  expect(staticHead(context, "/")).toEqual(before);
  view.rerender(page(publicHomepage([]), "en"));
  expect(staticHead(context, "/")).toEqual(before);
  expect(renderToStaticMarkup(<BlankHome products={[]} />)).toBe(
    '<main class="mx-auto max-w-3xl px-6 py-24"><h1 class="text-3xl">Northwind Studio</h1><p>0 sản phẩm</p></main>',
  );
});
