import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, render, waitFor, within } from "@testing-library/react";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { getRouter } from "@/router";
import { createLocaleCache } from "@/lib/i18n";
import { loadLocaleResources, site } from "@/platform/site";
import * as api from "@/lib/content-api";
import { resetTaxonomy } from "@/lib/catalogue-taxonomy";
import { getAllBlogPosts } from "@/data/blog";

vi.mock("@/platform/site", async (original) => {
  const actual = await original<typeof import("@/platform/site")>();
  return { ...actual, site: { ...actual.site, locales: ["vi", "en"] } };
});
const envelope = (html: string) => JSON.stringify({ format: "html-v1", html });
const englishChrome = {
  "nav.home": "Home",
  "nav.journal": "Journal",
  "blog.toc": "On this page",
  "blog.topic": "Topic:",
  "blog.back": "Back to journal",
} as const;
const englishHtml =
  '<h2>A story from Vietnam</h2><p>English paragraph.</p><h3>Small traditions</h3><ul><li>Thoughtful gifts</li></ul><h2>Shared stories</h2><table><tbody><tr><td>Memories</td></tr></tbody></table><blockquote>Keep a little wonder.</blockquote><p><a href="#shared-stories-2">Jump</a><a href="/about?ref=story#craft">About</a><a href="https://example.test/story" target="_blank">External</a><a href="javascript:alert(1)">Unsafe</a></p><img data-media-id="00000000-0000-4000-8000-000000000001" alt="Paper craft"><script>bad()</script>';
