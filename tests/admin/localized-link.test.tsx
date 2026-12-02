import { createRef } from "react";
import { act, fireEvent, render } from "@testing-library/react";
import {
  createRootRoute,
  createRoute,
  createRouter,
  createMemoryHistory,
  RouterProvider,
  Outlet,
  Link,
} from "@tanstack/react-router";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LocalizedLink } from "@/components/localized-link";
import { createLocaleCache } from "@/lib/i18n";
import { localizedHref } from "@/lib/locale-path";
import { loadLocaleResources, site } from "@/platform/site";
import type { PublicDestination } from "@/lib/locale-path";

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

it("keeps Vietnamese real anchor HTML identical for every destination", async () => {
  const instance = await createLocaleCache().get(site.defaultLocale);
  const destinations: PublicDestination[] = [
    { to: "/" },
    { to: "/products" },
    { to: "/collections" },
    { to: "/blog" },
    { to: "/about" },
    { to: "/contact" },
    { to: "/products/$slug", params: { slug: "sample" } },
    { to: "/collections/$slug", params: { slug: "sample" } },
    { to: "/blog/$slug", params: { slug: "sample" } },
  ];
  const root = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => root,
    path: "/{-$locale}/about",
    component: () => (
      <I18nextProvider i18n={instance}>
        {destinations.map((destination) => (
          <div key={destination.to}>
            <Link
              {...destination}
              className="same"
              aria-label="same"
              activeOptions={{ exact: true }}
            >
              Same
            </Link>
            <LocalizedLink
              {...destination}
              className="same"
              aria-label="same"
              activeOptions={{ exact: true }}
            >
              Same
            </LocalizedLink>
          </div>
        ))}
      </I18nextProvider>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({ initialEntries: ["/about"] }),
  });
  await router.load();
  const view = render(<RouterProvider router={router} />);
  for (const pair of view.container.querySelectorAll("div")) {
    expect(pair.querySelectorAll("a")).toHaveLength(2);
    expect(pair.children[0].outerHTML).toBe(pair.children[1].outerHTML);
  }
});

it("forwards props/ref/search/hash with exactly one anchor and lets the router add its basepath", async () => {
  const messages = await loadLocaleResources(site.defaultLocale);
  const locale = site.locales.find((value) => value !== site.defaultLocale) ?? site.defaultLocale;
  const prefix = locale === site.defaultLocale ? "" : "/" + locale;
  const instance = await createLocaleCache(async () => messages).get(locale);
  const ref = createRef<HTMLAnchorElement>();
  const clicked = vi.fn();
  const exclusions = [
    "/admin",
    "/api-test",
    "/assets/a.js",
    "/catalogue/a.webp",
    "/journal/a.jpg",
    "/uploads/a.png",
    "/unknown",
    "/vi/products",
    "/en/admin",
    "https://example.test/a",
    "//example.test/a",
    "tel:+123",
    "mailto:a@example.test",
    "#section",
  ];
  const root = createRootRoute({
    component: () => (
      <I18nextProvider i18n={instance}>
        <Outlet />
      </I18nextProvider>
    ),
  });
  const page = createRoute({
    getParentRoute: () => root,
    path: "/{-$locale}/about",
    component: () => (
      <>
        <LocalizedLink
          to="/products/$slug"
          params={{ slug: "sample" }}
          search={{ q: "a b" }}
          hash="details"
          ref={ref}
          aria-label="sample"
          data-proof="kept"
          onClick={clicked}
          preload="intent"
          viewTransition
        >
          Product
        </LocalizedLink>
        <LocalizedLink to="/">Home</LocalizedLink>
        {exclusions.map((path) => (
          <a key={path} href={localizedHref(path, locale)}>
            {path}
          </a>
        ))}
      </>
    ),
  });
  const product = createRoute({
    getParentRoute: () => root,
    path: "/{-$locale}/products/$slug",
    component: () => null,
  });
  const home = createRoute({
    getParentRoute: () => root,
    path: "/{-$locale}",
    component: () => null,
  });
  const router = createRouter({
    routeTree: root.addChildren([page, product, home]),
    basepath: "/mount",
    history: createMemoryHistory({ initialEntries: ["/mount" + prefix + "/about"] }),
  });
  await router.load();
  const view = render(<RouterProvider router={router} />);
  const link = await view.findByRole("link", { name: "sample" });
  expect(link.getAttribute("href")).toBe("/mount" + prefix + "/products/sample?q=a+b#details");
  expect(link.getAttribute("data-proof")).toBe("kept");
  expect(ref.current).toBe(link);
  expect(view.container.querySelector("a a")).toBeNull();
  expect(view.container.querySelectorAll("a")).toHaveLength(2 + exclusions.length);
  for (const path of exclusions)
    expect(view.getByRole("link", { name: path }).getAttribute("href")).toBe(path);
  expect(view.getByRole("link", { name: "Home" }).getAttribute("href")).toBe(
    "/mount" + prefix + (prefix ? "" : "/"),
  );
  await act(async () => {
    fireEvent.click(link);
  });
  expect(clicked).toHaveBeenCalledOnce();
});

function invalidDestinations() {
  // @ts-expect-error Dynamic links require slug params.
  const missing = <LocalizedLink to="/products/$slug">Missing</LocalizedLink>;
  // @ts-expect-error Private paths are not public destinations.
  const privateLink = <LocalizedLink to="/admin">Admin</LocalizedLink>;
  const extra = (
    // @ts-expect-error Static links cannot accept a slug.
    <LocalizedLink to="/about" params={{ slug: "bad" }}>
      About
    </LocalizedLink>
  );
  void [missing, privateLink, extra];
}
void invalidDestinations;
