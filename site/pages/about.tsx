// BiBi Studio's about page.
import { LocalizedLink as Link } from "@/components/localized-link";
import { useSiteTranslation } from "@/lib/use-site-translation";
import { PageShell, PageIntro } from "@/components/page-shell";
import { Reveal } from "@/components/brand/reveal";
import { ContactBand } from "@/components/contact-cta";
import notebookCollectionImage from "../assets/about/watercolor-notebook-collection.webp";
import postcardCollectionImage from "../assets/about/illustrated-postcard-collection.webp";
import { ResponsiveImage, ResponsiveImages } from "@/components/ui/responsive-image";
import imageManifest from "@/lib/responsive-manifest?scope=about";

export default function AboutPage() {
  return (
    <ResponsiveImages.Provider value={imageManifest}>
      <AboutContent />
    </ResponsiveImages.Provider>
  );
}

function AboutContent() {
  const t = useSiteTranslation();
  const values = [
    {
      number: "01",
      title: t("aboutPage.values.story.title"),
      body: t("aboutPage.values.story.body"),
    },
    {
      number: "02",
      title: t("aboutPage.values.craft.title"),
      body: t("aboutPage.values.craft.body"),
    },
    {
      number: "03",
      title: t("aboutPage.values.care.title"),
      body: t("aboutPage.values.care.body"),
    },
  ];

  const steps = [
    {
      id: "gather",
      step: t("aboutPage.steps.gather.label"),
      title: t("aboutPage.steps.gather.title"),
      body: t("aboutPage.steps.gather.body"),
    },
    {
      id: "sketch",
      step: t("aboutPage.steps.sketch.label"),
      title: t("aboutPage.steps.sketch.title"),
      body: t("aboutPage.steps.sketch.body"),
    },
    {
      id: "tell",
      step: t("aboutPage.steps.tell.label"),
      title: t("aboutPage.steps.tell.title"),
      body: t("aboutPage.steps.tell.body"),
    },
    {
      id: "touch",
      step: t("aboutPage.steps.touch.label"),
      title: t("aboutPage.steps.touch.title"),
      body: t("aboutPage.steps.touch.body"),
    },
  ];

  const gallery = [
    {
      src: "/catalogue/collection-explore-vietnam.webp",
      alt: t("aboutPage.gallery.explore.alt"),
      caption: t("aboutPage.gallery.explore.caption"),
    },
    {
      src: "/catalogue/notebook-ca-phe.webp",
      alt: t("aboutPage.gallery.coffee.alt"),
      caption: t("aboutPage.gallery.coffee.caption"),
    },
    {
      src: "/catalogue/card-hoi-an.webp",
      alt: t("aboutPage.gallery.hoiAn.alt"),
      caption: t("aboutPage.gallery.hoiAn.caption"),
    },
    {
      src: "/catalogue/magnet-ho-guom.webp",
      alt: t("aboutPage.gallery.hoGuom.alt"),
      caption: t("aboutPage.gallery.hoGuom.caption"),
    },
  ];
  return (
    <PageShell>
      <PageIntro
        eyebrow={t("aboutPage.intro.eyebrow")}
        title={t("aboutPage.intro.title")}
        lead={t("aboutPage.intro.lead")}
      />

      <section className="mx-auto max-w-[1280px] px-5 sm:px-6 lg:px-12">
        <Reveal>
          <ResponsiveImage
            sizes="(min-width: 1280px) 1184px, (min-width: 1024px) calc(100vw - 96px), (min-width: 640px) calc(100vw - 48px), calc(100vw - 40px)"
            src={notebookCollectionImage}
            alt={t("aboutPage.hero.alt")}
            loading="lazy"
            className="aspect-[16/9] w-full object-cover md:aspect-[21/9]"
          />
        </Reveal>
      </section>

      {/* Câu chuyện */}
      <section className="mx-auto grid max-w-[1280px] gap-12 px-5 py-20 sm:px-6 md:grid-cols-[5fr_7fr] md:py-28 lg:px-12">
        <Reveal>
          <p className="eyebrow">{t("aboutPage.story.eyebrow")}</p>
          <h2 className="mt-4 font-display text-4xl leading-tight md:text-5xl">
            {t("aboutPage.story.heading")}
          </h2>
        </Reveal>
        <Reveal className="space-y-6 text-[15px] leading-relaxed text-muted-foreground" delay={120}>
          <p className="font-display text-2xl italic leading-snug text-foreground">
            {t("aboutPage.story.accent")}
          </p>
          <p>{t("aboutPage.story.memory")}</p>
          <p>{t("aboutPage.story.inspiration")}</p>
          <p>{t("aboutPage.story.slow")}</p>
        </Reveal>
      </section>

      {/* Giá trị */}
      <section className="bg-secondary/60">
        <div className="mx-auto max-w-[1280px] px-5 py-20 sm:px-6 md:py-28 lg:px-12">
          <Reveal className="max-w-2xl">
            <p className="eyebrow">{t("aboutPage.values.eyebrow")}</p>
            <h2 className="mt-4 font-display text-4xl leading-tight md:text-5xl">
              {t("aboutPage.values.heading")}
            </h2>
          </Reveal>
          <div className="mt-14 grid gap-10 md:grid-cols-3 md:gap-8">
            {values.map((v, i) => (
              <Reveal key={v.number} delay={i * 120} className="border-t border-border pt-6">
                <span className="font-display text-3xl text-kraft">{v.number}</span>
                <h3 className="mt-4 text-xl font-medium">{v.title}</h3>
                <p className="mt-3 text-[15px] leading-relaxed text-muted-foreground">{v.body}</p>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      {/* Sản phẩm & câu chuyện */}
      <section className="mx-auto grid max-w-[1280px] gap-12 px-5 py-20 sm:px-6 md:grid-cols-2 md:items-center md:py-28 lg:px-12">
        <Reveal className="overflow-hidden">
          <ResponsiveImage
            coverRatio="4/3"
            sizes="(min-width: 1280px) 568px, (min-width: 1024px) calc((100vw - 144px) / 2), (min-width: 768px) calc((100vw - 96px) / 2), (min-width: 640px) calc(100vw - 48px), calc(100vw - 40px)"
            src={postcardCollectionImage}
            alt={t("aboutPage.products.alt")}
            loading="lazy"
            className="aspect-[4/3] w-full object-cover transition-transform duration-700 ease-out hover:scale-[1.04]"
          />
        </Reveal>
        <Reveal className="space-y-6" delay={120}>
          <p className="eyebrow">{t("aboutPage.products.eyebrow")}</p>
          <h2 className="font-display text-4xl leading-tight md:text-5xl">
            {t("aboutPage.products.heading")}
          </h2>
          <div className="space-y-5 text-[15px] leading-relaxed text-muted-foreground">
            <p>{t("aboutPage.products.kinds")}</p>
            <p>{t("aboutPage.products.memory")}</p>
          </div>
        </Reveal>
      </section>

      {/* Hành trình 4 bước */}
      <section className="bg-secondary/60">
        <div className="mx-auto max-w-[1280px] px-5 py-20 sm:px-6 md:py-28 lg:px-12">
          <Reveal className="max-w-2xl">
            <p className="eyebrow">{t("aboutPage.process.eyebrow")}</p>
            <h2 className="mt-4 font-display text-4xl leading-tight md:text-5xl">
              {t("aboutPage.process.heading")}
            </h2>
          </Reveal>
          <div className="mt-14 grid gap-10 sm:grid-cols-2 md:gap-x-10 lg:grid-cols-4">
            {steps.map((s, i) => (
              <Reveal key={s.id} delay={i * 100} className="border-t border-border pt-6">
                <p className="text-xs font-medium uppercase tracking-[0.2em] text-kraft">
                  {s.step}
                </p>
                <h3 className="mt-3 font-display text-2xl">{s.title}</h3>
                <p className="mt-3 text-[15px] leading-relaxed text-muted-foreground">{s.body}</p>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      {/* Dải ảnh sản phẩm */}
      <section className="mx-auto max-w-[1280px] px-5 py-20 sm:px-6 md:py-28 lg:px-12">
        <Reveal className="max-w-2xl">
          <p className="eyebrow">{t("aboutPage.gallery.eyebrow")}</p>
          <h2 className="mt-4 font-display text-4xl leading-tight md:text-5xl">
            {t("aboutPage.gallery.heading")}
          </h2>
        </Reveal>
        <div className="mt-12 grid grid-cols-2 gap-4 sm:gap-5 lg:grid-cols-4">
          {gallery.map((g, i) => (
            <Reveal key={g.src} delay={i * 100} className="group">
              <div className="overflow-hidden">
                <ResponsiveImage
                  coverRatio="4/5"
                  sizes="(min-width: 1280px) 281px, (min-width: 1024px) calc((100vw - 156px) / 4), (min-width: 640px) calc((100vw - 68px) / 2), calc((100vw - 56px) / 2)"
                  src={g.src}
                  alt={g.alt}
                  loading="lazy"
                  className="aspect-[4/5] w-full object-cover transition-transform duration-700 ease-out group-hover:scale-[1.05]"
                />
              </div>
              <p className="mt-3 text-sm text-muted-foreground">{g.caption}</p>
            </Reveal>
          ))}
        </div>
      </section>

      <Reveal as="section" className="mx-auto max-w-3xl px-5 py-24 text-center sm:px-6 md:py-32">
        <p className="eyebrow">{t("aboutPage.quote.eyebrow")}</p>
        <blockquote className="mt-6 font-display text-3xl italic leading-snug md:text-5xl">
          {t("aboutPage.quote.body")}
        </blockquote>
      </Reveal>

      {/* CTA khám phá */}
      <section className="mx-auto grid max-w-[1280px] gap-4 px-5 pb-24 sm:grid-cols-2 sm:px-6 md:pb-28 lg:px-12">
        <Reveal>
          <Link
            to="/products"
            className="group block border border-border bg-surface px-8 py-10 transition-colors hover:bg-secondary/60 sm:py-12"
          >
            <p className="eyebrow">{t("aboutPage.explore.eyebrow")}</p>
            <span className="mt-3 flex items-center justify-between font-display text-3xl md:text-4xl">
              {t("aboutPage.explore.products")}
              <span
                aria-hidden
                className="text-kraft transition-transform duration-300 group-hover:translate-x-1"
              >
                →
              </span>
            </span>
          </Link>
        </Reveal>
        <Reveal delay={120}>
          <Link
            to="/collections"
            className="group block border border-border bg-surface px-8 py-10 transition-colors hover:bg-secondary/60 sm:py-12"
          >
            <p className="eyebrow">{t("aboutPage.explore.collectionsEyebrow")}</p>
            <span className="mt-3 flex items-center justify-between font-display text-3xl md:text-4xl">
              {t("aboutPage.explore.collections")}
              <span
                aria-hidden
                className="text-kraft transition-transform duration-300 group-hover:translate-x-1"
              >
                →
              </span>
            </span>
          </Link>
        </Reveal>
      </section>

      <ContactBand />
    </PageShell>
  );
}
