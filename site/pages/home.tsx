// BiBi Studio's home page.
import { LocalizedLink as Link } from "@/components/localized-link";
import { ArrowRight } from "lucide-react";
import { useSiteI18n, useSiteTranslation } from "@/lib/use-site-translation";
import { PageShell } from "@/components/page-shell";
import { Reveal } from "@/components/brand/reveal";
import { PaperPlaceholder } from "@/components/brand/paper-placeholder";
import { ContactBand } from "@/components/contact-cta";
import { CatalogueCard } from "@/components/catalogue-card";
import { useProductText } from "@/lib/catalogue-text";
import { FilmStrip, Parallax, ScrollExpand, SplitWords } from "@/components/brand/motion";
import { HeroSlides, type HeroSlide as Slide } from "@/components/brand/hero-slides";
import { ResponsiveImage, ResponsiveImages } from "@/components/ui/responsive-image";
import imageManifest from "@/lib/responsive-manifest?scope=home";
import { selectOptions, text } from "@/lib/catalogue-attributes";
import { useTaxonomy, type CollectionView } from "@/lib/catalogue-taxonomy";
import type { HomePageProps } from "@/platform/site-contract";
import { BrandMark } from "../assets/brand-logo";
import heroImg from "../assets/hero-desk.jpg";
import { useHomepageRefresh } from "@/lib/homepage-api";
import { renderBlock } from "@/platform/blocks/registry";
import type { ReactNode } from "react";

function CollectionTile({
  c,
  className = "",
  ratio = "4/5",
  big = false,
  sizes,
}: {
  c: CollectionView;
  className?: string;
  ratio?: string;
  big?: boolean;
  sizes: string;
}) {
  const t = useSiteTranslation();
  const tx = useProductText();
  return (
    <Link to="/collections/$slug" params={{ slug: c.slug }} className={`group block ${className}`}>
      <div className="overflow-hidden">
        {c.image ? (
          <ResponsiveImage
            coverRatio={ratio}
            sizes={sizes}
            src={c.image}
            alt={tx(c.name)}
            loading="lazy"
            style={{ aspectRatio: ratio }}
            className="w-full object-cover transition duration-700 ease-out group-hover:scale-[1.04]"
          />
        ) : (
          <div className="transition duration-700 ease-out group-hover:scale-[1.04]">
            <PaperPlaceholder label={tx(c.name)} ratio={ratio} />
          </div>
        )}
      </div>
      <div className="mt-4 flex items-end justify-between gap-4">
        <div>
          <h3
            className={`font-display leading-tight text-foreground ${big ? "text-4xl md:text-5xl" : "text-2xl"}`}
          >
            {tx(c.name)}
          </h3>
          <p className="mt-1.5 max-w-sm text-[13px] text-muted-foreground">{tx(c.tagline)}</p>
        </div>
        <span className="eyebrow flex shrink-0 items-center gap-2 text-foreground transition group-hover:gap-3">
          {t("homePage.collection.explore")}
          <ArrowRight className="size-3.5" />
        </span>
      </div>
    </Link>
  );
}

export default function HomePage(props: HomePageProps) {
  return (
    <ResponsiveImages.Provider value={imageManifest}>
      <HomeContent {...props} />
    </ResponsiveImages.Provider>
  );
}

