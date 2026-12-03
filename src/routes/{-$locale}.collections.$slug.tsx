import { LocalizedLink as Link } from "@/components/localized-link";
import { seoContextFor } from "@/lib/i18n";
import { createFileRoute, notFound } from "@tanstack/react-router";
import { ResponsiveImage, ResponsiveImages } from "@/components/ui/responsive-image";
import { loadResponsiveImages as loadImageManifest } from "@/lib/responsive-manifest?lazy-scope=collection";
import { PageShell } from "@/components/page-shell";
import { CatalogueGrid } from "@/components/catalogue-card";
import { ContactBand } from "@/components/contact-cta";
import { PaperPlaceholder } from "@/components/brand/paper-placeholder";
import { Reveal } from "@/components/brand/reveal";
import { SplitWords } from "@/components/brand/motion";
import { collectionHead, notFoundHead } from "@/lib/seo";
import { getAllProducts, type Product } from "@/data/catalogue";
import { useProductText } from "@/lib/catalogue-text";
import { site } from "@/platform/site";
import { getCollectionBySlug, loadTaxonomy, useTaxonomy, taxonomy } from "@/lib/catalogue-taxonomy";
import { attributeValue, collectionPage, groupAttribute, text as siteText } from "@/lib/catalogue-attributes";
import { getPublicProducts } from "@/lib/content-api";
import { toPublicProduct } from "@/lib/content-adapter";
import { useSiteI18n, useSiteTranslation } from "@/lib/use-site-translation";

export const Route = createFileRoute("/{-$locale}/collections/$slug")({
  loader: async ({ params }) => {
    const [api] = await Promise.all([getPublicProducts(), loadTaxonomy()]);
    const c = getCollectionBySlug(params.slug);
    if (!c) throw notFound();
    const imageManifest = await loadImageManifest(c.id);
    return {
      id: c.id,
      products: api ? api.map(toPublicProduct) : getAllProducts(),
      imageManifest,
      seoTaxonomy: taxonomy(),
    };
  },
  head: ({ loaderData, params, match: { context } }) =>
    loaderData
      ? collectionHead(
          seoContextFor(context, loaderData.seoTaxonomy),
          loaderData.id,
          loaderData.products,
        )
      : notFoundHead(seoContextFor(context), "/collections/" + encodeURIComponent(params.slug)),
  notFoundComponent: CollectionNotFound,
  component: CollectionPage,
});

function CollectionNotFound() {
  const t = useSiteTranslation();
  return (
    <PageShell>
      <div className="mx-auto max-w-[1280px] px-6 py-28 lg:px-12">
        <h1 className="font-display text-5xl">{t("collection.notFoundTitle")}</h1>
        <Link to="/collections" className="mt-8 inline-block underline underline-offset-8">
          {t("collection.viewAll")}
        </Link>
      </div>
    </PageShell>
  );
}

function CollectionPage() {
  const { imageManifest } = Route.useLoaderData();
  return (
    <ResponsiveImages.Provider value={imageManifest}>
      <CollectionContent />
    </ResponsiveImages.Provider>
  );
}

