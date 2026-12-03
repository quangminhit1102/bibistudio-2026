import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createLocaleCache, translatorFor } from "@/lib/i18n";
import { localePublication, site } from "@/platform/site";

const en: Record<string, string> = JSON.parse(readFileSync("site/locales/en.json", "utf8"));
const vi: Record<string, string> = JSON.parse(readFileSync("site/locales/vi.json", "utf8"));

const ownedKeys = [
  "nav.home",
  "nav.products",
  "nav.collections",
  "nav.journal",
  "nav.about",
  "nav.contact",
  "header.productTypes",
  "header.viewAll",
  "header.openMenu",
  "header.closeMenu",
  "header.home",
  "header.mainNav",
  "header.mobileNav",
  "header.call",
  "footer.sloganStart",
  "footer.sloganAccent",
  "footer.sloganEnd",
  "footer.about",
  "footer.story",
  "footer.map",
  "footer.apiTest",
  "search.open",
  "search.placeholder",
  "search.keyword",
  "search.close",
  "search.results",
  "search.empty",
  "card.featured",
  "card.empty",
  "contact.phone",
  "contact.email",
  "contact.title",
  "contact.description",
  "contactBand.title",
  "contactBand.accent",
  "contactBand.text",
  "contactBand.action",
  "productBar.message",
  "productBar.copied",
  "productBar.about",
  "productBar.call",
  "productBar.chat",
  "floating.label",
  "floating.call",
  "floating.phone",
  "floating.zalo",
  "floating.facebook",
  "floating.messenger",
  "backToTop",
  "language.heading",
  "language.soon",
  "language.vietnamese",
  "language.english",
  "language.viShort",
  "language.enShort",
  "language.headerSoon",
  "close",
  "goHome",
  "pagination.page",
  "pagination.label",
] as const;
const prefixes = [
  "nav",
  "header",
  "footer",
  "search",
  "card",
  "contact",
  "contactBand",
  "productBar",
  "floating",
  "backToTop",
  "language",
  "close",
  "goHome",
  "pagination",
];
const placeholders = (text: string) =>
  [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();

describe("shared English chrome copy", () => {
  it("owns exactly the planned 60 keys without changing the dictionary or plural key structure", () => {
    expect(ownedKeys).toHaveLength(60);
    expect(new Set(ownedKeys).size).toBe(60);
    expect(Object.keys(en).sort()).toEqual(Object.keys(vi).sort());
    expect(
      Object.keys(en)
        .filter((key) => prefixes.some((prefix) => key === prefix || key.startsWith(prefix + ".")))
        .sort(),
    ).toEqual([...ownedKeys].sort());
  });

  it.each(ownedKeys)("has meaningful raw English and intact placeholders: %s", (key) => {
    expect(en[key].trim(), key).not.toBe("");
    expect(en[key], key).not.toMatch(/\b(?:TODO|TBD)\b|^EN_|^\.\.\.$/i);
    expect(en[key], key).not.toBe(key);
    expect(en[key].replace(/\{\w+\}/g, ""), key).toMatch(/[a-z]/i);
    expect(placeholders(en[key]), key).toEqual(placeholders(vi[key]));
  });

  it.each([0, 1, 12])("uses a count-neutral English search label for %s results", async (count) => {
    const t = translatorFor(await createLocaleCache().get("en"));
    expect(t("search.results", { count })).toBe(`Results: ${count}`);
    expect(t("pagination.page", { page: count + 1 })).toBe(`Page ${count + 1}`);
  });

  it("preserves the brand, Vietnamese place name and product name in English inquiries", async () => {
    const t = translatorFor(await createLocaleCache().get("en"));
    expect(t("productBar.message", { name: "Bún Bò Huế notebook" })).toBe(
      `Hi ${site.name}, I'm interested in "Bún Bò Huế notebook".`,
    );
    expect(t("header.home")).toBe(`${site.name} — Home`);
    expect(t("floating.phone")).toBe(`Phone: ${site.contact.phoneDisplay}`);
    expect(t("contact.description")).toBe(
      `Contact ${site.name} or find us at Đường sách Nguyễn Văn Bình, Quận 1, TP. Hồ Chí Minh (Ben Nghe Ward, District 1, Ho Chi Minh City).`,
    );
    expect(t("contact.description").length).toBeLessThanOrEqual(160);
    expect(t("contact.description")).not.toContain("on the map");
    expect(t("search.placeholder")).toBe("Search notebooks, cards, magnets…");
    expect(t("floating.label")).toBe("Order inquiries");
    expect(t("footer.map")).toBe(`${site.name} on the map`);
    expect(localePublication.indexableLocales).toEqual(["vi"]);
  });
});
