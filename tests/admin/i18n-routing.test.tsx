import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { createMemoryHistory, RouterContextProvider, RouterProvider } from "@tanstack/react-router";
import { I18nextProvider } from "react-i18next";
import { LanguageSwitcher } from "@/components/language-switcher";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as contentApi from "@/lib/content-api";
import { getRouter } from "@/router";
import { bootstrapLocale, createLocaleCache, seoContextFor } from "@/lib/i18n";
import { loadLocaleResources, site } from "@/platform/site";
import { taxonomy } from "@/lib/catalogue-taxonomy";
import { getAllProducts } from "@/data/catalogue";
import { getAllBlogPosts } from "@/data/blog";
import { localizedHref } from "@/lib/locale-path";
import { Route as Root } from "@/routes/__root";
import { mainRootHead } from "../fixtures/main-root-head";
import { fromJSON, toJSONAsync } from "seroval";
import { Route as Public } from "@/routes/{-$locale}";

vi.mock("@/lib/content-api", async (original) => ({
  ...(await original<typeof import("@/lib/content-api")>()),
  getPublicProducts: async () => null,
  getPublicPosts: async () => null,
  getPublicCollections: async () => null,
  getPublicProductTypes: async () => null,
  findPublicProduct: async () => ({ status: "unavailable" }),
  findPublicPost: async () => ({ status: "unavailable" }),
}));

const messages = await loadLocaleResources(site.defaultLocale);
beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});
const cache = () =>
  createLocaleCache(async (locale) => ({ ...messages, "nav.home": `${locale} home` }));
const routerAt = (path: string, localeCache = cache()) =>
  getRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    localeCache,
  });
const paths = [
  "/",
  "/products",
  "/products/sample",
  "/collections",
  "/collections/sample",
  "/blog",
  "/blog/sample",
  "/about",
  "/contact",
];

