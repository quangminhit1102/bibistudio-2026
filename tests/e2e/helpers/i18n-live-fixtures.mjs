export function addI18nLiveFixtures(seed) {
  const products = [
    ["complete", "LIVE English notebook", "LIVE English long description.", true],
    ["partial", "LIVE Partial notebook", "", false],
    ["empty", "", "", false],
    ["whitespace", "  ", " \n ", false],
    ["sổ-tay-đặc-biệt", "LIVE Unicode notebook", "LIVE Unicode long description.", true],
  ].map(([key, nameEn, descriptionEn, ready], index) => ({
    productCode: String(942000 + index),
    slug: "i18n-live-product-" + key,
    name: "VI live " + key,
    description: "VI live body " + key,
    nameEn,
    descriptionEn,
    productType: "i18n-live-complete",
    collection: "i18n-live-complete",
    status: "published",
    imageIds: seed.products[0].imageIds,
    imageAltVi: "VI live photograph",
    imageAltEn: "",
    featured: true,
    sortOrder: -100 + index,
    ready,
  }));
  const taxonomies = ["complete", "partial", "empty"].map((key) => ({
    key,
    slug: "i18n-live-" + key,
    ready: key === "complete",
  }));
  for (const { key, slug, ready } of taxonomies) {
    seed.productTypes.push({
      code: slug,
      slug,
      name: "VI live type " + key,
      description: "VI live type story " + key,
      translations:
        key === "empty"
          ? {}
          : {
              en: {
                name: "LIVE Type " + key,
                plural: "LIVE Types " + key,
                tagline: ready ? "LIVE English type story." : "   ",
              },
            },
    });
    seed.productCategories.push({
      slug,
      name: "VI live collection " + key,
      description: "VI live collection story " + key,
      translations:
        key === "empty"
          ? {}
          : {
              en: {
                name: "LIVE Collection " + key,
                intro: ready ? "LIVE English collection story." : "  ",
              },
            },
    });
  }
  seed.products.push(...products, {
    ...products[0],
    productCode: "942099",
    slug: taxonomies[0].slug,
    name: "VI collision product must not win",
    nameEn: "LIVE collision product must not win",
  });
  const posts = [
    {
      vi: {
        slug: "ready-english-head",
        title: "Bài đã dịch",
        excerpt: "Tóm tắt",
        content: JSON.stringify({
          format: "html-v1",
          html: "<h2>Nội dung</h2><p>Bài tiếng Việt.</p>",
        }),
        status: "published",
      },
      en: {
        titleEn: "A translated story",
        excerptEn: "English summary",
        contentEn: JSON.stringify({
          format: "html-v1",
          html: "<h2>English content</h2><p>A real English story.</p>",
        }),
        seoTitleEn: "A translated story",
        seoDescriptionEn: "English summary",
      },
    },
  ];
  return { seed, products, taxonomies, posts };
}