function HomepageHero({
  homepage: initial,
  children,
}: {
  homepage: HomePageProps["homepage"];
  children: ReactNode;
}) {
  const homepage = useHomepageRefresh(initial),
    { language } = useSiteI18n(),
    hero = homepage.blocks.find((block) => block.enabled && block.slides.length > 0);
  return hero ? renderBlock(hero, { locale: language }) : children;
}
function HomeContent({ products, homepage }: HomePageProps) {
  const t = useSiteTranslation();
  const productText = useProductText();
  const tx = productText;
  const { language } = useSiteI18n();
  const { productTypes, collections } = useTaxonomy();
  // A collection the admin has hidden is undefined here, and its tile or section is left out.
  const find = (id: string) => collections.find((c) => c.id === id);
  const ev = find("explore-vietnam");
  const food = find("vietnamese-food");
  const motivation = find("motivation");
  const aoDai = find("ao-dai");
  const cards = find("greeting-cards");
  const flowers = find("pressed-flower-cards");
  const spiral = find("spiral-cards");
  const evProducts = products.filter((p) => p.collection === ev?.id).slice(0, 4);
  const heroSlides: Slide[] = [
    {
      src: heroImg,
      alt: t("homePage.hero.alt"),
      label: t("homePage.hero.label"),
    },
    ...[motivation, cards, flowers, ev].flatMap((c) =>
      c?.image ? [{ src: c.image, alt: tx(c.name), label: tx(c.name), slug: c.slug }] : [],
    ),
  ];
  const realLife = products.filter((p) => p.images.length > 1).slice(0, 8);
  const featured = products.filter((p) => p.featured && p.images.length).slice(0, 10);
  return (
    <PageShell>
      {/* Hero */}
      {/* prettier-ignore */}
      <HomepageHero homepage={homepage}>
      <section className="relative overflow-hidden">
        <div className="grid min-h-[calc(100svh-77px)] lg:grid-cols-[5fr_7fr]">
          <div className="flex flex-col justify-center px-5 py-14 sm:px-6 sm:py-16 lg:px-12">
            <BrandMark className="h-12 w-auto self-start text-kraft animate-rise" />
            <p className="eyebrow mt-8 animate-rise [animation-delay:150ms]">
              {t("homePage.hero.eyebrow")}
            </p>
            <h1 className="mt-6 font-display text-[3.35rem] font-normal leading-[0.98] text-foreground sm:text-6xl md:text-7xl">
              <SplitWords text={t("homePage.hero.firstLine")} delay={300} />
              <br />
              <em className="text-kraft">
                <SplitWords text={t("homePage.hero.accentLine")} delay={460} />
              </em>
              <br />
              <SplitWords text={t("homePage.hero.lastLine")} delay={680} />
            </h1>
            <p className="mt-8 max-w-sm text-[15px] leading-relaxed text-muted-foreground animate-rise [animation-delay:500ms]">
              {t("homePage.hero.lead")}
            </p>
            <div className="mt-10 flex flex-col items-start gap-6 animate-rise [animation-delay:700ms] sm:flex-row sm:flex-wrap sm:items-center">
              <Link
                to="/collections"
                className="bg-foreground px-7 py-3.5 text-[12px] font-medium uppercase tracking-[0.22em] text-background transition hover:bg-accent"
              >
                {t("homePage.hero.collections")}
              </Link>
              <Link
                to="/products"
                className="text-[12px] font-medium uppercase tracking-[0.22em] underline underline-offset-8 hover:text-accent"
              >
                {t("homePage.hero.products")}
              </Link>
            </div>
          </div>
          <HeroSlides slides={heroSlides} />
        </div>
      </section>
      </HomepageHero>

      {/* Brand statement */}
      <section className="mx-auto max-w-[1280px] px-6 py-28 md:py-40 lg:px-12">
        <Reveal className="grid gap-12 md:grid-cols-[7fr_5fr] md:items-end">
          <h2 className="font-display text-5xl uppercase leading-[1] tracking-tight text-foreground md:text-7xl">
            {t("homePage.statement.firstLine")}
            <br />
            {t("homePage.statement.lastLine")}
          </h2>
          <div className="space-y-5 text-[15px] leading-relaxed text-muted-foreground">
            <p className="font-display text-2xl italic leading-snug text-foreground">
              {t("homePage.statement.accent")}
            </p>
            <p>{t("homePage.statement.body")}</p>
          </div>
        </Reveal>
      </section>

      {/* Collections */}
      <section className="mx-auto max-w-[1280px] px-6 pb-28 lg:px-12">
        <Reveal className="mb-12 flex items-end justify-between border-b border-border pb-6">
          <h2 className="eyebrow text-foreground">{t("homePage.collections.heading")}</h2>
          <Link to="/collections" className="eyebrow flex items-center gap-2 hover:text-foreground">
            {t("homePage.collections.all")}
            <ArrowRight className="size-3.5" />
          </Link>
        </Reveal>
        {ev && (
          <ScrollExpand>
            <CollectionTile
              c={ev}
              ratio="16/9"
              big
              sizes="(min-width: 1280px) 1184px, (min-width: 1024px) calc(100vw - 96px), calc(100vw - 48px)"
            />
          </ScrollExpand>
        )}
        <div className="mt-16 grid gap-x-8 gap-y-16 md:grid-cols-12">
          {food && (
            <Reveal className="md:col-span-7">
              <CollectionTile
                c={food}
                ratio="5/4"
                sizes="(min-width: 1280px) 677.34px, (min-width: 1024px) calc((100vw - 64px) * 7 / 12 - 32px), (min-width: 768px) calc((100vw - 16px) * 7 / 12 - 32px), calc(100vw - 48px)"
              />
            </Reveal>
          )}
          {aoDai && (
            <Reveal className="md:col-span-5 md:mt-24" delay={120}>
              <CollectionTile
                c={aoDai}
                ratio="4/5"
                sizes="(min-width: 1280px) 474.67px, (min-width: 1024px) calc((100vw - 64px) * 5 / 12 - 32px), (min-width: 768px) calc((100vw - 16px) * 5 / 12 - 32px), calc(100vw - 48px)"
              />
            </Reveal>
          )}
          {motivation && (
            <Reveal className="md:col-span-5">
              <CollectionTile
                c={motivation}
                ratio="4/5"
                sizes="(min-width: 1280px) 474.67px, (min-width: 1024px) calc((100vw - 64px) * 5 / 12 - 32px), (min-width: 768px) calc((100vw - 16px) * 5 / 12 - 32px), calc(100vw - 48px)"
              />
            </Reveal>
          )}
          {flowers && (
            <Reveal className="md:col-span-7 md:mt-16" delay={120}>
              <CollectionTile
                c={flowers}
                ratio="5/4"
                sizes="(min-width: 1280px) 677.34px, (min-width: 1024px) calc((100vw - 64px) * 7 / 12 - 32px), (min-width: 768px) calc((100vw - 16px) * 7 / 12 - 32px), calc(100vw - 48px)"
              />
            </Reveal>
          )}
          {cards && (
            <Reveal className="md:col-span-6">
              <CollectionTile
                c={cards}
                ratio="3/2"
                sizes="(min-width: 1280px) 576px, (min-width: 1024px) calc((100vw - 128px) / 2), (min-width: 768px) calc((100vw - 80px) / 2), calc(100vw - 48px)"
              />
            </Reveal>
          )}
          {spiral && (
            <Reveal className="md:col-span-6" delay={120}>
              <CollectionTile
                c={spiral}
                ratio="3/2"
                sizes="(min-width: 1280px) 576px, (min-width: 1024px) calc((100vw - 128px) / 2), (min-width: 768px) calc((100vw - 80px) / 2), calc(100vw - 48px)"
              />
            </Reveal>
          )}
        </div>
      </section>

      {/* Featured film strip */}
      <section className="border-y border-border bg-secondary/40 py-20 lg:py-0">
        <FilmStrip
          header={
            <div className="mx-auto mb-10 flex w-full max-w-[1280px] items-end justify-between gap-6 px-5 sm:px-6 lg:px-12">
              <div>
                <p className="eyebrow">{t("homePage.featured.eyebrow")}</p>
                <h2 className="mt-3 font-display text-4xl leading-none md:text-6xl">
                  {t("homePage.featured.heading")}
                </h2>
              </div>
              <Link
                to="/products"
                className="eyebrow flex shrink-0 items-center gap-2 hover:text-foreground"
              >
                {t("homePage.featured.all")}
                <ArrowRight className="size-3.5" />
              </Link>
            </div>
          }
        >
          {featured.map((p, i) => (
            <div key={p.slug} className="w-[68vw] shrink-0 snap-start sm:w-[42vw] lg:w-[24vw]">
              <CatalogueCard
                product={p}
                index={i}
                sizes="(min-width: 1024px) 24vw, (min-width: 640px) 42vw, 68vw"
              />
            </div>
          ))}
        </FilmStrip>
      </section>

      {/* What we make */}
      <section className="bg-secondary/60">
        <div className="mx-auto max-w-[1280px] px-6 py-28 lg:px-12">
          <Reveal className="mb-14 grid gap-6 md:grid-cols-2 md:items-end">
            <h2 className="font-display text-5xl leading-none md:text-6xl">
              {t("homePage.types.heading")}
            </h2>
            <p className="max-w-md text-[15px] text-muted-foreground">{t("homePage.types.lead")}</p>
          </Reveal>
          <ol className="divide-y divide-border border-y border-border">
            {productTypes.map((t, i) => (
              <li key={t.id}>
                <Link
                  to="/products/$slug"
                  params={{ slug: t.slug }}
                  className="group grid grid-cols-[3rem_1fr_auto] items-center gap-6 py-7 md:grid-cols-[5rem_1fr_1fr_auto]"
                >
                  <span className="font-display text-xl text-kraft">
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  <span className="font-display text-3xl transition group-hover:translate-x-2 md:text-4xl">
                    {tx(t.name)}
                  </span>
                  <span className="hidden text-[14px] text-muted-foreground md:block">
                    {tx(t.tagline)}
                  </span>
                  <ArrowRight className="size-4 text-muted-foreground transition group-hover:translate-x-1 group-hover:text-foreground" />
                </Link>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* Featured story */}
      {ev && (
        <section className="mx-auto max-w-[1280px] px-6 py-28 lg:px-12">
          <Reveal className="grid gap-12 md:grid-cols-2 md:items-center">
            <Parallax strength={60} className="aspect-[4/5] w-full">
              <ResponsiveImage
                coverRatio="4/5"
                sizes="(min-width: 1280px) 636.16px, (min-width: 1024px) calc((100vw - 144px) / 2 * 1.12), (min-width: 768px) calc((100vw - 96px) / 2 * 1.12), calc((100vw - 48px) * 1.12)"
                src={ev.image}
                alt={tx(ev.name)}
                loading="lazy"
                className="h-full w-full object-cover"
              />
            </Parallax>
            <div>
              <p className="eyebrow">{t("homePage.story.eyebrow")}</p>
              <h2 className="mt-5 font-display text-5xl leading-[1.02] md:text-6xl">
                {t("homePage.story.firstLine")}
                <br />
                <em className="text-kraft">{t("homePage.story.accentLine")}</em>
              </h2>
              <p className="mt-6 max-w-md text-[15px] leading-relaxed text-muted-foreground">
                {tx(ev.intro)}
              </p>
              <div className="mt-10 grid grid-cols-2 gap-4">
                {evProducts.map((p, i) => (
                  <CatalogueCard key={p.slug} product={p} index={i} />
                ))}
              </div>
              <Link
                to="/collections/$slug"
                params={{ slug: ev.slug }}
                className="mt-10 inline-flex items-center gap-2 text-[12px] font-medium uppercase tracking-[0.22em] underline underline-offset-8"
              >
                {t("homePage.story.explore")}
                <ArrowRight className="size-3.5" />
              </Link>
            </div>
          </Reveal>
        </section>
      )}

      {/* Gifts by occasion */}
      {cards && (
        <section className="mx-auto max-w-[1280px] px-5 py-24 sm:px-6 lg:px-12">
          <Reveal className="mb-10 grid gap-4 md:grid-cols-2 md:items-end">
            <div>
              <p className="eyebrow">{t("homePage.occasion.eyebrow")}</p>
              <h2 className="mt-3 font-display text-4xl leading-none md:text-6xl">
                {t("homePage.occasion.heading")}
              </h2>
            </div>
            <p className="max-w-md text-[15px] text-muted-foreground md:justify-self-end">
              {t("homePage.occasion.lead")}
            </p>
          </Reveal>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {selectOptions("occasion").map((o, i) => {
              const n = products.filter((p) => p.occasion === o.value).length;
              return (
                <Reveal key={o.value} variant="paper" delay={(i % 4) * 80}>
                  <Link
                    to="/collections/$slug"
                    params={{ slug: cards.slug }}
                    hash={o.value}
                    className={`group flex h-full min-h-32 flex-col justify-between border border-border p-4 transition duration-500 hover:-translate-y-1 hover:shadow-paper sm:p-5 ${n ? "bg-card" : "bg-transparent"}`}
                  >
                    <span className="font-display text-sm text-kraft">
                      {String(i + 1).padStart(2, "0")}
                    </span>
                    <span>
                      <span className="block font-display text-2xl leading-tight">
                        {text(o.label, language)}
                      </span>
                      <span className="mt-1 block text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
                        {n
                          ? t("homePage.occasion.count", { count: n })
                          : t("homePage.occasion.comingSoon")}
                      </span>
                    </span>
                  </Link>
                </Reveal>
              );
            })}
          </div>
        </section>
      )}

      {/* Real life photos */}
      {realLife.length > 0 && (
        <section className="bg-foreground py-24 text-background">
          <Reveal className="mx-auto mb-10 max-w-[1280px] px-5 sm:px-6 lg:px-12">
            <p className="text-[11px] font-medium uppercase tracking-[0.24em] text-background/60">
              {t("homePage.photos.eyebrow")}
            </p>
            <h2 className="mt-3 font-display text-4xl leading-none md:text-6xl">
              {t("homePage.photos.heading")}
            </h2>
          </Reveal>
          <div className="no-scrollbar flex snap-x snap-mandatory gap-4 overflow-x-auto px-5 sm:px-6 lg:px-12">
            {realLife.map((p, i) => (
              <Reveal
                key={p.slug}
                variant="paper"
                delay={(i % 4) * 90}
                className="w-[70vw] shrink-0 snap-start sm:w-[38vw] lg:w-[22vw]"
              >
                <Link
                  to="/products/$slug"
                  params={{ slug: p.slug }}
                  className="group block overflow-hidden"
                >
                  <ResponsiveImage
                    coverRatio="4/5"
                    sizes="(min-width: 1024px) 22vw, (min-width: 640px) 38vw, 70vw"
                    src={p.images[1]}
                    alt={t("homePage.photos.alt", { name: productText(p.name) })}
                    loading="lazy"
                    className="aspect-[4/5] w-full object-cover transition duration-1000 ease-out group-hover:scale-[1.05]"
                  />
                  <span className="mt-3 block font-display text-xl">{productText(p.name)}</span>
                </Link>
              </Reveal>
            ))}
          </div>
        </section>
      )}

      {/* About */}
      <section className="border-t border-border">
        <Reveal className="mx-auto max-w-3xl px-6 py-28 text-center">
          <p className="eyebrow">{t("homePage.about.eyebrow")}</p>
          <p className="mt-6 font-display text-3xl leading-snug md:text-4xl">
            {t("homePage.about.body")}
          </p>
          <Link
            to="/about"
            className="mt-10 inline-block text-[12px] font-medium uppercase tracking-[0.22em] underline underline-offset-8"
          >
            {t("homePage.about.action")}
          </Link>
        </Reveal>
      </section>

      <ContactBand />
    </PageShell>
  );
}
