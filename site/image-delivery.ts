export default {
  kinds: {
    home: "home",
    products: "card",
    productType: "card",
    product: "product",
    collections: "collections",
    collection: "collection",
    article: "article",
    about: "about",
  },
  paths: { "/collections/explore-vietnam": "feature" },
  policies: {
    home: {
      source: "site/assets/hero-desk.jpg",
      sizes:
        "(min-width: 1024px) max(65.34vw, calc((100svh - 77px) * {wide})), max(112vw, {narrow}vh)",
      ratios: { wide: 1.12, narrow: 56 },
    },
    card: {
      scope: "catalogue",
      sizes:
        "(min-width: 1280px) 373.34px, (min-width: 1024px) calc((100vw - 160px) / 3), (min-width: 768px) calc((100vw - 80px) / 2), (min-width: 640px) calc((100vw - 68px) / 2), calc((100vw - 64px) / 2)",
    },
    product: { scope: "catalogue", original: true, sizes: "100vw" },
    collections: {
      scope: "collections",
      coverRatio: "5/4",
      sizes:
        "(min-width: 1280px) 576px, (min-width: 1024px) calc((100vw - 128px) / 2), (min-width: 768px) calc((100vw - 80px) / 2), calc(100vw - 48px)",
    },
    collection: {
      scope: "collections",
      coverRatio: "4/5",
      sizes:
        "(min-width: 1280px) 568px, (min-width: 1024px) calc((100vw - 144px) / 2), (min-width: 768px) calc((100vw - 96px) / 2), calc(100vw - 48px)",
    },
    feature: {
      scope: "collections",
      ratios: { height: 60 },
      sizes: "(min-width: 1024px) max(58.34vw, {height}vh), max(100vw, {height}vh)",
    },
    article: { scope: "journal", coverRatio: "21/9", sizes: "(min-width: 1400px) 1400px, 100vw" },
    about: {
      source: "site/assets/about/watercolor-notebook-collection.webp",
      sizes:
        "(min-width: 1280px) 1184px, (min-width: 1024px) calc(100vw - 96px), (min-width: 640px) calc(100vw - 48px), calc(100vw - 40px)",
    },
  },
};
