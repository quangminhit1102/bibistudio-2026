import { readFile } from "node:fs/promises";
import {
  buildContentImageOverrides,
  buildContentSeed,
  readCatalogueAssets,
} from "../scripts/generate-content-seed.mjs";

const catalogue = await readFile(new URL("../src/data/catalogue.ts", import.meta.url), "utf8");
const blog = await readFile(new URL("../src/data/blog.ts", import.meta.url), "utf8");
const assets = await readCatalogueAssets(catalogue);
const { products, productCategories } = buildContentSeed(catalogue, blog, assets);
const imageOverrides = buildContentImageOverrides(catalogue, blog, assets);
const sources = (urls: string[]) => [...new Set(urls.filter(Boolean).map((url) => `public${url}`))];
const covers = productCategories.map(
  (category) => imageOverrides[`collection:${category.slug}`] ?? category.image,
);
const homeProducts = [
  ...products
    .filter((product) => product.collection === "explore-vietnam")
    .slice(0, 4)
    .flatMap((product) => product.imageIds.slice(0, 2)),
  ...products
    .filter((product) => product.featured && product.imageIds.length)
    .slice(0, 10)
    .flatMap((product) => product.imageIds.slice(0, 2)),
  ...products
    .filter((product) => product.imageIds.length > 1)
    .slice(0, 8)
    .map((product) => product.imageIds[1]),
];

