import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  HeadContent,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { removeServerSeoTags, removeServerImagePreloads } from "@/lib/seo-handoff";
import { staticHead, SITE_URL } from "@/lib/seo";

const original = document.head.innerHTML;
it("retains image fetches through initial head handoff and removes owned preloads on navigation", () => {
  document.head.innerHTML =
    '<link data-seo="preload" rel="preload" as="image" imagesrcset="/a.avif 480w"><link id="font" rel="preload" as="font" href="/font.woff2">';
  removeServerSeoTags(document);
  expect(document.querySelectorAll('[data-seo="preload"]')).toHaveLength(1);
  removeServerImagePreloads(document);
  removeServerImagePreloads(document);
  expect(document.querySelectorAll('[data-seo="preload"]')).toHaveLength(0);
  expect(document.getElementById("font")).not.toBeNull();
  expect(() =>
    removeServerImagePreloads(document.implementation.createDocument(null, "root")),
  ).not.toThrow();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.head.innerHTML = original;
});

it("only removes marked head tags, is harmless twice, and tolerates an empty document", () => {
  document.head.innerHTML =
    '<title data-seo="ssr">Server</title><meta data-seo="ssr" name="description" content="old"><link data-seo="ssr" rel="canonical" href="https://old.test"><script data-seo="ssr" type="application/ld+json">{}</script><meta name="vendor" content="keep"><script id="vendor">/* keep */</script><style id="style">body{}</style><link id="font" rel="preload" href="/font.woff2" as="font">';
  const retained = [...document.head.querySelectorAll(':not([data-seo="ssr"])')];
  const body = document.createElement("div");
  body.dataset.seo = "ssr";
  document.body.append(body);
  removeServerSeoTags(document);
  removeServerSeoTags(document);
  expect(document.head.querySelectorAll('[data-seo="ssr"]')).toHaveLength(0);
  for (const node of retained) expect(node.isConnected).toBe(true);
  expect(body.isConnected).toBe(true);
  body.remove();
  expect(() =>
    removeServerSeoTags(document.implementation.createDocument(null, "root")),
  ).not.toThrow();
});

it("hands off to real HeadContent once and tracks navigation, history and a superseded slow loader", async () => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  document.head.innerHTML =
    '<title data-seo="ssr">Server</title><meta data-seo="ssr" name="description" content="old"><link data-seo="ssr" rel="canonical" href="https://old.test"><script data-seo="ssr" type="application/ld+json">{}</script><meta name="vendor" content="keep">';
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  const root = createRootRoute({
    component: () => (
      <>
        <HeadContent />
        <Outlet />
      </>
    ),
  });
  const products = createRoute({
    getParentRoute: () => root,
    path: "/products",
    head: () => staticHead("/products"),
  });
  const about = createRoute({
    getParentRoute: () => root,
    path: "/about",
    head: () => staticHead("/about"),
  });
  const slow = createRoute({
    getParentRoute: () => root,
    path: "/slow",
    loader: () => delayed,
    head: () => staticHead("/contact"),
  });
  const router = createRouter({
    routeTree: root.addChildren([products, about, slow]),
    history: createMemoryHistory({ initialEntries: ["/products"] }),
  });
  removeServerSeoTags(document);
  render(<RouterProvider router={router} />);
  const check = async (path: string, listing: boolean) =>
    waitFor(() => {
      expect(document.querySelectorAll("title")).toHaveLength(1);
      expect(document.querySelectorAll('meta[name="description"]')).toHaveLength(1);
      expect(document.querySelectorAll('link[rel="canonical"]')).toHaveLength(1);
      expect(document.querySelector('link[rel="canonical"]')).toHaveAttribute(
        "href",
        SITE_URL + path,
      );
      expect(document.querySelectorAll('[data-seo="ssr"]')).toHaveLength(0);
      const schemas = [...document.querySelectorAll('script[type="application/ld+json"]')].map(
        (node) => JSON.parse(node.textContent!),
      );
      expect(schemas.filter((schema) => schema["@type"] === "Organization")).toHaveLength(1);
      expect(schemas.filter((schema) => schema["@type"] === "CollectionPage")).toHaveLength(
        listing ? 1 : 0,
      );
      expect(document.querySelector('meta[name="vendor"]')).toHaveAttribute("content", "keep");
    });
  await check("/products", true);
  await act(() => router.navigate({ to: "/about" }));
  await check("/about", false);
  await act(() => router.history.back());
  await check("/products", true);
  await act(() => router.history.forward());
  await check("/about", false);
  let pending!: Promise<void>;
  act(() => {
    pending = router.navigate({ to: "/slow" });
  });
  await act(() => router.navigate({ to: "/products" }));
  await act(async () => {
    release();
    await pending;
  });
  await check("/products", true);
});