function CollectionContent() {
  const t = useSiteTranslation();
  const tx = useProductText();
  const { language } = useSiteI18n();
  const text = (value: Parameters<typeof siteText>[0]) => siteText(value, language);
  const { id, products }: { id: string; products: Product[] } = Route.useLoaderData();
  const { collections } = useTaxonomy();
  // The loader found it; a list reloaded without it falls back to the first collection.
  const c = collections.find((x) => x.id === id) ?? collections[0];
  const ch = collectionPage(c.slug, language);
  const signature = ch.layout === "feature";
  const idx = collections.indexOf(c);
  const next = collections[(idx + 1) % collections.length];
  const inCollection = (collectionId: string) =>
    products.filter((p) => p.collection === collectionId);
  // A site may group one collection by a select attribute (e.g. cards by occasion).
  const group = groupAttribute(c.slug);
  const groups = group?.options ?? [];
  const inGroup = (value: string) =>
    group ? inCollection(c.id).filter((p) => attributeValue(p, group.key) === value) : [];
  const count = inCollection(c.id).length;
  const live = groups.filter((o) => inGroup(o.value).length > 0);
  const soon = groups.filter((o) => inGroup(o.value).length === 0);
  // Products of this collection that carry none of the declared options still get listed.
  const ungrouped = group
    ? inCollection(c.id).filter(
        (p) => !groups.some((o) => o.value === attributeValue(p, group.key)),
      )
    : [];

  return (
    <PageShell>
      <section className={signature ? "relative" : "mx-auto max-w-[1280px] px-6 pt-16 lg:px-12"}>
        <div
          className={
            signature ? "grid lg:grid-cols-[5fr_7fr]" : "grid gap-12 md:grid-cols-2 md:items-end"
          }
        >
          <div
            className={
              signature ? "flex flex-col justify-center px-5 py-14 sm:px-6 sm:py-16 lg:px-12" : ""
            }
          >
            <p className="eyebrow animate-rise">{t("collection.eyebrow", { name: language !== site.defaultLocale ? tx(c.name) : c.name.en })}</p>
            <h1 className="mt-5 font-display text-[3.25rem] leading-[0.98] sm:text-6xl md:text-7xl">
              <SplitWords text={tx(c.name)} delay={150} />
            </h1>
            <p className="mt-6 max-w-md font-display text-2xl italic leading-snug text-kraft animate-rise">
              {tx(c.tagline)}
            </p>
            <p className="mt-6 max-w-md text-[15px] leading-relaxed text-muted-foreground animate-rise">
              {tx(c.intro)}
            </p>
            <p className="eyebrow mt-8 animate-rise text-foreground">
              {count ? t("collection.count", { count }) : t("collection.comingSoon")}
            </p>
          </div>
          <div className="overflow-hidden">
            {c.image ? (
              <ResponsiveImage
                coverRatio={signature ? undefined : "4/5"}
                sizes={
                  signature
                    ? ({ width, height }) =>
                        `(min-width: 1024px) max(58.34vw, ${(60 * width) / height}vh), max(100vw, ${(60 * width) / height}vh)`
                    : "(min-width: 1280px) 568px, (min-width: 1024px) calc((100vw - 144px) / 2), (min-width: 768px) calc((100vw - 96px) / 2), calc(100vw - 48px)"
                }
                src={c.image}
                alt={tx(c.name)}
                className={`w-full object-cover animate-settle animate-unveil ${signature ? "h-full min-h-[60vh]" : "aspect-[4/5]"}`}
              />
            ) : (
              <PaperPlaceholder label={tx(c.name)} />
            )}
          </div>
        </div>
      </section>

      {ch.themes && (
        <section className="mx-auto max-w-[1280px] px-6 py-20 lg:px-12">
          <Reveal className="flex flex-wrap gap-x-10 gap-y-4 border-y border-border py-8">
            {ch.themes.map((theme, i) => (
              <span key={theme} className="font-display text-2xl md:text-3xl">
                <span className="mr-2 text-sm text-kraft">{String(i + 1).padStart(2, "0")}</span>
                {theme}
              </span>
            ))}
          </Reveal>
        </section>
      )}

      {ch.quote && (
        <Reveal as="section" className="mx-auto max-w-4xl px-6 py-24 text-center">
          <blockquote className="font-display text-4xl italic leading-tight md:text-6xl">
            “{ch.quote}”
          </blockquote>
        </Reveal>
      )}

      {group ? (
        <section className="mx-auto max-w-[1280px] px-5 py-16 sm:px-6 lg:px-12">
          <nav
            aria-label={t("collection.groupNav", { label: text(group?.label).toLowerCase() })}
            className="sticky top-0 z-30 -mx-5 mb-12 border-y border-border bg-background/95 px-5 backdrop-blur sm:-mx-6 sm:px-6 lg:mx-0 lg:px-0"
          >
            <ul className="no-scrollbar flex gap-6 overflow-x-auto py-4">
              {groups.map((o) => {
                const n = inGroup(o.value).length;
                return (
                  <li key={o.value} className="shrink-0">
                    <a
                      href={`#${o.value}`}
                      className={`text-[13px] transition hover:text-foreground ${n ? "text-foreground" : "text-muted-foreground/70"}`}
                    >
                      {text(o.label)}
                      {n ? <sup className="ml-1 text-[10px] text-kraft">{n}</sup> : null}
                    </a>
                  </li>
                );
              })}
            </ul>
          </nav>
          <div className="space-y-20">
            {live.map((o) => {
              const items = inGroup(o.value);
              return (
                <div key={o.value} id={o.value} className="scroll-mt-24">
                  <Reveal>
                    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                      <h2 className="font-display text-4xl md:text-5xl">{text(o.label)}</h2>
                      <span className="eyebrow">
                        {t("collection.groupCount", { count: items.length })}
                      </span>
                    </div>
                    <p className="mt-2 max-w-lg text-[15px] leading-relaxed text-muted-foreground">
                      {text(o.note)}
                    </p>
                  </Reveal>
                  <div className="mt-8">
                    <CatalogueGrid items={items} />
                  </div>
                </div>
              );
            })}
          </div>
          {soon.length > 0 && (
            <Reveal className="mt-20 border-t border-border pt-10">
              <p className="eyebrow">{t("collection.comingSoon")}</p>
              <ul className="mt-5 flex flex-wrap gap-x-8 gap-y-4">
                {soon.map((o) => (
                  <li key={o.value} id={o.value} className="scroll-mt-24">
                    <span
                      className="font-display text-2xl text-muted-foreground"
                      title={text(o.note)}
                    >
                      {text(o.label)}
                    </span>
                  </li>
                ))}
              </ul>
            </Reveal>
          )}
          {ungrouped.length > 0 && (
            <div className="mt-20">
              <h2 className="eyebrow mb-10 border-b border-border pb-6 text-foreground">
                {t("collection.products")}
              </h2>
              <CatalogueGrid items={ungrouped} />
            </div>
          )}
        </section>
      ) : (
        <section className="mx-auto max-w-[1280px] px-6 py-20 lg:px-12">
          <h2 className="eyebrow mb-10 border-b border-border pb-6 text-foreground">
            {t("collection.products")}
          </h2>
          <CatalogueGrid items={inCollection(c.id)} />
        </section>
      )}

      <section className="mx-auto max-w-[1280px] px-5 pb-24 sm:px-6 lg:px-12">
        <Link
          to="/collections/$slug"
          params={{ slug: next.slug }}
          className="group grid items-center gap-6 border-t border-border pt-10 md:grid-cols-[1fr_1.2fr] md:gap-12"
        >
          <div>
            <span className="eyebrow">{t("collection.next")}</span>
            <span className="mt-4 block font-display text-4xl leading-tight transition group-hover:translate-x-2 md:text-6xl">
              {tx(next.name)} →
            </span>
            <span className="mt-3 block max-w-sm text-[14px] text-muted-foreground">
              {tx(next.tagline)}
            </span>
          </div>
          <div className="overflow-hidden">
            {next.image ? (
              <ResponsiveImage
                coverRatio="16/9"
                sizes="(min-width: 1280px) 620px, (min-width: 1024px) calc((100vw - 144px) * 6 / 11), (min-width: 768px) calc((100vw - 96px) * 6 / 11), calc(100vw - 40px)"
                src={next.image}
                alt={tx(next.name)}
                loading="lazy"
                className="aspect-[16/9] w-full object-cover transition duration-1000 ease-out group-hover:scale-[1.05]"
              />
            ) : (
              <PaperPlaceholder label={tx(next.name)} ratio="16/9" />
            )}
          </div>
        </Link>
      </section>
      <ContactBand />
    </PageShell>
  );
}
