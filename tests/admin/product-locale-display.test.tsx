import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, waitFor, within } from "@testing-library/react";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { getRouter } from "@/router";
import { createLocaleCache } from "@/lib/i18n";
import { loadLocaleResources, site } from "@/platform/site";
import * as api from "@/lib/content-api";
import { resetTaxonomy } from "@/lib/catalogue-taxonomy";
import { getAllProducts } from "@/data/catalogue";

vi.mock("@/platform/site", async (original) => {
  const actual = await original<typeof import("@/platform/site")>();
  return { ...actual, site: { ...actual.site, locales: ["vi", "en", "fr"] } };
});

const raw: api.PublicProductShape = {
  slug: "locale-paper",
  name: { vi: "Tên giấy thử", en: "Test paper name" },
  description: { vi: "Mô tả giấy thử", en: "Test paper description" },
  short_description: null,
  short_description_en: null,
  product_type: "paper-kind",
  collection: "paper-family",
  price: 0,
  compare_at: 0,
  images: ["/catalogue/test-paper.webp"],
  image_alt: { vi: "Ảnh giấy thử", en: "Test paper photograph" },
  dimensions: "A5",
  pages: "48",
  material: { vi: "Giấy thử", en: "Test paper material" },
  format: { vi: "Kẻ dòng", en: "Lined" },
  occasion: null,
  featured: true,
  sort_order: 1,
  seo_title: "",
  seo_description: "",
  seo_title_en: "",
  seo_description_en: "",
};
const base = await loadLocaleResources(site.defaultLocale);
const cache = createLocaleCache(async () => base);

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
  vi.spyOn(api, "getPublicProducts").mockResolvedValue([raw]);
  vi.spyOn(api, "findPublicProduct").mockResolvedValue({ status: "found", value: raw });
});
afterEach(() => {
  resetTaxonomy();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function open(path: string) {
  const router = getRouter({
    localeCache: cache,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  const view = render(<RouterProvider router={router} />);
  return { router, view, main: () => within(view.container.querySelector("main")!) };
}

it("renders API product names and image alternatives in the EN list", async () => {
  const { main } = await open("/en/products");
  await waitFor(() => expect(main().getByText("Test paper name")).toBeInTheDocument());
  expect(main().getByAltText("Test paper photograph")).toBeInTheDocument();
  expect(main().getByRole("link", { name: "Test paper name — paper-kind" })).toHaveAttribute(
    "href",
    "/en/products/locale-paper",
  );
});

it("updates detail, gallery, breadcrumb and inquiry names on VI/EN navigation", async () => {
  const { router, main, view } = await open("/en/products/locale-paper");
  const english = async () => {
    await waitFor(() =>
      expect(main().getByRole("heading", { level: 1 })).toHaveTextContent("Test paper name"),
    );
    expect(main().getByText("Test paper description")).toBeInTheDocument();
    expect(main().getAllByAltText("Test paper photograph").length).toBeGreaterThan(0);
    expect(main().getByRole("navigation", { name: "Breadcrumb" })).toHaveTextContent(
      "Test paper name",
    );
    expect(view.container.querySelector("[data-product-bar]")).toHaveTextContent("Test paper name");
  };
  await english();
  await act(async () => {
    await router.navigate({ href: "/products/locale-paper" });
  });
  await waitFor(() =>
    expect(main().getByRole("heading", { level: 1 })).toHaveTextContent("Tên giấy thử"),
  );
  expect(main().getByText("Mô tả giấy thử")).toBeInTheDocument();
  expect(main().getAllByAltText("Tên giấy thử").length).toBeGreaterThan(0);
  await act(async () => {
    await router.navigate({ href: "/en/products/locale-paper" });
  });
  await english();
});

it("keeps EN name and uses it for a blank EN alt, with independent VI description fallback", async () => {
  vi.mocked(api.findPublicProduct).mockResolvedValue({
    status: "found",
    value: {
      ...raw,
      description: { vi: "Mô tả giấy thử", en: " \n" },
      image_alt: { vi: "Ảnh giấy thử", en: "" },
    },
  });
  const { main, router } = await open("/en/products/locale-paper");
  await waitFor(() =>
    expect(main().getByRole("heading", { level: 1 })).toHaveTextContent("Test paper name"),
  );
  expect(main().getByText("Mô tả giấy thử")).toBeInTheDocument();
  expect(main().getAllByAltText("Test paper name").length).toBeGreaterThan(0);
  await act(async () => {
    await router.navigate({ href: "/products/locale-paper" });
  });
  await waitFor(() => expect(main().getAllByAltText("Tên giấy thử").length).toBeGreaterThan(0));
});
it("uses the EN name for a live gallery with no image alternative, preserving VI", async () => {
  vi.mocked(api.findPublicProduct).mockResolvedValue({
    status: "found",
    value: { ...raw, image_alt: { vi: "", en: "" } },
  });
  const { main, router } = await open("/en/products/locale-paper");
  expect(main().getAllByAltText("Test paper name").length).toBeGreaterThan(0);
  await act(async () => {
    await router.navigate({ href: "/products/locale-paper" });
  });
  await waitFor(() => expect(main().getAllByAltText("Tên giấy thử").length).toBeGreaterThan(0));
});
it("sorts English by displayed names and keeps Vietnamese name ordering", async () => {
  vi.mocked(api.getPublicProducts).mockResolvedValue([
    { ...raw, slug: "first", name: { vi: "A giấy", en: "Zulu paper" } },
    { ...raw, slug: "second", name: { vi: "Z giấy", en: "Alpha paper" } },
  ]);
  const { main, router } = await open("/en/products");
  fireEvent.click(
    main().getByRole("button", { name: String(cache.read("en").t("products.sortName")) }),
  );
  const cards = () => main().getAllByRole("link", { name: / — paper-kind$/ });
  expect(cards().map((card) => card.getAttribute("href"))).toEqual([
    "/en/products/second",
    "/en/products/first",
  ]);
  await act(async () => {
    await router.navigate({ href: "/products" });
  });
  fireEvent.click(
    main().getByRole("button", { name: String(cache.read("vi").t("products.sortName")) }),
  );
  expect(cards().map((card) => card.getAttribute("href"))).toEqual([
    "/products/first",
    "/products/second",
  ]);
});

it("renders cold bundled fallback in EN when the API is unavailable", async () => {
  vi.mocked(api.getPublicProducts).mockResolvedValue(null);
  vi.mocked(api.findPublicProduct).mockResolvedValue({ status: "unavailable" });
  const bundled = getAllProducts()[0];
  const { main } = await open("/en/products/" + bundled.slug);
  await waitFor(() =>
    expect(main().getByRole("heading", { level: 1 })).toHaveTextContent(bundled.name.en),
  );
});

it("does not resurrect bundled content when API returns missing", async () => {
  vi.mocked(api.findPublicProduct).mockResolvedValue({ status: "missing" });
  const { view } = await open("/en/products/" + getAllProducts()[0].slug);
  await waitFor(() => expect(view.container.querySelector("h1")).toBeInTheDocument());
  expect(view.container.querySelector("h1")).not.toHaveTextContent(getAllProducts()[0].name.en);
});
it("uses the image description for any non-default provider locale, not only EN", async () => {
  const { main } = await open("/en/products/locale-paper");
  const instance = cache.read("en");
  instance.addResourceBundle("fr", "translation", base);
  try {
    await act(async () => {
      await instance.changeLanguage("fr");
    });
    expect(instance.language).toBe("fr");
    expect(main().getAllByAltText("Ảnh giấy thử").length).toBeGreaterThan(0);
  } finally {
    await act(async () => {
      await instance.changeLanguage("en");
    });
  }
});