export default {
  publicPaths: { "/share-home.jpg": "site/assets/hero-desk.jpg" },
  widths: [480, 768, 1280, 1920],
  quality: { avif: 60, webp: 82 },
  scopes: {
    home: ["site/assets/hero-desk.jpg", ...sources([...covers, ...homeProducts])],
    ...Object.fromEntries(
      productCategories.map((category, index) => [
        `collection:${category.slug}`,
        sources([
          covers[index],
          covers[(index + 1) % covers.length],
          ...products
            .filter((product) => product.collection === category.slug)
            .flatMap((product) => product.imageIds.slice(0, 2)),
        ]),
      ]),
    ),
    about: [
      "site/assets/about/",
      "public/catalogue/collection-explore-vietnam.webp",
      "public/catalogue/notebook-ca-phe.webp",
      "public/catalogue/card-hoi-an.webp",
      "public/catalogue/magnet-ho-guom.webp",
    ],
    catalogue: ["public/catalogue/"],
    collections: [
      "public/catalogue/collection-",
      "public/catalogue/motivation-notebooks-main.jpeg",
      "public/catalogue/greeting-cards-main.jpg",
      "public/catalogue/pressed-flower-cards-main.jpg",
    ],
    journal: ["public/journal/"],
  } as Record<string, string[]>,
  images: [
    "site/assets/hero-desk.jpg",
    "site/assets/about/watercolor-notebook-collection.webp",
    "site/assets/about/illustrated-postcard-collection.webp",
    "public/catalogue/about-brand-world.webp",
    "public/catalogue/about-product-table.webp",
    "public/catalogue/card-buu-dien.webp",
    "public/catalogue/card-da-nang.webp",
    "public/catalogue/card-ha-noi.webp",
    "public/catalogue/card-hoi-an.webp",
    "public/catalogue/card-hue.webp",
    "public/catalogue/card-saigon.webp",
    "public/catalogue/collection-ao-dai.webp",
    "public/catalogue/collection-explore-vietnam.webp",
    "public/catalogue/collection-notebooks.webp",
    "public/catalogue/collection-vietnamese-food.webp",
    "public/catalogue/greeting-cards-main.jpg",
    "public/catalogue/magnet-ben-bach-dang.webp",
    "public/catalogue/magnet-cau-rong.webp",
    "public/catalogue/magnet-cau-vang.webp",
    "public/catalogue/magnet-cho-ben-thanh.webp",
    "public/catalogue/magnet-ho-guom.webp",
    "public/catalogue/magnet-nha-tho-duc-ba.webp",
    "public/catalogue/magnet-pho-co-ha-noi.webp",
    "public/catalogue/magnet-tan-dinh.webp",
    "public/catalogue/motivation-be-happy.jpeg",
    "public/catalogue/motivation-ca-phe-nguoi-thuong.jpeg",
    "public/catalogue/motivation-choose-happy.jpeg",
    "public/catalogue/motivation-do-what-you-love-colour.jpeg",
    "public/catalogue/motivation-do-what-you-love.jpeg",
    "public/catalogue/motivation-dream-big.jpeg",
    "public/catalogue/motivation-enjoy-today.jpeg",
    "public/catalogue/motivation-life-is-too-short.jpeg",
    "public/catalogue/motivation-life-laughing.jpeg",
    "public/catalogue/motivation-love-yourself.jpeg",
    "public/catalogue/motivation-notebooks-main.jpeg",
    "public/catalogue/motivation-sun-will-rise.jpeg",
    "public/catalogue/motivation-trai-dat-tron.jpeg",
    "public/catalogue/motivation-walk-fly.jpeg",
    "public/catalogue/motivation-youre-beautiful.jpeg",
    "public/catalogue/notebook-banh-mi-detail.webp",
    "public/catalogue/notebook-banh-mi.webp",
    "public/catalogue/notebook-banh-xeo-detail.webp",
    "public/catalogue/notebook-banh-xeo.webp",
    "public/catalogue/notebook-bun-bo-hue-detail.webp",
    "public/catalogue/notebook-bun-bo-hue.webp",
    "public/catalogue/notebook-bun-cha-detail.webp",
    "public/catalogue/notebook-bun-cha.webp",
    "public/catalogue/notebook-ca-phe-detail.webp",
    "public/catalogue/notebook-ca-phe.webp",
    "public/catalogue/notebook-cho-ben-thanh.webp",
    "public/catalogue/notebook-com-tam-detail.webp",
    "public/catalogue/notebook-com-tam.webp",
    "public/catalogue/notebook-da-nang-detail.webp",
    "public/catalogue/notebook-da-nang.webp",
    "public/catalogue/notebook-goi-cuon-detail.webp",
    "public/catalogue/notebook-goi-cuon.webp",
    "public/catalogue/notebook-ha-giang-detail.webp",
    "public/catalogue/notebook-ha-giang.webp",
    "public/catalogue/notebook-hu-tieu-detail.webp",
    "public/catalogue/notebook-hu-tieu.webp",
    "public/catalogue/notebook-landmark-81.webp",
    "public/catalogue/notebook-map-ca-mau-mockup.webp",
    "public/catalogue/notebook-map-da-lat-mockup.webp",
    "public/catalogue/notebook-map-da-nang-mockup.webp",
    "public/catalogue/notebook-map-ha-giang-mockup.webp",
    "public/catalogue/notebook-map-ha-noi-mockup.webp",
    "public/catalogue/notebook-map-hoi-an-mockup.webp",
    "public/catalogue/notebook-map-hue-mockup.webp",
    "public/catalogue/notebook-map-nha-trang-mockup.webp",
    "public/catalogue/notebook-map-phu-quoc-mockup.webp",
    "public/catalogue/notebook-map-phu-yen-mockup.webp",
    "public/catalogue/notebook-map-quang-ninh-mockup.webp",
    "public/catalogue/notebook-map-sai-gon-mockup.webp",
    "public/catalogue/notebook-map-viet-nam-mockup.webp",
    "public/catalogue/notebook-nguyen-hue.webp",
    "public/catalogue/notebook-nha-hat.webp",
    "public/catalogue/notebook-nha-tho-duc-ba.webp",
    "public/catalogue/notebook-sai-gon-map-detail.webp",
    "public/catalogue/notebook-sai-gon-map.webp",
    "public/catalogue/notebook-tra-da-detail.webp",
    "public/catalogue/notebook-tra-da.webp",
    "public/catalogue/notebook-ubnd.webp",
    "public/catalogue/pressed-flower-cards-main.jpg",
    "public/catalogue/womens-day-apron-bouquet.jpg",
    "public/catalogue/womens-day-blue-floral.jpg",
    "public/catalogue/womens-day-daisy-frame.jpg",
    "public/catalogue/womens-day-floral-border.jpg",
    "public/catalogue/womens-day-flower-envelope.jpg",
    "public/catalogue/womens-day-hearts.jpg",
    "public/catalogue/womens-day-moon-bouquet.jpg",
    "public/catalogue/womens-day-pink-garden.jpg",
    "public/catalogue/womens-day-striped-vase.jpg",
    "public/catalogue/womens-day-tulip-envelope.jpg",
    "public/catalogue/womens-day-vase-sunset.jpg",
    "public/catalogue/womens-day-wreath-ribbon.jpg",
    "public/journal/bullet-journal.jpg",
    "public/journal/choosing-notebook.jpg",
    "public/journal/handmade-gift.jpg",
    "public/journal/notebook-purpose.jpg",
    "public/journal/pen-care.jpg",
    "public/journal/pen-guide.jpg",
    "public/journal/scrapbook.jpg",
    "public/journal/september-journal.jpg",
    "public/journal/slow-writing.jpg",
    "public/journal/study-desk.jpg",
  ],
};
