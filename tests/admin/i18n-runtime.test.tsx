import { memo, useState, type ReactNode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import { createLocaleCache, i18nFor, translatorFor } from "@/lib/i18n";
import { useSiteTranslation } from "@/lib/use-site-translation";
import { loadLocaleResources, site } from "@/platform/site";
import { LocaleStartup } from "@/components/locale-startup";
import { bootstrapLocale } from "@/lib/i18n";
import { createMemoryHistory } from "@tanstack/react-router";
import { getSeoSite } from "@/lib/seo";
import { LanguageSwitcher } from "@/components/language-switcher";

it("shows only configured language choices in both switcher variants", async () => {
  const resources = await loadLocaleResources(site.defaultLocale);
  const instance = await createLocaleCache().get(site.defaultLocale);
  for (const variant of ["header", "drawer"] as const) {
    const view = render(
      <I18nextProvider i18n={instance}>
        <LanguageSwitcher variant={variant} />
      </I18nextProvider>,
    );
    if (variant === "header") fireEvent.click(view.getByRole("button"));
    expect(Boolean(view.queryByText(resources["language.english"]))).toBe(
      site.locales.includes("en"),
    );
    expect(view.container.querySelector("a,[tabindex],[aria-disabled]")).toBeNull();
    view.unmount();
  }
});

describe("isolated locale runtime", () => {
  it("keeps separate router/head contexts and never binds a completed prefetch", async () => {
    const base = await loadLocaleResources("vi");
    const cache = createLocaleCache(async (locale) => ({
      ...base,
      "home.title": locale === "en" ? "English head" : base["home.title"],
      "about.title": locale === "en" ? "English about head" : base["about.title"],
    }));
    const viInstance = await cache.get("vi");
    const before = translatorFor(viInstance)("home.title");
    const en = await cache.get("en");
    expect(translatorFor(viInstance)("home.title")).toBe(before);
    const { getRouter } = await import("@/router");
    const get = vi.spyOn(cache, "get");
    const routers = [viInstance, en].map((initialI18n) =>
      getRouter({
        history: createMemoryHistory({
          initialEntries: [
            initialI18n.language === "en" && site.locales.includes("en") ? "/en/about" : "/about",
          ],
        }),
        localeCache: cache,
        initialI18n,
      }),
    );
    await Promise.all(routers.map((router) => router.load()));
    expect(get).toHaveBeenCalledWith(site.defaultLocale);
    expect(i18nFor(routers[0].state.matches.at(-1)!.context)).toBe(viInstance);
    expect(i18nFor(routers[1].state.matches.at(-1)!.context)).toBe(
      site.locales.includes("en") ? en : viInstance,
    );
    expect(
      getSeoSite({
        locale: "en",
        translate: translatorFor(en),
        defaultTranslate: translatorFor(viInstance),
      }).staticPages["/"].title,
    ).toBe("English head");
    expect(
      getSeoSite({
        locale: viInstance.language,
        translate: translatorFor(viInstance),
        defaultTranslate: translatorFor(viInstance),
      }).staticPages["/"].title,
    ).toBe(base["home.title"]);
    expect(translatorFor(viInstance)("home.title")).toBe(before);
    expect(
      routers.map((router) => router.state.matches.at(-1)?.meta?.find((tag) => tag?.title)?.title),
    ).toEqual([
      base["about.title"],
      site.locales.includes("en") ? "English about head" : base["about.title"],
    ]);
    const unbootstrapped = getRouter({
      history: createMemoryHistory({ initialEntries: ["/about"] }),
      localeCache: cache,
    });
    await unbootstrapped.load();
    expect(unbootstrapped.state.matches.at(-1)?.context.locale).toBe(site.defaultLocale);
  });
  it("selects only configured public locale URLs, not admin/invalid routes", () => {
    expect(bootstrapLocale("/vi/about")).toBe("vi");
    expect(bootstrapLocale("/en/admin")).toBe("vi");
    expect(bootstrapLocale("/en/api-test")).toBe("vi");
    expect(bootstrapLocale("/xx/about")).toBe("vi");
    expect(bootstrapLocale("/en/about/extra")).toBe("vi");
    expect(bootstrapLocale("/en/about")).toBe(
      site.locales.includes("en") ? "en" : site.defaultLocale,
    );
    expect(bootstrapLocale("/mount/en/products/item", "/mount/")).toBe(
      site.locales.includes("en") ? "en" : site.defaultLocale,
    );
  });
  it("shows a retryable resource boundary and ignores a superseded initialization", async () => {
    const base = await loadLocaleResources("vi");
    const load = vi.fn(async () => base).mockRejectedValueOnce(new Error("resource offline"));
    const cache = createLocaleCache(load);
    const initialize = async () => <p>{translatorFor(await cache.get("vi"))("nav.home")}</p>;
    const view = render(<LocaleStartup initialize={initialize} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("resource offline");
    fireEvent.click(screen.getByRole("button"));
    expect(await screen.findByText("Trang chủ")).toBeInTheDocument();
    view.unmount();
    let finish!: () => void;
    const slow = () =>
      new Promise<ReactNode>((resolve) => {
        finish = () => {
          resolve(<p>STALE</p>);
        };
      });
    const stale = render(<LocaleStartup initialize={slow} />);
    stale.rerender(<LocaleStartup initialize={async () => <p>Current</p>} />);
    await screen.findByText("Current");
    await act(async () => finish());
    expect(screen.getByText("Current")).toBeInTheDocument();
    expect(screen.queryByText("STALE")).not.toBeInTheDocument();
  });
  it("initializes only the requested effective dictionary and deduplicates in-flight loads", async () => {
    const load = vi.fn(async (locale: string) => {
      const base = await loadLocaleResources("vi");
      return locale === "en" ? { ...base, "nav.home": "Home" } : base;
    });
    const cache = createLocaleCache(load);
    expect(() => cache.read("vi")).toThrow("not initialized");
    const first = cache.get("vi");
    expect(cache.get("vi")).toBe(first);
    const instance = await first;
    expect(cache.read("vi")).toBe(instance);
    expect(load.mock.calls).toEqual([["vi"]]);
    expect(instance.languages).toEqual(["vi"]);
    expect(translatorFor(instance)("nav.home")).toBe("Trang chủ");
    const en = await cache.get("en");
    expect(cache.read("en")).toBe(en);
    expect(cache.read("vi")).toBe(instance);
    expect(translatorFor(en)("nav.home")).toBe("Home");
    expect(translatorFor(en)("nav.contact")).toBe(translatorFor(instance)("nav.contact"));
    expect(instance.language).toBe("vi");
  });

  it("rejects failed resource loads and permits an explicit retry", async () => {
    const load = vi.fn(loadLocaleResources).mockRejectedValueOnce(new Error("resource offline"));
    const cache = createLocaleCache(load);
    await expect(cache.get("vi")).rejects.toThrow("resource offline");
    expect(() => cache.read("vi")).toThrow("not initialized");
    expect(translatorFor(await cache.get("vi"))("nav.home")).toBe("Trang chủ");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it.each(["/about", "/en/about", "/en/admin", "/unknown"])(
    "warms a cold Start hydration registry before heads and providers at %s",
    async (path) => {
      const { getRouter } = await import("@/router");
      const load = vi.fn(loadLocaleResources);
      const localeCache = createLocaleCache(load);
      const router = getRouter({
        history: createMemoryHistory({ initialEntries: [path] }),
        localeCache,
      });
      const locale = bootstrapLocale(path);
      expect(() => i18nFor({ locale, localeCache })).toThrow("not initialized");
      await router.options.hydrate?.(undefined);
      expect(i18nFor({ locale, localeCache }).language).toBe(locale);
      expect(load.mock.calls).toEqual([[locale]]);
    },
  );

  it.each(["/about", "/en/about", "/en/about/x", "/en/admin", "/unknown"])(
    "transports locale names and warms the isolated client registry at %s",
    async (path) => {
      const { getRouter } = await import("@/router");
      const history = () => createMemoryHistory({ initialEntries: [path] });
      const server = getRouter({ history: history() });
      await server.load();
      const data = await server.options.dehydrate!();
      const metadataLocales = site.locales.includes("en") && path.startsWith("/en/") ? ["en"] : [];
      expect(data).toEqual({
        locales: [...new Set([bootstrapLocale(path), ...metadataLocales])],
      });
      const client = getRouter({ history: history() });
      await client.options.hydrate!(JSON.parse(JSON.stringify(data)));
      for (const locale of data.locales) {
        expect(client.options.context.localeCache.read(locale).language).toBe(locale);
      }
    },
  );

  it("rejects failed hydration warmup and permits retry without caching failure", async () => {
    const { getRouter } = await import("@/router");
    const load = vi.fn(loadLocaleResources).mockRejectedValueOnce(new Error("resource offline"));
    const localeCache = createLocaleCache(load);
    const router = getRouter({
      history: createMemoryHistory({ initialEntries: ["/about"] }),
      localeCache,
    });
    await expect(router.options.hydrate!({ locales: [site.defaultLocale] })).rejects.toThrow(
      "resource offline",
    );
    expect(() => localeCache.read(site.defaultLocale)).toThrow("not initialized");
    await router.options.hydrate!({ locales: [site.defaultLocale] });
    expect(localeCache.read(site.defaultLocale).language).toBe(site.defaultLocale);
  });

  it("updates memoized descendants without remounting state and isolates sibling providers", async () => {
    const cache = createLocaleCache(async (locale) => {
      const base = await loadLocaleResources("vi");
      return locale === "en" ? { ...base, "nav.home": "Home" } : base;
    });
    const viInstance = await cache.get("vi");
    const en = await cache.get("en");
    const Label = memo(function Label() {
      const t = useSiteTranslation();
      const [count, setCount] = useState(0);
      return (
        <button onClick={() => setCount(count + 1)}>
          {t("nav.home")} {count}
        </button>
      );
    });
    const view = (active: typeof en) => (
      <>
        <I18nextProvider i18n={active}>
          <Label />
        </I18nextProvider>
        <I18nextProvider i18n={viInstance}>
          <Label />
        </I18nextProvider>
      </>
    );
    const { rerender } = render(view(viInstance));
    fireEvent.click(screen.getAllByRole("button")[0]);
    rerender(view(en));
    expect(screen.getByText("Home 1")).toBeInTheDocument();
    expect(screen.getByText("Trang chủ 0")).toBeInTheDocument();
  });

  it("preserves fill semantics through i18next", async () => {
    const base = await loadLocaleResources("vi");
    const instance = await createLocaleCache(async () => ({
      ...base,
      "gallery.image": "{count}/{count} {unknown} {name}",
    })).get("vi");
    expect(
      translatorFor(instance)("gallery.image", { count: 0, name: "<b>{brand}</b>", brand: "X" }),
    ).toBe("0/0 {unknown} <b>{brand}</b>");
    const Label = () => {
      const t = useSiteTranslation();
      return <p>{t("gallery.image", { count: 0, name: "<b>{brand}</b>", brand: "X" })}</p>;
    };
    const { container } = render(
      <I18nextProvider i18n={instance}>
        <Label />
      </I18nextProvider>,
    );
    expect(container.querySelector("b")).toBeNull();
    expect(container.textContent).toBe("0/0 {unknown} <b>{brand}</b>");
  });
});