describe("optional public locale routing", () => {
  it.runIf(site.locales.includes("en"))(
    "switches locales without reserializing repeated or encoded query parameters",
    async () => {
      const suffix = "?a=1&a=2&slash=%2f&space=a+b&empty=&bare#story%2Fpart";
      const router = routerAt("/about" + suffix);
      await router.load();
      const instance = await router.options.context.localeCache.get(site.defaultLocale);
      const view = render(
        <RouterContextProvider router={router}>
          <I18nextProvider i18n={instance}>
            <LanguageSwitcher />
          </I18nextProvider>
        </RouterContextProvider>,
      );
      const choose = async (label: string, locale: string) => {
        fireEvent.click(view.getByRole("button", { name: messages["language.change"] }));
        fireEvent.click(view.getByRole("option", { name: label }));
        await waitFor(() => expect(router.state.matches.at(-1)?.context.locale).toBe(locale));
        view.rerender(
          <RouterContextProvider router={router}>
            <I18nextProvider i18n={router.options.context.localeCache.read(locale)}>
              <LanguageSwitcher />
            </I18nextProvider>
          </RouterContextProvider>,
        );
      };
      await choose(messages["language.english"], "en");
      expect(router.history.location.href).toBe("/en/about" + suffix);
      await choose(messages["language.vietnamese"], "vi");
      expect(router.history.location.href).toBe("/about" + suffix);
      await act(async () => {
        router.history.back();
        await router.load();
      });
      await waitFor(() => expect(router.state.matches.at(-1)?.context.locale).toBe("en"));
      expect(router.history.location.href).toBe("/en/about" + suffix);
    },
  );
  it.each(["/about", "/en/about", "/admin/login", "/unknown"])(
    "serializes beforeLoad contexts for Start hydration at %s",
    async (path) => {
      const router = routerAt(path);
      const rootContext = await Root.options.beforeLoad!({
        context: router.options.context,
        location: { pathname: path },
      } as never);
      const contexts = [rootContext];
      if (path === "/about" || (path === "/en/about" && site.locales.includes("en"))) {
        contexts.push(
          await Public.options.beforeLoad!({
            context: router.options.context,
            params: { locale: path === "/en/about" ? "en" : undefined },
          } as never),
        );
      }
      const restored = fromJSON(await toJSONAsync(contexts));
      expect(restored).toEqual(contexts);
      expect(contexts[0]).toEqual({ locale: bootstrapLocale(path), seoPath: path });
      for (const context of contexts) {
        expect(context).not.toHaveProperty("i18n");
      }
    },
  );
  it.runIf(site.locales.includes("en"))(
    "keeps prefixed nested-miss heads noindex even when their fallback locale is VI",
    async () => {
      const router = routerAt("/en/about/x");
      await router.load();
      expect(router.state.matches.flatMap((match) => match.meta ?? [])).toContainEqual({
        name: "robots",
        content: "noindex, follow",
      });
    },
  );
  it.each([
    ["/about/x", true],
    ["/admin/nope", true],
    ["/unknown", false],
    ["/foo/bar", false],
    ["/vi", false],
    ["/vi/about", false],
    ["/fr/about", false],
    ["/vi/products/sample", false],
  ] as const)("keeps main's complete root head for %s", async (path, mainHasNonRootMatch) => {
    const previous = window.location.href;
    window.history.replaceState({}, "", path);
    try {
      const router = routerAt(path);
      await router.load();
      const ctx = seoContextFor({
        locale: site.defaultLocale,
        localeCache: router.options.context.localeCache,
      });
      const expected = mainRootHead(ctx, {
        matches: mainHasNonRootMatch ? [{ _notFound: true }, {}] : [{ _notFound: true }],
      });
      const actual = await Root.options.head!({
        matches: router.state.matches,
        match: router.state.matches[0],
      } as never);
      expect(
        actual,
        JSON.stringify(router.state.matches.map((match) => [match.routeId, match.status])),
      ).toEqual(expected);
    } finally {
      window.history.replaceState({}, "", previous);
    }
  });
  it.each(["/vi/about", "/fr/about", "/vi/products/sample"])(
    "keeps main's root 404 head after in-app navigation to %s",
    async (path) => {
      const previous = window.location.href;
      const router = routerAt("/about");
      await router.load();
      const view = render(<RouterProvider router={router} />);
      try {
        window.history.replaceState({}, "", path);
        await act(async () => {
          await router.navigate({ href: path });
        });
        const ctx = seoContextFor({
          locale: site.defaultLocale,
          localeCache: router.options.context.localeCache,
        });
        const actual = await Root.options.head!({
          matches: router.state.matches,
          match: router.state.matches[0],
        } as never);
        expect(actual).toEqual(mainRootHead(ctx, { matches: [{ _notFound: true }] }));
      } finally {
        view.unmount();
        window.history.replaceState({}, "", previous);
      }
    },
  );
  it.runIf(site.locales.includes("en"))(
    "root locale input is already app-relative even if the mount is /en",
    async () => {
      vi.stubEnv("VITE_ROUTER_BASEPATH", "/en");
      try {
        const result = await Root.options.beforeLoad!({
          context: { localeCache: cache() },
          location: { pathname: "/en/about" },
        } as never);
        expect(result).toEqual({ locale: "en", seoPath: "/en/about" });
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );
  it("keeps root-404 canonical metadata when the optional parent also matches", async () => {
    const previous = window.location.href;
    window.history.replaceState({}, "", "/unknown");
    try {
      const router = routerAt("/unknown");
      await router.load();
      expect(router.state.matches[0].links?.find((link) => link?.rel === "canonical")?.href).toBe(
        site.url + "/unknown",
      );
    } finally {
      window.history.replaceState({}, "", previous);
    }
  });
  it.each(paths)("matches %s without changing Vietnamese URLs", async (path) => {
    const router = routerAt(path);
    await router.load();
    expect(router.state.location.pathname).toBe(path);
    expect(router.state.matches.at(-1)?.routeId).toContain("/{-$locale}/");
    expect(router.state.matches.at(-1)?.context.locale).toBe(site.defaultLocale);
    expect(router.state.matches.at(-1)?.context.locale).toBe(site.defaultLocale);
  });

  it.each(paths)("matches or rejects EN %s according to site configuration", async (path) => {
    const router = routerAt("/en" + (path === "/" ? "" : path));
    await router.load();
    if (!site.locales.includes("en") || site.defaultLocale === "en") {
      expect(
        router.state.matches.some((match) => match._notFound || match.status === "notFound"),
      ).toBe(true);
    } else {
      expect(router.state.matches.at(-1)?.routeId).toContain("/{-$locale}/");
      expect(router.state.matches.at(-1)?.context.locale).toBe("en");
      expect(router.state.matches.at(-1)?.context.locale).toBe("en");
    }
  });

  it.each([
    "/en/admin",
    "/en/admin/login",
    "/en/api-test",
    "/vi/about",
    "/xx/about",
    "/en/en/about",
    "/%65n/about",
    "/e%6e/about",
  ])("404s %s without matching private routes", async (path) => {
    const router = routerAt(path);
    await router.load();
    expect(
      router.state.matches.some((match) => match._notFound || match.status === "notFound"),
    ).toBe(true);
    expect(
      router.state.matches.some(
        (match) => match.routeId.startsWith("/admin") || match.routeId === "/api-test",
      ),
    ).toBe(false);
    const view = render(<RouterProvider router={router} />);
    expect(await view.findByText("404")).toBeTruthy();
    expect(view.container.querySelector('form input[type="password"]')).toBeNull();
  });

  it("retains type-first dispatch and leaves unprefixed diagnostics outside the locale branch", async () => {
    const type = taxonomy().productTypes[0];
    if (type) {
      const router = routerAt("/products/" + type.slug);
      await router.load();
      expect(router.state.matches.at(-1)?.loaderData).toMatchObject({
        kind: "type",
        typeId: type.id,
      });
    }
    const router = routerAt("/api-test");
    await router.load();
    expect(router.state.matches.at(-1)?.routeId).toBe("/api-test");
    expect(router.state.matches.at(-1)?.params).not.toHaveProperty("locale");
  });

  it.runIf(site.locales.includes("en"))(
    "keeps rendered header/footer/cards/breadcrumb/related/next/search and fallback links in EN",
    async () => {
      const products = getAllProducts();
      const collection = taxonomy().collections[0];
      const post = getAllBlogPosts()[0];
      const pages = [
        "/",
        "/products",
        "/collections",
        "/blog",
        "/about",
        "/contact",
        "/products/missing",
        "/collections/missing",
        "/blog/missing",
      ];
      if (products[0]) pages.push("/products/" + products[0].slug);
      if (collection) pages.push("/collections/" + collection.slug);
      if (post) pages.push("/blog/" + post.slug);
      const audit = (container: HTMLElement) => {
        for (const anchor of container.querySelectorAll("a")) {
          const href = anchor.getAttribute("href") ?? "";
          expect(href, href).toBe(localizedHref(href, "en"));
        }
      };
      for (const page of pages) {
        const router = routerAt("/en" + (page === "/" ? "" : page));
        await router.load();
        const view = render(<RouterProvider router={router} />);
        await waitFor(() => expect(view.container.querySelectorAll("a").length).toBeGreaterThan(0));
        audit(view.container);
        const menu = view.container.querySelector("header nav li");
        if (menu) {
          fireEvent.mouseEnter(menu);
          audit(view.container);
        }
        const search = view.queryAllByRole("button", { name: messages["search.open"] })[0];
        if (search && products[0]) {
          fireEvent.click(search);
          fireEvent.change(view.getByRole("textbox", { name: messages["search.keyword"] }), {
            target: { value: products[0].name.vi },
          });
          expect(
            view.container.querySelector('a[href="/en/products/' + products[0].slug + '"]'),
          ).toBeTruthy();
          audit(view.container);
          fireEvent.click(view.getByRole("button", { name: messages["search.close"] }));
        }
        view.unmount();
      }
    },
  );

  it.runIf(site.locales.includes("en"))(
    "prefetch and an aborted late EN load cannot change the committed provider",
    async () => {
      vi.stubGlobal(
        "IntersectionObserver",
        class {
          observe() {}
          unobserve() {}
          disconnect() {}
        },
      );
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const localeCache = createLocaleCache(async (locale) => {
        if (locale === "en") await held;
        return { ...messages, "nav.home": `${locale} home` };
      });
      const router = routerAt("/about", localeCache);
      await router.load();
      const view = render(<RouterProvider router={router} />);
      const committedHome = () =>
        view.getAllByRole("link", { name: `${site.defaultLocale} home`, exact: true });
      await waitFor(() => expect(committedHome().length).toBeGreaterThan(0));
      let preload!: Promise<unknown>;
      let pending!: Promise<unknown>;
      await act(async () => {
        preload = router.preloadRoute({ to: "/{-$locale}/contact", params: { locale: "en" } });
      });
      expect(committedHome().length).toBeGreaterThan(0);
      await act(async () => {
        pending = router.navigate({ to: "/{-$locale}/contact", params: { locale: "en" } });
      });
      expect(committedHome().length).toBeGreaterThan(0);
      expect(document.documentElement.lang).toBe(site.defaultLocale);
      await act(async () => {
        await router.navigate({ to: "/{-$locale}/about", params: { locale: undefined } });
      });
      await act(async () => {
        release();
        await Promise.all([pending, preload]);
      });
      expect(router.state.location.pathname).toBe("/about");
      expect(document.documentElement.lang).toBe(site.defaultLocale);
      expect(committedHome().length).toBeGreaterThan(0);
      expect(view.container.querySelector('a[href="/en/contact"]')).toBeNull();
      vi.unstubAllGlobals();
    },
  );

  it.runIf(site.locales.includes("en"))(
    "root loader-error fallback keeps its translated EN home href",
    async () => {
      vi.spyOn(contentApi, "getPublicProducts").mockRejectedValueOnce(
        new Error("held content failure"),
      );
      vi.spyOn(console, "error").mockImplementation(() => {});
      const router = routerAt("/en/products");
      await router.load();
      const view = render(<RouterProvider router={router} />);
      expect(await view.findByText(messages["error.title"])).toBeTruthy();
      expect(view.getByRole("link", { name: messages["goHome"] }).getAttribute("href")).toBe("/en");
      expect(document.documentElement.lang).toBe("en");
    },
  );

  it.runIf(site.locales.includes("en"))(
    "isolates routers and supports committed EN → VN → Back/Forward",
    async () => {
      const first = routerAt("/en/about");
      const second = routerAt("/about");
      await Promise.all([first.load(), second.load()]);
      expect(first.state.matches.at(-1)?.context.locale).toBe("en");
      expect(second.state.matches.at(-1)?.context.locale).toBe(site.defaultLocale);
      const view = render(<RouterProvider router={first} />);
      await waitFor(() => expect(document.documentElement.lang).toBe("en"));
      await act(async () => {
        await first.navigate({ to: "/{-$locale}/about", params: { locale: undefined } });
      });
      await waitFor(() => expect(document.documentElement.lang).toBe(site.defaultLocale));
      await act(async () => {
        first.history.back();
      });
      await waitFor(() => expect(document.documentElement.lang).toBe("en"));
      await act(async () => {
        first.history.forward();
      });
      await waitFor(() => expect(document.documentElement.lang).toBe(site.defaultLocale));
      expect(second.state.matches.at(-1)?.context.locale).toBe(site.defaultLocale);
      expect(view.container.querySelector("a a")).toBeNull();
    },
  );
});