const post = (slug = "translated", ready = true): api.PublicPostShape => ({
  slug,
  title: "Bài tiếng Việt " + slug,
  excerpt: "Tóm tắt tiếng Việt",
  content: envelope("<h2>Câu chuyện Việt Nam</h2><p>Nội dung tiếng Việt.</p>"),
  title_en: "An English story " + slug,
  excerpt_en: "An English summary.",
  content_en: ready ? envelope(englishHtml) : "",
  en_content_available: ready,
  category_name: "Cảm hứng",
  category_name_en: "Inspiration",
  author_name: "Tác giả",
  publish_at: "2020-01-02T12:00:00Z",
  read_time: "",
  cover_url: "",
  seo_title: "",
  seo_description: "",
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
  vi.spyOn(api, "getPublicBlogReadiness").mockResolvedValue({ enContentAvailable: true });
  vi.spyOn(api, "getPublicPosts").mockResolvedValue([post(), post("fallback", false)]);
  vi.spyOn(api, "findPublicPost").mockImplementation(async (slug) => ({
    status: "found",
    value: post(slug, slug !== "fallback"),
  }));
});
afterEach(() => {
  resetTaxonomy();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function mount(href: string) {
  const base = await loadLocaleResources(site.defaultLocale);
  const cache = createLocaleCache(async (locale) => ({
    ...base,
    "blog.inVietnamese": locale === "en" ? "In Vietnamese" : "Bằng tiếng Việt",
    ...(locale === "en" ? englishChrome : {}),
  }));
  const router = getRouter({
    localeCache: cache,
    history: createMemoryHistory({ initialEntries: [href] }),
  });
  await router.load();
  const view = render(<RouterProvider router={router} />);
  return { router, view, cache, main: () => within(view.container.querySelector("main")!) };
}

it("renders mixed EN cards, labels only whole-VI fallbacks and keeps their /en mirror links across navigation/history", async () => {
  const { router, view, main } = await mount("/en/blog");
  expect(main().getByRole("heading", { name: "An English story translated" })).toBeVisible();
  const fallback = main()
    .getByRole("heading", { name: "Bài tiếng Việt fallback" })
    .closest("article")!;
  expect(within(fallback).getByText("In Vietnamese")).toBeVisible();
  expect(within(fallback).getByText("Tóm tắt tiếng Việt")).toBeVisible();
  expect(within(fallback).getByText("Inspiration")).toBeVisible();
  expect(within(fallback).queryByText("Cảm hứng")).not.toBeInTheDocument();
  expect(
    within(fallback).getAllByRole("link", { name: "Bài tiếng Việt fallback" })[0],
  ).toHaveAttribute("href", "/en/blog/fallback");
  expect(main().getAllByText("In Vietnamese")).toHaveLength(1);
  expect(document.documentElement.lang).toBe("en");
  expect(
    main().getByRole("heading", { name: "An English story translated" }).closest("article"),
  ).not.toHaveAttribute("lang");
  expect(fallback).toHaveAttribute("lang", "vi");
  expect(view.container.querySelectorAll("time")[0]).toHaveTextContent("01/02/2020");
  expect(view.container.querySelectorAll("time")[1]).toHaveTextContent("02/01/2020");
  await act(async () => {
    await router.navigate({ href: "/blog" });
  });
  expect(main().getByRole("heading", { name: "Bài tiếng Việt translated" })).toBeVisible();
  expect(main().queryByText("In Vietnamese")).not.toBeInTheDocument();
  await act(async () => {
    await router.navigate({ href: "/en/blog" });
  });
  expect(main().getByRole("heading", { name: "An English story translated" })).toBeVisible();
  expect(main().getByText("In Vietnamese")).toBeVisible();
  await act(async () => {
    await router.navigate({ href: "/en/blog/fallback" });
  });
  expect(main().getByRole("heading", { name: "Bài tiếng Việt fallback", level: 1 })).toBeVisible();
  expect(view.container.querySelector(".article-body")).toHaveTextContent("Nội dung tiếng Việt.");
  await act(async () => {
    await router.navigate({ href: "/blog/fallback" });
  });
  expect(main().queryByText("In Vietnamese")).not.toBeInTheDocument();
  await act(async () => {
    router.history.back();
  });
  await waitFor(() => expect(router.state.location.pathname).toBe("/en/blog/fallback"));
});

it.each([
  ["/en/blog/translated", "translated", undefined],
  ["/en/blog/fallback", "fallback", "vi"],
  ["/blog/translated", "translated", undefined],
  ["/blog/fallback", "fallback", undefined],
])(
  "scopes article content and chrome languages without redundant attributes at %s",
  async (path, slug, language) => {
    const value = {
      ...post(slug, slug === "translated"),
      cover_url: "/cover.jpg",
      content: envelope(
        "<h2>Phần một</h2><p>Nội dung tiếng Việt.</p><h2>Phần hai</h2><h2>Phần ba</h2>",
      ),
    };
    vi.mocked(api.findPublicPost).mockResolvedValue({ status: "found", value });
    const { main, view } = await mount(path!);
    const english = path!.startsWith("/en/");
    const title = english && slug === "translated" ? value.title_en! : value.title;
    const heading = main().getByRole("heading", { level: 1, name: title });
    expect(document.documentElement.lang).toBe(english ? "en" : "vi");
    const wrapper = view.container.querySelector("main")!;
    if (language) expect(wrapper).toHaveAttribute("lang", language);
    else expect(wrapper).not.toHaveAttribute("lang");
    const languageElement = language ? wrapper : document.documentElement;
    expect(heading.closest("[lang]")).toHaveAttribute("lang", english && !language ? "en" : "vi");
    expect(main().getByRole("img", { name: title }).closest("[lang]")).toBe(languageElement);
    expect(view.container.querySelector(".article-body")?.closest("[lang]")).toBe(languageElement);
    const defaultMessages = await loadLocaleResources(site.defaultLocale);
    for (const key of Object.keys(englishChrome) as (keyof typeof englishChrome)[]) {
      const text = english ? englishChrome[key] : defaultMessages[key];
      for (const element of main().getAllByText(text))
        expect(element.closest("[lang]")).toHaveAttribute("lang", english ? "en" : "vi");
    }
    for (const element of main().getAllByText(english ? "Inspiration" : "Cảm hứng"))
      expect(element.closest("[lang]")).toHaveAttribute("lang", english ? "en" : "vi");
    const toc = main().getByRole("navigation", {
      name: english ? "On this page" : defaultMessages["blog.toc"],
    });
    expect(toc.closest("[lang]")).toHaveAttribute("lang", english ? "en" : "vi");
    expect(within(toc).getAllByRole("link")[0].closest("[lang]")).toHaveAttribute(
      "lang",
      english && !language ? "en" : "vi",
    );
    if (!language) expect(wrapper.querySelectorAll("[lang]")).toHaveLength(0);
  },
);

it("renders translated rich structure, TOC, safe links and real media; changes body and dates on locale-only navigation", async () => {
  const { router, view, main } = await mount("/en/blog/translated");
  expect(main().getByRole("heading", { level: 1 })).toHaveTextContent(
    "An English story translated",
  );
  const body = view.container.querySelector(".article-body")!;
  expect(body.querySelectorAll("h2,h3")).toHaveLength(3);
  expect(body.querySelector("li")).toHaveTextContent("Thoughtful gifts");
  expect(body.querySelector("td")).toHaveTextContent("Memories");
  expect(body.querySelector("blockquote")).toHaveTextContent("Keep a little wonder.");
  expect(within(body).queryByRole("link", { name: "Jump" })).not.toBeInTheDocument();
  expect(within(body).getByText("Jump")).toBeVisible();
  expect(within(body).getByRole("link", { name: "About" })).toHaveAttribute(
    "href",
    "/en/about?ref=story#craft",
  );
  expect(within(body).getByRole("link", { name: "External" })).toHaveAttribute(
    "href",
    "https://example.test/story",
  );
  expect(within(body).queryByRole("link", { name: "Unsafe" })).not.toBeInTheDocument();
  expect(body.querySelector("script")).toBeNull();
  expect(body.querySelector("img")).toHaveAttribute(
    "src",
    "/api/media/00000000-0000-4000-8000-000000000001",
  );
  expect(
    view.container
      .querySelector('nav a[href="#shared-stories-2"]')
      ?.closest("nav")
      ?.querySelectorAll("a"),
  ).toHaveLength(3);
  expect(main().getAllByText("Inspiration")[0]).toBeVisible();
  expect(view.container.querySelector("time")).toHaveTextContent("01/02/2020");
  await act(async () => {
    await router.navigate({ href: "/blog/translated" });
  });
  expect(main().getByRole("heading", { level: 1 })).toHaveTextContent("Bài tiếng Việt translated");
  expect(view.container.querySelector(".article-body")).toHaveTextContent("Nội dung tiếng Việt.");
  expect(view.container.querySelector("time")).toHaveTextContent("02/01/2020");
  await act(async () => {
    router.history.back();
  });
  await waitFor(() =>
    expect(main().getByRole("heading", { level: 1 })).toHaveTextContent(
      "An English story translated",
    ),
  );
});

it("preserves empty lists and obtains readiness globally rather than from the current page", async () => {
  vi.mocked(api.getPublicPosts).mockResolvedValue([]);
  const { router, view } = await mount("/en/blog");
  expect(view.container.querySelectorAll("#blog-listing article")).toHaveLength(0);
  expect(api.getPublicBlogReadiness).toHaveBeenCalled();
  const data = router.state.matches.find(
    (match) => match.routeId === "/{-$locale}/blog/",
  )?.loaderData;
  expect(data).toMatchObject({ blogEnContentAvailable: true, postPage: { items: [] } });
});

it("does not overlay reviewed English or static VI onto an authoritative API row", async () => {
  const staticPost = getAllBlogPosts()[0];
  const slug = staticPost?.slug ?? "live-only";
  vi.mocked(api.findPublicPost).mockResolvedValue({
    status: "found",
    value: { ...post(slug, false), title: "Live-only Vietnamese title" },
  });
  const { main, view } = await mount("/en/blog/" + slug);
  expect(main().getByRole("heading", { level: 1 })).toHaveTextContent("Live-only Vietnamese title");
  expect(view.container.querySelector(".article-body")).toHaveTextContent("Nội dung tiếng Việt.");
});

it("preserves API missing as not-found rather than falling back to an existing static slug", async () => {
  const slug = getAllBlogPosts()[0]?.slug ?? "missing";
  vi.mocked(api.findPublicPost).mockResolvedValue({ status: "missing" });
  const { view, cache } = await mount("/en/blog/" + slug);
  expect(within(view.container).getByRole("heading", { level: 1 })).toHaveTextContent(
    cache.read("en").t("blog.notFoundTitle"),
  );
  expect(view.container.querySelector(".article-body")).toBeNull();
});

it("uses only legacy VI content when the API is unavailable", async () => {
  const legacy = getAllBlogPosts()[0];
  vi.mocked(api.findPublicPost).mockResolvedValue({ status: "unavailable" });
  const { main, view } = await mount("/en/blog/" + (legacy?.slug ?? "unavailable"));
  if (legacy) expect(main().getByRole("heading", { level: 1 })).toHaveTextContent(legacy.title);
  else expect(view.container.querySelector(".article-body")).toBeNull();
});

it("keeps the VI list Vietnamese without redundant language attributes or labels", async () => {
  const { main, view } = await mount("/blog");
  expect(document.documentElement.lang).toBe("vi");
  expect(view.container.querySelectorAll("article[lang]")).toHaveLength(0);
  expect(main().getByRole("heading", { name: "Bài tiếng Việt translated" })).toBeVisible();
  expect(main().queryByText("In Vietnamese")).not.toBeInTheDocument();
  expect(main().queryByText("Bằng tiếng Việt")).not.toBeInTheDocument();
});

it("keeps API-unavailable lists unready even if the independent readiness endpoint succeeds", async () => {
  vi.mocked(api.getPublicPosts).mockResolvedValue(null);
  const { router, view } = await mount("/en/blog");
  expect(
    router.state.matches.find((match) => match.routeId === "/{-$locale}/blog/")?.loaderData,
  ).toMatchObject({ blogEnContentAvailable: false });
  expect(view.container.querySelectorAll("#blog-listing article")).toHaveLength(
    Math.min(9, getAllBlogPosts().length),
  );
});
