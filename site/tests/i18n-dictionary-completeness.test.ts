import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { site } from "@/platform/site";

const vi: Record<string, string> = JSON.parse(readFileSync("site/locales/vi.json", "utf8"));
const groups = [
  {
    count: 63,
    prefixes: [
      "nav",
      "header",
      "footer",
      "search",
      "card",
      "contact",
      "contactBand",
      "productBar",
      "floating",
      "discovery",
      "backToTop",
      "language",
      "close",
      "goHome",
      "pagination",
    ],
  },
  {
    count: 94,
    prefixes: [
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
    ],
  },
  { count: 36, prefixes: ["homePage"] },
  { count: 53, prefixes: ["aboutPage"] },
  { count: 10, prefixes: ["contactPage"] },
];
const placeholders = (value: string) =>
  [...new Set([...value.matchAll(/\{(\w+)\}/g)].map((match) => match[1]))].sort();

describe("completed site dictionaries", () => {
  it("assigns every one of the 254 reviewed keys to exactly one reviewed batch", () => {
    const {
      "blog.inVietnamese": fallbackLabel,
      "hero.previous": previous,
      "hero.next": next,
      "hero.chooseSlide": chooseSlide,
      "hero.pause": pause,
      "hero.play": play,
      "hero.carousel": carousel,
      "hero.slideOf": slideOf,
      ...reviewed
    } = vi;
    expect(fallbackLabel).toBe("Bằng tiếng Việt");
    expect([pause, play]).toEqual(["Tạm dừng", "Phát"]);
    expect([carousel, slideOf]).toEqual(["Nội dung nổi bật", "Trang chiếu {number} / {total}"]);
    expect([previous, next, chooseSlide]).toEqual([
      "Trang chiếu trước",
      "Trang chiếu tiếp theo",
      "Chọn trang chiếu {number}",
    ]);
    const keys = Object.keys(reviewed);
    expect(keys).toHaveLength(256);
    const owned = groups.map((group) =>
      keys.filter((key) =>
        group.prefixes.some((prefix) => key === prefix || key.startsWith(prefix + ".")),
      ),
    );
    expect(owned.map((keys) => keys.length)).toEqual(groups.map((group) => group.count));
    expect(owned.flat().sort()).toEqual(keys.sort());
  });

  it.each(site.locales)(
    "requires complete raw %s copy and exact key/plural/placeholder parity, without display fallback",
    (locale) => {
      const raw: Record<string, string> = JSON.parse(
        readFileSync(`site/locales/${locale}.json`, "utf8"),
      );
      expect(Object.keys(raw).sort()).toEqual(Object.keys(vi).sort());
      for (const [key, value] of Object.entries(raw)) {
        expect(typeof value, key).toBe("string");
        expect(value.trim(), `${locale}:${key}`).not.toBe("");
        expect(value, `${locale}:${key}`).not.toMatch(/^(?:TODO\b|TBD\b|EN_)|^[\s.…_-]+$/i);
        expect(value, key).not.toBe(key);
        expect(value.replace(/\{\w+\}/g, ""), key).toMatch(/\p{L}/u);
        expect(placeholders(value), `${locale}:${key}`).toEqual(placeholders(vi[key]));
      }
    },
  );
});
