import { expect, it, vi } from "vitest";
import { createLocaleCache, seoContextFor } from "@/lib/i18n";
import { getSeoSite, postHead, staticHead, toRouteHead } from "@/lib/seo";
import { toPublicPost } from "@/lib/content-adapter";
import { loadLocaleResources, site } from "@/platform/site";
import { resolveSeoPage, seoSiteForLocale } from "../../backend/src/seo/resolve";
import { buildSeoHead } from "../../backend/src/seo/model";
import { decideSeoLocale } from "../../backend/src/seo/locale-policy";

vi.mock("@/platform/site", async (original) => {
  const actual = await original<typeof import("@/platform/site")>();
  return {
    ...actual,
    site: {
      ...actual.site,
      locales: ["vi", "en"],
      seo: {
        ...actual.site.seo,
        description: "VI site fallback",
        descriptionTranslations: { en: "EN site fallback" },
        ogImage: {
          url: "/share.jpg",
          alt: "VI share alt",
          altTranslations: { en: "EN share alt" },
        },
        pageImages: {},
      },
    },
  };
});

it.each(["", "VI authored summary"])(
  "keeps VI blog metadata and client/server parity with summary %j",
  async (summary) => {
    const base = await loadLocaleResources(site.defaultLocale);
    const localeCache = createLocaleCache(async (locale) => ({
      ...base,
      "blog.metaTitle": locale === "en" ? "EN blog title" : base["blog.metaTitle"],
      "blog.metaDescription": locale === "en" ? "EN blog summary" : summary || " ",
    }));
    await Promise.all([localeCache.get("vi"), localeCache.get("en")]);
    const contexts = Object.fromEntries(
      ["vi", "en"].map((locale) => [locale, seoContextFor({ locale, localeCache })]),
    );
    const defaultSite = getSeoSite(contexts.vi);
    const snapshot = {
      ...defaultSite,
      localeVariants: {
        vi: { ...defaultSite, ogLocale: "vi_VN" },
        en: { ...getSeoSite(contexts.en), locale: "en", ogLocale: "en_US" },
      },
    };
    const row = { slug: "locale-parity-post", title: "VI article", excerpt: summary };
    const pool = { query: async () => [[row]] } as unknown as Parameters<typeof resolveSeoPage>[0];
    const clock = { now: () => new Date("2026-01-01T00:00:00Z") };
    const post = toPublicPost(
      {
        ...row,
        category_name: null,
        author_name: null,
        publish_at: null,
        read_time: null,
        cover_url: null,
        seo_title: "",
        seo_description: "",
      },
      contexts.vi.translate,
    );
    for (const path of ["/blog", "/blog/" + row.slug]) {
      const page = (await resolveSeoPage(pool, path, snapshot, clock, "en"))!;
      const server = toRouteHead(
        buildSeoHead(
          seoSiteForLocale(snapshot, "en", page.kind),
          page,
          decideSeoLocale(snapshot, page, "en"),
        ),
      );
      const client =
        path === "/blog"
          ? staticHead(contexts.en, "/blog", [], [post])
          : postHead(contexts.en, post);
      expect(client.meta).toContainEqual({
        name: "description",
        content: summary || "VI site fallback",
      });
      if (path === "/blog")
        expect(client.meta).toContainEqual({ property: "og:image:alt", content: "VI share alt" });
      expect(server).toEqual(client);
      expect(client.meta).toContainEqual({ property: "og:locale", content: "vi_VN" });
      expect(client.meta).toContainEqual({ name: "robots", content: "noindex, follow" });
    }
  },
);
