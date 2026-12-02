import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { render, renderHook, screen } from "@testing-library/react";
import { I18nextProvider, getI18n } from "react-i18next";
import {
  createMemoryHistory,
  RouterContextProvider,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { expect, it, vi } from "vitest";
import { createLocaleCache } from "@/lib/i18n";
import { useSiteTranslation } from "@/lib/use-site-translation";
import { loadLocaleResources, site } from "@/platform/site";
import { getRouter } from "@/router";
import { Route as Root } from "@/routes/__root";

vi.mock("@/platform/site", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/platform/site")>();
  return {
    ...original,
    localeResourceError: "Fixture resource failure",
    site: { ...original.site, locales: [...new Set([...original.site.locales, "en"])] },
  };
});

it("retains the original EN error and renders an untranslated fallback when both dictionaries fail", async () => {
  const original = new Error("original EN failure");
  const localeCache = createLocaleCache(async (locale) => {
    throw locale === "en" ? original : new Error("default dictionary failure");
  });
  const router = getRouter({
    localeCache,
    history: createMemoryHistory({ initialEntries: ["/en/about"] }),
  });
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await router.load();
    expect(router.state.matches[0].error).toBe(original);
    const ErrorComponent = Root.options.errorComponent as ComponentType<ErrorComponentProps>;
    render(
      <RouterContextProvider router={router}>
        {createElement(ErrorComponent, {
          error: original,
          reset() {},
          info: { componentStack: "" },
        })}
      </RouterContextProvider>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Fixture resource failure");
    expect(screen.queryByText("default dictionary failure")).not.toBeInTheDocument();
  } finally {
    errors.mockRestore();
  }
});

it.each([false, true])(
  "renders a Start-style root error after EN loading fails (default preloaded: %s)",
  async (preloaded) => {
    const base = await loadLocaleResources(site.defaultLocale);
    const load = vi.fn(async (locale: string) => {
      if (locale === "en") throw new Error("controlled EN resource failure");
      return { ...base, "error.title": "Default locale error" };
    });
    const localeCache = createLocaleCache(load);
    if (preloaded) await localeCache.get(site.defaultLocale);
    const router = getRouter({
      localeCache,
      history: createMemoryHistory({ initialEntries: ["/en/about"] }),
    });
    expect(router.options.context.initialI18n).toBeUndefined();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await router.load();
      const ErrorComponent = Root.options.errorComponent as ComponentType<ErrorComponentProps>;
      render(
        <RouterContextProvider router={router}>
          {createElement(ErrorComponent, {
            error: new Error("controlled EN resource failure"),
            reset() {},
            info: { componentStack: "" },
          })}
        </RouterContextProvider>,
      );
      expect(await screen.findByText("Default locale error")).toBeInTheDocument();
      expect(document.documentElement.lang).toBe(site.defaultLocale);
      expect(load.mock.calls.filter(([locale]) => locale === site.defaultLocale)).toHaveLength(1);
      expect(getI18n()).not.toBe(localeCache.read(site.defaultLocale));
    } finally {
      errors.mockRestore();
    }
  },
);

it("does not register a react-i18next global when independent locale caches initialize", async () => {
  const previous = getI18n();
  await createLocaleCache().get(site.defaultLocale);
  expect(getI18n()).toBe(previous);
});

it("rejects a missing provider instead of reading another tree's locale", async () => {
  await createLocaleCache().get(site.defaultLocale);
  expect(() => renderHook(() => useSiteTranslation())).toThrow(/I18nextProvider/);
});

it("renders isolated server providers without installing a process-global locale", async () => {
  const base = await loadLocaleResources(site.defaultLocale);
  const cache = createLocaleCache(async (locale) => ({ ...base, "nav.home": `${locale} home` }));
  const previous = getI18n();
  function Label() {
    const t = useSiteTranslation();
    return <p>{t("nav.home")}</p>;
  }
  for (const locale of [site.defaultLocale, "en", site.defaultLocale]) {
    const instance = await cache.get(locale);
    expect(
      renderToStaticMarkup(
        <I18nextProvider i18n={instance}>
          <Label />
        </I18nextProvider>,
      ),
    ).toBe(`<p>${locale} home</p>`);
  }
  expect(getI18n()).toBe(previous);
});

it("supplies the initialized router locale to a root error rendered before match context exists", async () => {
  const base = await loadLocaleResources(site.defaultLocale);
  const localeCache = createLocaleCache(async (locale) => ({
    ...base,
    "error.title": `${locale} error`,
  }));
  await localeCache.get(site.defaultLocale);
  await localeCache.get("en");
  const router = getRouter({
    localeCache,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const ErrorComponent = Root.options.errorComponent as ComponentType<ErrorComponentProps>;
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    render(
      <RouterContextProvider router={router}>
        {createElement(ErrorComponent, {
          error: new Error("controlled root error"),
          reset() {},
          info: { componentStack: "" },
        })}
      </RouterContextProvider>,
    );
    expect(screen.getByText(`${site.defaultLocale} error`)).toBeInTheDocument();
    expect(document.documentElement.lang).toBe(site.defaultLocale);
  } finally {
    errors.mockRestore();
  }
});
