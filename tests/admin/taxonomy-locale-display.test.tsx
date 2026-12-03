import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, waitFor, within } from "@testing-library/react";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { getRouter } from "@/router";
import { createLocaleCache } from "@/lib/i18n";
import { loadLocaleResources, site } from "@/platform/site";
import * as api from "@/lib/content-api";
import { resetTaxonomy, loadTaxonomy } from "@/lib/catalogue-taxonomy";

vi.mock("@/platform/site", async (original) => {
  const actual = await original<typeof import("@/platform/site")>();
  const { defineCatalogue } = await import("@/platform/site-contract");
  return {
    ...actual,
    site: { ...actual.site, locales: ["vi", "en", "fr"] },
    catalogue: defineCatalogue({
      attributes: [
        {
          key: "occasion",
          type: "select",
          label: { vi: "Dịp", en: "Occasion" },
          options: [
            {
              value: "first",
              label: { vi: "Ngày đầu", en: "First day" },
              note: { vi: "Ghi chú", en: "A note for the first day" },
            },
            {
              value: "soon",
              label: { vi: "Sắp tới", en: "Next day" },
              note: { vi: "Ghi chú sau", en: "A note for next time" },
            },
            { value: "fallback", label: { vi: "Giữ tên", en: " " } },
          ],
        },
      ],
      groupBy: { "paper-story": "occasion" },
      collectionPages: {
        "paper-story": {
          themes: [{ vi: "Chủ đề", en: "A theme" }, "Proper name"],
          quote: { vi: "Câu nói", en: "A paper story quote" },
        },
      },
    }),
  };
});
const type = {
  code: "paper",
  slug: "paper-types",
  name: "Giấy thử",
  tagline: "Mô tả loại",
  translations: {
    vi: { plural: "Các loại giấy" },
    en: { name: "Paper type", plural: "Paper types", tagline: "Type description" },
  },
  image: "/catalogue/test-type.webp",
};
const collection = {
  slug: "paper-story",
  name: "Chuyện giấy",
  tagline: "Lời giới thiệu",
  translations: {
    vi: { tagline: "Khẩu hiệu" },
    en: { name: "Paper story", tagline: "Story tagline", intro: "Story introduction" },
  },
  image: "/catalogue/test-collection.webp",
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
  vi.spyOn(api, "getPublicProductTypes").mockResolvedValue([type]);
  vi.spyOn(api, "getPublicCollections").mockResolvedValue([collection]);
  vi.spyOn(api, "getPublicProducts").mockResolvedValue([
    {
      slug: "test-card",
      name: { vi: "Thiệp thử", en: "Test card" },
      description: { vi: "Mô tả", en: "Description" },
      product_type: "paper",
      collection: "paper-story",
      occasion: "first",
      images: [],
      image_alt: { vi: "", en: "" },
      material: { vi: "", en: "" },
      format: { vi: "", en: "" },
      price: 0,
      compare_at: 0,
      featured: false,
      sort_order: 1,
      dimensions: null,
      pages: null,
      short_description: null,
      short_description_en: null,
      seo_title: "",
      seo_description: "",
      seo_title_en: "",
      seo_description_en: "",
    },
  ]);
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
it("selects list filters, collection tiles and accessible image names in English", async () => {
  const { main, router, view } = await open("/en/products");
  expect(main().getAllByRole("button", { name: "Paper type" }).length).toBeGreaterThan(0);
  expect(main().getAllByRole("button", { name: "Paper story" }).length).toBeGreaterThan(0);
  await act(async () => {
    await router.navigate({ href: "/en/collections" });
  });
  await waitFor(() => expect(main().getByText("Story tagline")).toBeInTheDocument());
  expect(main().getByAltText("Paper story")).toBeInTheDocument();
  expect(view.container.querySelector("footer")).toHaveTextContent("Paper types");
  expect(view.container.querySelector("footer")).not.toHaveTextContent("Các loại giấy");
});
it("updates type and collection detail copy across VI/EN routes without stale labels", async () => {
  const { main, router } = await open("/en/products/paper-types");
  expect(main().getByRole("heading", { level: 1 })).toHaveTextContent("Paper types");
  expect(main().getByText("Type description")).toBeInTheDocument();
  await act(async () => {
    await router.navigate({ href: "/products/paper-types" });
  });
  await waitFor(() =>
    expect(main().getByRole("heading", { level: 1 })).toHaveTextContent("Các loại giấy"),
  );
  await act(async () => {
    await router.navigate({ href: "/en/collections/paper-story" });
  });
  await waitFor(() =>
    expect(main().getByRole("heading", { level: 1 })).toHaveTextContent("Paper story"),
  );
  expect(main().getByText("Story introduction")).toBeInTheDocument();
  expect(main().getAllByText("Story tagline").length).toBeGreaterThan(0);
  expect(main().getAllByAltText("Paper story").length).toBeGreaterThan(0);
});
it("reflects API replacements while hidden taxonomy stays absent", async () => {
  const { view } = await open("/en/products");
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
  vi.mocked(api.getPublicProductTypes).mockResolvedValue([
    {
      ...type,
      code: "new-paper",
      slug: "new-paper",
      translations: { en: { name: "New type", plural: "New types" } },
    },
  ]);
  vi.mocked(api.getPublicCollections).mockResolvedValue([
    { ...collection, slug: "new-story", translations: { en: { name: "New story" } } },
  ]);
  await act(async () => {
    await loadTaxonomy();
  });
  expect(view.container.querySelector("footer")).toHaveTextContent("New types");
  expect(view.container.querySelector("footer")).not.toHaveTextContent("Paper types");
  expect(view.container.querySelector("footer")).not.toHaveTextContent("Paper story");
});
it("localizes grouping, storytelling, card vocabulary and menu accessibility while retaining grouping keys", async () => {
  const { main, view, router } = await open("/en/collections/paper-story");
  expect(main().getByRole("heading", { name: "First day" })).toBeInTheDocument();
  expect(main().getByText("A note for the first day")).toBeInTheDocument();
  expect(main().getByTitle("A note for next time")).toHaveTextContent("Next day");
  expect(main().getByRole("link", { name: "First day1" })).toHaveAttribute("href", "#first");
  expect(main().getByText("A theme")).toBeInTheDocument();
  expect(main().getByText("“A paper story quote”")).toBeInTheDocument();
  expect(main().getByRole("link", { name: "Test card — Paper type" })).toBeInTheDocument();
  expect(main().getAllByText("Giữ tên")).toHaveLength(2);
  const trigger = view.container.querySelectorAll("header nav a")[1];
  fireEvent.mouseEnter(trigger.closest("li")!);
  await waitFor(() =>
    expect(
      within(view.container.querySelector("header")!).getByText("Type description"),
    ).toBeInTheDocument(),
  );
  await act(async () => {
    await router.navigate({ href: "/collections/paper-story" });
  });
  await waitFor(() =>
    expect(main().getByRole("heading", { name: "Ngày đầu" })).toBeInTheDocument(),
  );
  expect(main().getByRole("link", { name: "Ngày đầu1" })).toHaveAttribute("href", "#first");
});
it("falls back mixed collection fields independently", async () => {
  vi.mocked(api.getPublicCollections).mockResolvedValue([
    {
      ...collection,
      translations: {
        vi: { tagline: "Khẩu hiệu" },
        en: { name: "Paper story", tagline: " \n", intro: "" },
      },
    },
  ]);
  const { main } = await open("/en/collections/paper-story");
  expect(main().getByRole("heading", { level: 1 })).toHaveTextContent("Paper story");
  expect(main().getAllByText("Khẩu hiệu").length).toBeGreaterThan(0);
  expect(main().getByText("Lời giới thiệu")).toBeInTheDocument();
});
it("uses the displayed collection name in the eyebrow for any non-default provider locale", async () => {
  const { main } = await open("/en/collections/paper-story");
  const instance = cache.read("en");
  instance.addResourceBundle("fr", "translation", base);
  try {
    await act(async () => {
      await instance.changeLanguage("fr");
    });
    expect(instance.language).toBe("fr");
    expect(
      main().getByText(String(base["collection.eyebrow"]).replace("{name}", "Chuyện giấy")),
    ).toBeInTheDocument();
  } finally {
    await act(async () => {
      await instance.changeLanguage("en");
    });
  }
});
