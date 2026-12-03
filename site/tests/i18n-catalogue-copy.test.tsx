import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { fireEvent, render, screen } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { createLocaleCache, seoContextFor, translatorFor } from "@/lib/i18n";
import { staticHead, notFoundHead } from "@/lib/seo";
import { localePublication, site } from "@/platform/site";
import { seoSnapshotMessages } from "@/platform/seo-messages";
import { STATIC_SEO_KEYS } from "../../backend/src/seo/model";
import { AnalyticsPrivacyControl } from "@/components/analytics-privacy-control";
import { PaperPlaceholder } from "@/components/brand/paper-placeholder";
import { ANALYTICS_OPT_OUT_KEY } from "@/lib/analytics-privacy";
import { collections } from "@/data/catalogue";

const en: Record<string, string> = JSON.parse(readFileSync("site/locales/en.json", "utf8"));
const vi: Record<string, string> = JSON.parse(readFileSync("site/locales/vi.json", "utf8"));
const prefixes = [
  "home",
  "about",
  "products",
  "product",
  "collection",
  "collections",
  "blog",
  "apiTest",
  "notFound",
  "error",
  "privacy",
  "gallery",
  "placeholder",
  "magnifier",
  "heroSlides",
];
const ownedKeys = Object.keys(vi).filter((key) =>
  prefixes.some((prefix) => key.startsWith(prefix + ".")),
);
const placeholders = (value: string) =>
  [...value.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();

describe("English catalogue, SEO and remaining UI copy", () => {
  it("uses seed EN collection names in listing metadata and related headings", async () => {
    const t = translatorFor(await createLocaleCache().get("en"));
    const names = ["Explore Vietnam", "Vietnamese Food", "Ao Dai", "Greeting Cards"];
    expect(
      collections.filter(({ name }) => names.includes(name.en)).map(({ name }) => name.en),
    ).toEqual(names);
    expect(t("collections.metaDescription")).toBe(
      `Seven stories from ${site.name}: Explore Vietnam, Vietnamese Food, Ao Dai, Greeting Cards, and more.`,
    );
    for (const { name } of collections)
      expect(t("product.related", { name: name.en })).toBe(`More from the ${name.en} collection`);
  });

  it("covers 95 UI keys including the blog fallback label with matching dictionary/plural structure", () => {
    expect(ownedKeys).toHaveLength(95);
    expect(en["blog.inVietnamese"]).toBe("In Vietnamese");
    expect(Object.keys(en).sort()).toEqual(Object.keys(vi).sort());
    expect(ownedKeys.map((key) => en[key]).join(" ")).not.toMatch(
      /\b(?:add to cart|buy now|in stock|free shipping)\b/i,
    );
  });

  it.each(ownedKeys)("supplies meaningful raw English and intact interpolation: %s", (key) => {
    expect(en[key].trim(), key).not.toBe("");
    expect(en[key], key).not.toMatch(/\b(?:TODO|TBD)\b|^EN_|^\.\.\.$/i);
    expect(en[key].replace(/\{\w+\}/g, ""), key).toMatch(/[a-z]/i);
    expect(placeholders(en[key]), key).toEqual(placeholders(vi[key]));
  });

  it("supplies all 18 raw SEO projection fields rather than relying on VI fallback", () => {
    const projected = seoSnapshotMessages(en, STATIC_SEO_KEYS);
    expect(Object.keys(projected).sort()).toEqual(
      [
        "home.title",
        "home.description",
        "about.title",
        "about.description",
        "contact.title",
        "contact.description",
        "products.metaTitle",
        "products.metaDescription",
        "collections.metaTitle",
        "collections.metaDescription",
        "blog.metaTitle",
        "blog.metaDescription",
        "notFound.metaTitle",
        "blog.notFoundMetaTitle",
        "products.heading",
        "collection.metaTitle",
        "nav.collections",
        "nav.journal",
      ].sort(),
    );
    for (const [key, text] of Object.entries(projected))
      expect(text.replace(/\{\w+\}/g, "").trim(), key).toMatch(/[a-z]/i);
  });

  it.each([0, 1, 24])(
    "uses grammatical count-neutral results for %s products/designs",
    async (count) => {
      const t = translatorFor(await createLocaleCache().get("en"));
      expect(t("products.showing", { shown: count, total: 74 })).toBe(`Showing ${count} of 74`);
      expect(t("products.filterApply", { count })).toBe(`Show results (${count})`);
      expect(t("collection.count", { count })).toBe(`${count} in this collection`);
      expect(t("collection.groupCount", { count })).toBe(`${count} to explore`);
      expect(t("collections.count", { count })).toBe(`${count} to explore`);
    },
  );

  it("interpolates real names, image numbers and diagnostic failures without losing names", async () => {
    const t = translatorFor(await createLocaleCache().get("en"));
    expect(t("collection.metaTitle", { name: "Áo dài" })).toBe(
      `Áo dài — A ${site.name} collection`,
    );
    expect(t("product.related", { name: "Khám phá Việt Nam" })).toBe(
      "More from the Khám phá Việt Nam collection",
    );
    expect(t("gallery.fullscreenImage", { number: 12 })).toBe("View image 12 full screen");
    expect(t("apiTest.error", { error: "HTTP 503" })).toBe("Connection error: HTTP 503");
    expect(t("apiTest.loading")).toBe("Connecting to the API…");
    expect(t("product.notFoundLead")).toBe("This product doesn't exist or has moved.");
    expect(t("error.retry")).toBe("Try again");
  });

  it("renders missing-image and privacy controls with EN copy and preserved retention facts", async () => {
    const instance = await createLocaleCache().get("en");
    localStorage.removeItem(ANALYTICS_OPT_OUT_KEY);
    const view = render(
      <I18nextProvider i18n={instance}>
        <PaperPlaceholder label="Bún bò Huế" />
        <AnalyticsPrivacyControl />
      </I18nextProvider>,
    );
    try {
      expect(screen.getByRole("img", { name: "Bún bò Huế — image coming soon" })).toHaveTextContent(
        "Image coming soon",
      );
      expect(screen.getByText(/uses a first-party cookie for up to 90 days/)).toHaveTextContent(
        "not your precise location or form contents",
      );
      expect(screen.getByText(/Previously recorded history is retained/)).toHaveTextContent(
        "sign-in cookies are not affected",
      );
      const tracking = screen.getByRole("checkbox", {
        name: "Allow page and product interest tracking",
      });
      expect(tracking).toBeChecked();
      fireEvent.click(tracking);
      expect(tracking).not.toBeChecked();
    } finally {
      view.unmount();
      localStorage.removeItem(ANALYTICS_OPT_OUT_KEY);
    }
  });

  it("publishes eligible real EN metadata while keeping missing and untranslated blog heads protected", async () => {
    const cache = createLocaleCache();
    await Promise.all([cache.get("en"), cache.get("vi")]);
    expect(localePublication.indexableLocales).toEqual(["vi", "en"]);
    expect([...localePublication.readyStaticPaths.en].sort()).toEqual([
      "/",
      "/about",
      "/blog",
      "/collections",
      "/contact",
      "/products",
    ]);
    for (const [path, title] of [
      ["/products", `Products${site.seo.titleSuffix}`],
      ["/about", `About ${site.name} — Touch your heart`],
    ] as const) {
      const head = staticHead(
        seoContextFor({ locale: "en", localeCache: cache, seoPath: "/en" + path }),
        path,
      );
      expect(head.meta).toContainEqual({ title });
      expect(head.meta.some((meta) => meta.name === "robots")).toBe(false);
      expect(head.links.filter((link) => link.rel === "alternate")).toEqual([
        { rel: "alternate", hrefLang: "vi", href: site.url + path },
        { rel: "alternate", hrefLang: "en", href: site.url + "/en" + path },
        { rel: "alternate", hrefLang: "x-default", href: site.url + path },
      ]);
    }
    const missing = notFoundHead(
      seoContextFor({ locale: "en", localeCache: cache }),
      "/en/missing",
    );
    expect(missing.meta).toContainEqual({ title: `Page not found${site.seo.titleSuffix}` });
    expect(missing.meta).toContainEqual({ name: "robots", content: "noindex, follow" });
    const blog = staticHead(
      seoContextFor({ locale: "en", localeCache: cache, seoPath: "/en/blog?page=2" }),
      "/blog",
      [],
      [],
      2,
    );
    expect(blog.meta).toContainEqual({ title: translatorFor(cache.read("vi"))("blog.metaTitle") });
    expect(blog.meta).toContainEqual({ property: "og:locale", content: "vi_VN" });
    expect(blog.links).toContainEqual({ rel: "canonical", href: site.url + "/blog?page=2" });
    expect(blog.links.filter((link) => link.rel === "alternate")).toEqual([]);
  });
});
