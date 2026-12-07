import { LocalizedLink as Link } from "@/components/localized-link";
import { seoContextFor, i18nFor, translatorFor } from "@/lib/i18n";
import { publicLinkOptions } from "@/lib/locale-path";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { ResponsiveImages } from "@/components/ui/responsive-image";
import imageManifest from "@/lib/responsive-manifest?scope=journal";
import { z } from "zod";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { SimpleBreadcrumb } from "@/components/ui/simple-breadcrumb";
import { LazyImage } from "@/components/ui/lazy-image";
import { Pagination } from "@/components/ui/pagination";
import { useScrollToOnPage } from "@/hooks/use-scroll-to-on-page";
import { getAllBlogPosts } from "@/data/blog";
import { paginate, POSTS_PER_PAGE, type Paged } from "@/data/pagination";
import { getPublicBlogReadiness, getPublicPosts } from "@/lib/content-api";
import type { PostView } from "@/lib/blog-content-adapter";
import { staticHead } from "@/lib/seo";
import { useSiteI18n, useSiteTranslation } from "@/lib/use-site-translation";

const blogSearchSchema = z.object({
  page: z.coerce.number().int().min(1).catch(1),
});

export const Route = createFileRoute("/{-$locale}/blog/")({
  staticData: { seoKind: "blog" },
  validateSearch: blogSearchSchema,
  loaderDeps: ({ search }) => ({
    page: search.page,
  }),
  loader: async ({ deps, context }) => {
    const { staticPostToView, toPublicPost } = await import("@/lib/blog-content-adapter");
    const [api, readiness] = await Promise.all([getPublicPosts(), getPublicBlogReadiness()]);
    const posts: PostView[] = api
      ? api.map((post) => toPublicPost(post, translatorFor(i18nFor(context)), context.locale))
      : getAllBlogPosts().map(staticPostToView);
    const sorted = [...posts].sort(
      (a, b) =>
        (b.date ? new Date(b.date).getTime() : 0) - (a.date ? new Date(a.date).getTime() : 0),
    );
    const postPage = paginate(sorted, deps.page, POSTS_PER_PAGE);
    if (deps.page > postPage.totalPages) {
      throw redirect({
        ...publicLinkOptions({ to: "/blog" }, context.locale),
        search: { page: postPage.totalPages },
      });
    }
    return {
      postPage,
      blogEnContentAvailable: api !== null && readiness?.enContentAvailable === true,
    };
  },
  head: ({ loaderData, match: { context } }) =>
    staticHead(
      seoContextFor(context),
      "/blog",
      [],
      loaderData?.postPage.items,
      loaderData?.postPage.page,
      loaderData?.blogEnContentAvailable,
    ),
  component: BlogIndexPage,
});

function formatDate(iso: string, locale: string) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(locale === "en" ? "en-US" : "vi-VN", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

function BlogIndexPage() {
  return (
    <ResponsiveImages.Provider value={imageManifest}>
      <BlogIndexContent />
    </ResponsiveImages.Provider>
  );
}

function BlogIndexContent() {
  const t = useSiteTranslation();
  const { language } = useSiteI18n();
  const { postPage }: { postPage: Paged<PostView> } = Route.useLoaderData();
  const search = Route.useSearch();

  useScrollToOnPage(search.page, "blog-listing");

  const pageSearch = (targetPage: number) => ({ page: targetPage });

  return (
    <div className="min-h-screen bg-background">
      <SiteHeader />
      <main>
        <div className="border-b border-border bg-secondary/60">
          <div className="mx-auto flex max-w-[1280px] flex-col gap-2 px-4 py-10 lg:px-12">
            <SimpleBreadcrumb
              crumbs={[{ label: t("nav.home"), to: "/" }, { label: t("nav.journal") }]}
            />
            <h1 className="text-2xl font-bold tracking-tight text-foreground md:text-[32px]">
              {t("blog.heading")}
            </h1>
            <p className="max-w-2xl text-[14px] text-muted-foreground">{t("blog.lead")}</p>
          </div>
        </div>

        <section
          id="blog-listing"
          className="mx-auto max-w-[1280px] scroll-mt-24 px-4 pb-24 pt-12 lg:px-12"
        >
          <div className="grid gap-8 md:grid-cols-2 lg:grid-cols-3">
            {postPage.items.map((post) => (
              <article
                key={post.slug}
                lang={post.contentLocale !== language ? post.contentLocale : undefined}
                className="group flex flex-col overflow-hidden border border-border bg-card transition hover:shadow-md"
              >
                <Link to="/blog/$slug" params={{ slug: post.slug }}>
                  <LazyImage
                    coverRatio="1"
                    sizes="(min-width: 1280px) 373.34px, (min-width: 1024px) calc((100vw - 160px) / 3), (min-width: 768px) calc((100vw - 64px) / 2), calc(100vw - 32px)"
                    src={post.coverImage}
                    alt={post.title}
                    className="aspect-square w-full object-cover transition duration-500 group-hover:scale-[1.03]"
                  />
                </Link>
                <div className="flex flex-1 flex-col p-5">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-accent">
                    {post.category}
                  </span>
                  {language === "en" && !post.enContentAvailable && (
                    <span
                      lang={language}
                      className="mt-2 text-[11px] font-medium text-muted-foreground"
                    >
                      {t("blog.inVietnamese")}
                    </span>
                  )}
                  <h2 className="mt-2 text-[17px] font-semibold leading-snug text-foreground">
                    <Link
                      to="/blog/$slug"
                      params={{ slug: post.slug }}
                      className="hover:text-accent"
                    >
                      {post.title}
                    </Link>
                  </h2>
                  <p className="mt-2 line-clamp-2 flex-1 text-[13px] leading-relaxed text-muted-foreground">
                    {post.excerpt}
                  </p>
                  <div className="mt-4 flex items-center justify-between text-[12px] text-muted-foreground">
                    <time dateTime={post.date}>{formatDate(post.date, post.contentLocale)}</time>
                    <span>{post.readTime}</span>
                  </div>
                </div>
              </article>
            ))}
          </div>

          <Pagination
            to="/blog"
            page={postPage.page}
            totalPages={postPage.totalPages}
            search={pageSearch}
          />
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
