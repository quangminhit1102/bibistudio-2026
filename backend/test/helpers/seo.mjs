import { fileURLToPath } from "node:url";
import { createAuthFixture } from "./auth.mjs";
import { migrateContent } from "../../dist/content/schema.js";
import { seedContent, SYSTEM_AUTHOR_ID } from "../../dist/content/seed.js";
import { loadSiteConfig, loadSiteMessages } from "../../../scripts/site-html.mjs";
import { makeSeoSite } from "../../../scripts/seo-site.mjs";

export function localizedSeoSite(site, published = false) {
  const variant = {
    locale: "en",
    ogLocale: "en_US",
    messages: {
      ...site.messages,
      "products.heading": "English products",
      "collection.metaTitle": "English collection {name}",
      "nav.collections": "English collections",
      "blog.notFoundMetaTitle": "English article missing",
    },
    staticPages: Object.fromEntries(
      Object.entries(site.staticPages).map(([path, page]) => [
        path,
        { ...page, title: "English " + page.title, description: "English " + page.description },
      ]),
    ),
    notFound: { title: "English missing", description: site.notFound.description },
  };
  return {
    ...site,
    foundationLocales: { defaultLocale: "vi", locales: ["vi", "en"] },
    localeVariants: {
      vi: {
        locale: "vi",
        ogLocale: "vi_VN",
        messages: site.messages,
        staticPages: site.staticPages,
        notFound: site.notFound,
      },
      en: variant,
    },
    localePublication: {
      indexableLocales: published ? ["vi", "en"] : ["vi"],
      readyStaticPaths: { en: ["/", "/products", "/collections", "/about", "/contact"] },
    },
  };
}

export async function createSeoFixture(t, { productCount = 2, postCount = 2 } = {}) {
  const { pool, clock } = await createAuthFixture(t, { visitorHistory: false });
  await migrateContent(pool, fileURLToPath(new URL("../../content-migrations", import.meta.url)));
  const config = await loadSiteConfig("tests/fixtures/site-blank");
  const site = makeSeoSite(
    { ...config, url: "https://example.test" },
    await loadSiteMessages("tests/fixtures/site-blank"),
    {},
  );
  const number = (index) => String(index).padStart(3, "0");
  await seedContent(pool, {
    productTypes: [
      {
        code: "paper-code",
        slug: "paper",
        name: "Paper",
        description: "Type description",
        translations: { vi: { plural: "Paper goods" } },
        image: "/type.webp",
      },
    ],
    productCategories: [
      {
        slug: "stories",
        name: "Stories",
        description: "Collection intro",
        image: "/collection.webp",
      },
    ],
    contentCategories: [],
    products: Array.from({ length: productCount }, (_, index) => ({
      productCode: number(index),
      slug: "p-" + number(index),
      name: "Product " + number(index),
      description: "Description " + number(index),
      shortDescription: "Short " + number(index),
      productType: "paper-code",
      collection: "stories",
      imageIds: ["/db/p-" + number(index) + ".webp"],
      sortOrder: index + 1,
    })),
    posts: Array.from({ length: postCount }, (_, index) => ({
      slug: "post-" + number(index),
      title: "Post " + number(index),
      excerpt: "Excerpt " + number(index),
      content: "<p>Body</p>",
      publishAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)),
      imageId: "/db/post-" + number(index) + ".jpg",
    })),
  });
  await pool.query("UPDATE users SET display_name=? WHERE id=?", ["Test author", SYSTEM_AUTHOR_ID]);
  return { pool, site, clock };
}
