import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, render, waitFor, within } from "@testing-library/react";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { getRouter } from "@/router";
import { createLocaleCache } from "@/lib/i18n";
import { loadLocaleResources, site } from "@/platform/site";
import * as api from "@/lib/content-api";
import { resetTaxonomy } from "@/lib/catalogue-taxonomy";

vi.mock("@/platform/site", async (original) => {
  const actual = await original<typeof import("@/platform/site")>();
  return { ...actual, site: { ...actual.site, locales: ["vi", "en"] } };
});

beforeEach(() => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubEnv("VITE_BIBI_CSR", "true");
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.spyOn(api, "getPublicProductTypes").mockResolvedValue([]);
  vi.spyOn(api, "getPublicCollections").mockResolvedValue([]);
});
afterEach(() => {
  resetTaxonomy();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("maps article anchors from the active provider without stale links across locale changes and history", async () => {
  const content = JSON.stringify({
    format: "html-v1",
    html: '<h2>Nội dung</h2><p><a href="/about?ref=article#story">Giới thiệu</a><a href="/en/blog?page=2#list">Bài viết</a><a href="https://example.test/about" target="_blank">Ngoài trang</a></p>',
  });
  vi.spyOn(api, "findPublicPost").mockResolvedValue({
    status: "found",
    value: {
      slug: "link-fixture",
      title: "Bài thử liên kết",
      excerpt: "Tóm tắt",
      content,
      category_name: "Chuyện giấy",
      author_name: "Tác giả",
      publish_at: "2020-01-01T00:00:00Z",
      read_time: "3 phút đọc",
      cover_url: "",
      seo_title: "",
      seo_description: "",
    },
  });
  const base = await loadLocaleResources(site.defaultLocale);
  const cache = createLocaleCache(async () => base);
  const router = getRouter({
    localeCache: cache,
    history: createMemoryHistory({ initialEntries: ["/en/blog/link-fixture"] }),
  });
  await router.load();
  const view = render(<RouterProvider router={router} />);
  const body = () => within(view.container.querySelector(".article-body")!);
  expect(body().getByRole("link", { name: "Giới thiệu" })).toHaveAttribute(
    "href",
    "/en/about?ref=article#story",
  );
  expect(body().getByRole("link", { name: "Bài viết" })).toHaveAttribute(
    "href",
    "/en/blog?page=2#list",
  );
  expect(body().getByRole("link", { name: "Ngoài trang" })).toHaveAttribute(
    "href",
    "https://example.test/about",
  );
  const instance = cache.read("en");
  await act(async () => {
    await instance.changeLanguage("vi");
  });
  expect(body().getByRole("link", { name: "Giới thiệu" })).toHaveAttribute(
    "href",
    "/about?ref=article#story",
  );
  expect(body().getByRole("link", { name: "Bài viết" })).toHaveAttribute(
    "href",
    "/en/blog?page=2#list",
  );
  await act(async () => {
    await instance.changeLanguage("en");
  });
  expect(body().getByRole("link", { name: "Giới thiệu" })).toHaveAttribute(
    "href",
    "/en/about?ref=article#story",
  );
  await act(async () => {
    await router.navigate({ href: "/blog/link-fixture" });
  });
  await waitFor(() =>
    expect(body().getByRole("link", { name: "Giới thiệu" })).toHaveAttribute(
      "href",
      "/about?ref=article#story",
    ),
  );
  await act(async () => {
    router.history.back();
  });
  await waitFor(() =>
    expect(body().getByRole("link", { name: "Giới thiệu" })).toHaveAttribute(
      "href",
      "/en/about?ref=article#story",
    ),
  );
  expect(view.container.querySelector(".article-body h2")).toHaveTextContent("Nội dung");
});
