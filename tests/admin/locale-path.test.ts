import { beforeEach, describe, expect, it, vi } from "vitest";
import { isPublicPagePath } from "../../backend/src/seo/public-path";
import {
  localizedHref,
  articleHref,
  publicLinkOptions,
  resolveLocale,
  type LocalizedDestination,
  type PublicDestination,
  type PublicTo,
} from "@/lib/locale-path";

const config = vi.hoisted(() => ({ defaultLocale: "vi", locales: ["vi", "en"] }));

it.each(["/blog", "/blog/vi-only?a=1&a=2#part", "/en/blog/ready?a=%2f&a=2#part"])(
  "preserves EN article link locale and raw suffix: %s",
  (path) => {
    expect(articleHref(path, "en")).toBe(path.startsWith("/en/") ? path : "/en" + path);
    expect(articleHref(path, "vi")).toBe(path);
  },
);

it.each([
  [[], true],
  [["products"], true],
  [["products", "notebooks"], true],
  [["collections", "stories"], true],
  [["blog", "article"], true],
  [["about"], true],
  [["contact"], true],
  [["unknown"], false],
  [["admin"], false],
  [["about", "nested"], false],
  [["products", ""], false],
  [["products", "a", "b"], false],
] as const)("shared public path grammar %j → %s", (segments, expected) => {
  expect(isPublicPagePath(segments)).toBe(expected);
});
vi.mock("@/platform/site", () => ({ site: config }));

beforeEach(() => {
  config.defaultLocale = "vi";
  config.locales = ["vi", "en"];
});

describe("resolveLocale", () => {
  it("uses the configured default only when the optional parameter is omitted", () => {
    expect(resolveLocale(undefined, config)).toBe("vi");
    expect(resolveLocale("en", config)).toBe("en");
    for (const param of ["vi", "", "fr", "EN", "en/products"])
      expect(resolveLocale(param, config), param).toBeNull();
  });

  it("rejects nonconfigured locales on a one-locale site", () => {
    const single = { defaultLocale: "vi", locales: ["vi"] };
    expect(resolveLocale(undefined, single)).toBe("vi");
    expect(resolveLocale("vi", single)).toBeNull();
    expect(resolveLocale("en", single)).toBeNull();
  });

  it("does not hard-code Vietnamese or English as the default/prefix", () => {
    const custom = { defaultLocale: "en", locales: ["en", "fr"] };
    expect(resolveLocale(undefined, custom)).toBe("en");
    expect(resolveLocale("en", custom)).toBeNull();
    expect(resolveLocale("fr", custom)).toBe("fr");
  });
});

const destinations: PublicDestination[] = [
  { to: "/" },
  { to: "/products" },
  { to: "/products/$slug", params: { slug: "notebooks" } },
  { to: "/collections" },
  { to: "/collections/$slug", params: { slug: "explore-vietnam" } },
  { to: "/blog" },
  { to: "/blog/$slug", params: { slug: "nhật-ký" } },
  { to: "/about" },
  { to: "/contact" },
];

describe("publicLinkOptions", () => {
  it.each(destinations)("maps $to without mutating destination params", (destination) => {
    const before = structuredClone(destination);
    const to = destination.to === "/" ? "/{-$locale}" : `/{-$locale}${destination.to}`;
    expect(publicLinkOptions(destination, "en")).toEqual({
      to,
      params: { locale: "en", ...destination.params },
    });
    const defaultOptions = publicLinkOptions(destination, "vi");
    expect(defaultOptions).toEqual({
      to,
      params: { locale: undefined, ...destination.params },
    });
    expect(Object.hasOwn(defaultOptions.params, "locale")).toBe(true);
    expect(destination).toEqual(before);
  });

  it("rejects unsupported locale arguments rather than inventing destinations", () => {
    for (const locale of ["", "fr", "EN", "../en"])
      expect(() => publicLinkOptions({ to: "/" }, locale)).toThrow(/locale/i);
    config.locales = ["vi"];
    expect(() => publicLinkOptions({ to: "/products" }, "en")).toThrow(/locale/i);
  });

  it("uses configuration for an alternative default", () => {
    config.defaultLocale = "en";
    config.locales = ["en", "fr"];
    expect(publicLinkOptions({ to: "/about" }, "en").params).toEqual({ locale: undefined });
    expect(publicLinkOptions({ to: "/about" }, "fr").params).toEqual({ locale: "fr" });
  });
});

