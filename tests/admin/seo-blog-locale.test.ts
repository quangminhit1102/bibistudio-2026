import { expect, it, vi } from "vitest";
import { createLocaleCache, seoContextFor } from "@/lib/i18n";
import { getSeoSite, postHead, staticHead, toRouteHead } from "@/lib/seo";
import { toPublicPost } from "@/lib/blog-content-adapter";
import { loadLocaleResources, site } from "@/platform/site";
import { resolveSeoPage, seoSiteForLocale } from "../../backend/src/seo/resolve";
import { buildSeoHead } from "../../backend/src/seo/model";
import { decideSeoLocale } from "../../backend/src/seo/locale-policy";
import * as platform from "@/platform/site";

vi.mock("@/platform/site", async (original) => {
  const actual = await original<typeof import("@/platform/site")>();
  return {
    ...actual,
    localePublication: structuredClone(actual.localePublication),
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

it.each([false, true])(
  "ready EN article and global blog page-2 heads match the backend; published=%j",
  async (published) => {
    const original = structuredClone(platform.localePublication);
    try {
      platform.localePublication.indexableLocales = published ? ["vi", "en"] : ["vi"];
      platform.localePublication.readyStaticPaths.en = ["/blog"];
      const base = await loadLocaleResources(site.defaultLocale);
      const cache = createLocaleCache(async (locale) => ({
        ...base,
        "blog.metaTitle": locale === "en" ? "English journal" : "VI journal",
        "blog.metaDescription": locale === "en" ? "English journal description" : "VI description",
        "nav.journal": locale === "en" ? "Journal" : "Nhật ký",
      }));
      await Promise.all([cache.get("vi"), cache.get("en")]);
      const contexts = Object.fromEntries(
        ["vi", "en"].map((locale) => [locale, seoContextFor({ locale, localeCache: cache })]),
      );
      const defaultSite = getSeoSite(contexts.vi);
      const snapshot = {
        ...defaultSite,
        localeVariants: {
          vi: { ...defaultSite, ogLocale: "vi_VN" },
          en: { ...getSeoSite(contexts.en), locale: "en", ogLocale: "en_US" },
        },
      };
      const row = {
        slug: "ready",
        title: "VI title",
        excerpt: "VI excerpt",
        content: JSON.stringify({ format: "html-v1", html: "<p>VI</p>" }),
        title_en: "English title",
        excerpt_en: "",
        content_en: JSON.stringify({ format: "html-v1", html: "<p>English body.</p>" }),
        en_content_available: true,
        seo_title: "",
        seo_description: "",
        seo_title_en: "",
        seo_description_en: "",
        category_name: null,
        author_name: null,
        publish_at: null,
        read_time: null,
        cover_url: null,
      };
      const pool = {
        query: async (sql: string) => [
          sql.includes("SELECT") && sql.includes("content_en") && !sql.includes("LEFT JOIN")
            ? [{ ...row, id: "1" }]
            : [row],
        ],
      } as unknown as Parameters<typeof resolveSeoPage>[0];
      for (const locale of ["vi", "en"]) {
        const ctx = contexts[locale];
        const post = toPublicPost(row, ctx.translate, locale);
        const page = (await resolveSeoPage(
          pool,
          "/blog/ready",
          snapshot,
          { now: () => new Date() },
          locale,
        ))!;
        const server = toRouteHead(
          buildSeoHead(
            seoSiteForLocale(snapshot, locale, page),
            page,
            decideSeoLocale(snapshot, page, locale),
          ),
        );
        const client = postHead(ctx, post);
        expect(client).toEqual(server);
        expect(client.links.find((l) => l.rel === "canonical")?.href).toBe(
          site.url + (locale === "en" ? "/en" : "") + "/blog/ready",
        );
        expect(client.links.filter((l) => l.rel === "alternate")).toHaveLength(published ? 3 : 0);
        if (locale === "en")
          expect(client.meta).toContainEqual({ name: "description", content: "EN site fallback" });
      }
      const list = staticHead(contexts.en, "/blog", [], [], 2, true);
      expect(list.links.find((l) => l.rel === "canonical")?.href).toBe(
        site.url + "/en/blog?page=2",
      );
      expect(list.meta).toContainEqual({ property: "og:image:alt", content: "EN share alt" });
      const listRows = Array.from({ length: 10 }, (_, i) =>
        i === 0
          ? row
          : {
              ...row,
              slug: "vi-only-" + i,
              title_en: "",
              content_en: "",
              en_content_available: false,
            },
      );
      const listPool = {
        query: async (sql: string) => [
          sql.includes("LEFT JOIN") ? listRows : [{ ...row, id: "1" }],
        ],
      } as unknown as Parameters<typeof resolveSeoPage>[0];
      const listViews = [toPublicPost(listRows[9], contexts.en.translate, "en")];
      for (const rawReady of [true, false]) {
        platform.localePublication.readyStaticPaths.en = rawReady ? ["/blog"] : [];
        const page = (await resolveSeoPage(
          listPool,
          "/blog?page=2",
          snapshot,
          { now: () => new Date() },
          "en",
        ))!;
        const server = toRouteHead(
          buildSeoHead(
            seoSiteForLocale(snapshot, "en", page),
            page,
            decideSeoLocale(snapshot, page, "en"),
          ),
        );
        const client = staticHead(contexts.en, "/blog", [], listViews, 2, true);
        expect(client).toEqual(server);
        expect(client.links.find((l) => l.rel === "canonical")?.href).toBe(
          site.url + (rawReady ? "/en" : "") + "/blog?page=2",
        );
      }
      row.seo_title_en = "Authored English SEO title";
      row.seo_description_en = "Authored English SEO description";
      const authored = (await resolveSeoPage(
        pool,
        "/blog/ready",
        snapshot,
        { now: () => new Date() },
        "en",
      ))!;
      const authoredClient = postHead(contexts.en, toPublicPost(row, contexts.en.translate, "en"));
      expect(authoredClient).toEqual(
        toRouteHead(
          buildSeoHead(
            seoSiteForLocale(snapshot, "en", authored),
            authored,
            decideSeoLocale(snapshot, authored, "en"),
          ),
        ),
      );
      expect(authoredClient.meta).toContainEqual({ title: row.seo_title_en });
      expect(authoredClient.meta).toContainEqual({
        name: "description",
        content: row.seo_description_en,
      });
    } finally {
      Object.assign(platform.localePublication, original);
    }
  },
);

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
          seoSiteForLocale(snapshot, "en", page),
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