describe("localizedHref", () => {
  it.each([
    ["/", "/en"],
    ["/products", "/en/products"],
    ["/products/notebooks", "/en/products/notebooks"],
    ["/products/bun-bo-hue-notebook", "/en/products/bun-bo-hue-notebook"],
    ["/collections", "/en/collections"],
    ["/collections/explore-vietnam", "/en/collections/explore-vietnam"],
    ["/blog", "/en/blog"],
    ["/blog/nh%E1%BA%ADt-k%C3%BD", "/en/blog/nh%E1%BA%ADt-k%C3%BD"],
    ["/about", "/en/about"],
    ["/contact", "/en/contact"],
  ])("maps public path %s and keeps its default href exact", (path, english) => {
    expect(localizedHref(path, "vi")).toBe(path);
    expect(localizedHref(path, "en")).toBe(english);
    expect(localizedHref(english, "en")).toBe(english);
    expect(localizedHref(english, "vi")).toBe(path);
  });

  it.each([
    "/products/?sort=name&tag=a%20b&tag=c#filters",
    "/collections/explore-vietnam?x=%2F%3Fen#ảnh",
    "/blog?draft=false#section?part=1",
    "/about?",
    "/contact#",
  ])("preserves trailing slash, query and hash bytes in %s", (path) => {
    const english = "/en" + path;
    expect(localizedHref(path, "en")).toBe(english);
    expect(localizedHref(english, "vi")).toBe(path);
    expect(localizedHref(path, "vi")).toBe(path);
  });

  it.each([
    "",
    "products",
    "?page=2",
    "#contact",
    "https://example.test/products",
    "http://example.test/en",
    "//example.test/products",
    "mailto:hello@example.test",
    "tel:+84900000000",
    "javascript:alert(1)",
    "/admin",
    "/admin/products",
    "/api/products",
    "/api-test",
    "/node-test",
    "/sitemap.xml",
    "/assets/image.avif",
    "/catalogue/product.webp",
    "/journal/cover.jpg",
    "/uploads/photo.png",
    "/products/photo.webp",
    "/blog/cover.svg?size=2#preview",
    "/products/a/b",
    "/about/team",
    "/unknown",
    "/fr/products",
    "/vi/products",
    "/en/admin",
    "/en/api-test",
    "/en/assets/file.css",
    "/en/en/products",
    "/products//notebooks",
  ])("leaves nonpublic/external/media href %s unchanged", (path) => {
    expect(localizedHref(path, "en")).toBe(path);
    expect(localizedHref(path, "vi")).toBe(path);
  });

  it("accepts app-relative paths only and leaves mount-looking unknown paths alone", () => {
    expect(localizedHref("/products?q=a#b", "en")).toBe("/en/products?q=a#b");
    for (const path of [
      "/~studio/products",
      "/~studio/en/products",
      "/~studio/admin",
      "/~studio/catalogue/a.webp",
    ])
      expect(localizedHref(path, "en")).toBe(path);
  });

  it("rejects unsupported locales even for unchanged destinations", () => {
    for (const locale of ["", "fr", "EN"])
      expect(() => localizedHref("/products", locale)).toThrow(/locale/i);
    config.locales = ["vi"];
    expect(() => localizedHref("/products", "en")).toThrow(/locale/i);
    expect(() => localizedHref("https://example.test", "en")).toThrow(/locale/i);
  });

  it("uses an alternative configured default without hard-coded VI/EN rules", () => {
    config.defaultLocale = "en";
    config.locales = ["en", "fr"];
    expect(localizedHref("/products", "en")).toBe("/products");
    expect(localizedHref("/products", "fr")).toBe("/fr/products");
    expect(localizedHref("/fr/products", "en")).toBe("/products");
    expect(localizedHref("/en/products", "fr")).toBe("/en/products");
  });
});

function typeAssertions(options: LocalizedDestination) {
  const destination: PublicDestination = { to: "/products/$slug", params: { slug: "sample" } };
  const publicTo: PublicTo = destination.to;
  if (options.to === "/{-$locale}/products/$slug") {
    const slug: string = options.params.slug;
    void slug;
  }
  if (options.to === "/{-$locale}/about") {
    // @ts-expect-error Static destinations have no slug parameter.
    void options.params.slug;
  }
  // @ts-expect-error Dynamic destinations require slug params.
  publicLinkOptions({ to: "/products/$slug" }, "en");
  // @ts-expect-error A different dynamic destination also requires slug params.
  publicLinkOptions({ to: "/blog/$slug", params: {} }, "en");
  // @ts-expect-error Static destinations do not take slug params.
  publicLinkOptions({ to: "/about", params: { slug: "sample" } }, "en");
  // @ts-expect-error Private routes are outside the public destination contract.
  publicLinkOptions({ to: "/admin" }, "en");
  // @ts-expect-error Localized dynamic destinations also require a slug.
  const missing: LocalizedDestination = {
    to: "/{-$locale}/collections/$slug",
    params: { locale: "en" },
  };
  void [publicTo, missing];
}
void typeAssertions;
