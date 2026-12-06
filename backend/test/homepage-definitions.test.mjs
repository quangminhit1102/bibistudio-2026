import test from "node:test";
import assert from "node:assert/strict";
import {
  heroSettingsSchema,
  heroSlideInputSchema,
  heroDefaults,
  blockDefinitions,
  effectiveSlide,
  heroStatus,
  HOME_HERO_BLOCK_ID,
} from "../dist/homepage/definitions.js";

const input = (overrides = {}) => ({
  blockId: HOME_HERO_BLOCK_ID,
  title: "  Bộ sưu tập mới  ",
  imageDesktop: "/catalogue/hero.webp",
  ...overrides,
});
const slide = (overrides = {}) => ({
  active: true,
  archivedAt: null,
  publishAt: null,
  expireAt: null,
  ...overrides,
});
const now = new Date("2026-12-06T12:00:00.000Z");

test("pins 5000ms default", () => assert.equal(heroSettingsSchema.parse({}).delayMs, 5000));
test("settings and registered defaults agree and parses do not share state", () => {
  assert.deepEqual(heroSettingsSchema.parse({}), {
    layout: "split",
    arrows: true,
    dots: true,
    autoplay: true,
    delayMs: 5000,
    effect: "fade",
    alignH: "left",
    alignV: "center",
  });
  assert.deepEqual(heroSettingsSchema.parse({}), heroDefaults);
  assert.equal(blockDefinitions.hero_slider.settingsSchema, heroSettingsSchema);
  assert.deepEqual(blockDefinitions.hero_slider.defaults, heroDefaults);
  const a = heroSettingsSchema.parse({});
  a.layout = "editorial";
  assert.equal(heroSettingsSchema.parse({}).layout, "split");
});
test("all declared layouts, effects, alignments, booleans and delays validate", () => {
  for (const layout of ["split", "fullwidth", "center", "showcase", "editorial"])
    assert.equal(heroSettingsSchema.parse({ layout }).layout, layout);
  for (const effect of ["fade", "slide", "zoom", "parallax"])
    assert.equal(heroSettingsSchema.parse({ effect }).effect, effect);
  for (const alignH of ["left", "center", "right"])
    assert.equal(heroSettingsSchema.parse({ alignH }).alignH, alignH);
  for (const alignV of ["top", "center", "bottom"])
    assert.equal(heroSettingsSchema.parse({ alignV }).alignV, alignV);
  for (const key of ["arrows", "dots", "autoplay"])
    assert.equal(heroSettingsSchema.parse({ [key]: false })[key], false);
  for (const delayMs of [2000, 3000, 5000, 7000, 15000])
    assert.equal(heroSettingsSchema.parse({ delayMs }).delayMs, delayMs);
});
test("settings reject invalid enums, non-booleans, unsafe delays and unknown keys", () => {
  for (const bad of [
    { layout: "grid" },
    { effect: "spin" },
    { alignH: "top" },
    { alignV: "left" },
    { arrows: 1 },
    { dots: "true" },
    { autoplay: null },
    { delayMs: 1999 },
    { delayMs: 15001 },
    { delayMs: 2000.5 },
    { delayMs: NaN },
    { unexpected: true },
  ])
    assert.equal(heroSettingsSchema.safeParse(bad).success, false, JSON.stringify(bad));
});
test("slide normalizes required title, blank EN, defaults and optional nulls", () => {
  const parsed = heroSlideInputSchema.parse(input());
  assert.equal(parsed.title, "Bộ sưu tập mới");
  assert.equal(parsed.titleEn, "");
  assert.equal(parsed.active, false);
  assert.equal(parsed.position, 0);
  assert.equal(parsed.focalX, 50);
  assert.equal(parsed.focalY, 50);
  for (const key of ["publishAt", "expireAt", "imageTablet", "imageMobile", "trackingKey"])
    assert.equal(parsed[key], null);
  for (const key of [
    "subtitle",
    "subtitleEn",
    "description",
    "descriptionEn",
    "primaryText",
    "primaryTextEn",
    "primaryUrl",
    "secondaryText",
    "secondaryTextEn",
    "secondaryUrl",
    "alt",
    "altEn",
    "imageTitle",
    "imageTitleEn",
  ])
    assert.equal(parsed[key], "");
  assert.equal(heroSlideInputSchema.safeParse(input({ titleEn: "   " })).success, true);
});
test("slide requires VI title, UUID block and desktop even when inactive", () => {
  for (const bad of [
    undefined,
    {},
    input({ title: "  " }),
    input({ title: undefined }),
    input({ imageDesktop: "" }),
    input({ imageDesktop: undefined }),
    input({ blockId: "not-a-uuid" }),
    input({ active: "true" }),
  ])
    assert.equal(heroSlideInputSchema.safeParse(bad).success, false);
});
test("slide rejects server-owned and unknown keys", () => {
  for (const key of [
    "id",
    "revision",
    "archivedAt",
    "createdAt",
    "updatedAt",
    "createdBy",
    "updatedBy",
    "unknown",
  ])
    assert.equal(heroSlideInputSchema.safeParse(input({ [key]: "injected" })).success, false);
});
test("every text field observes its exact maximum", () => {
  const limits = {
    title: 255,
    titleEn: 255,
    subtitle: 1000,
    subtitleEn: 1000,
    description: 10000,
    descriptionEn: 10000,
    primaryText: 120,
    primaryTextEn: 120,
    secondaryText: 120,
    secondaryTextEn: 120,
    alt: 1000,
    altEn: 1000,
    imageTitle: 255,
    imageTitleEn: 255,
    trackingKey: 128,
  };
  for (const [key, max] of Object.entries(limits)) {
    const pair = key.startsWith("primaryText")
      ? { primaryText: "Nút", primaryUrl: "/products" }
      : key.startsWith("secondaryText")
        ? { secondaryText: "Nút", secondaryUrl: "#contact" }
        : {};
    assert.equal(
      heroSlideInputSchema.safeParse(input({ ...pair, [key]: "x".repeat(max) })).success,
      true,
      key,
    );
    assert.equal(
      heroSlideInputSchema.safeParse(input({ ...pair, [key]: "x".repeat(max + 1) })).success,
      false,
      key,
    );
  }
});
test("positions are nonnegative integers and focal points finite in inclusive 0–100", () => {
  for (const position of [0, 1, 999])
    assert.equal(heroSlideInputSchema.safeParse(input({ position })).success, true);
  for (const position of [-1, 0.5, NaN, Infinity])
    assert.equal(heroSlideInputSchema.safeParse(input({ position })).success, false);
  for (const key of ["focalX", "focalY"]) {
    for (const n of [0, 50.1234, 100])
      assert.equal(heroSlideInputSchema.safeParse(input({ [key]: n })).success, true);
    for (const n of [-1, 101, NaN, Infinity, "50"])
      assert.equal(heroSlideInputSchema.safeParse(input({ [key]: n })).success, false);
  }
});
test("safe single-slash media paths and UUIDs validate on each image slot", () => {
  for (const key of ["imageDesktop", "imageTablet", "imageMobile"]) {
    for (const ref of [HOME_HERO_BLOCK_ID, "/catalogue/hero.webp", "/images/banner%2Done.png"])
      assert.equal(heroSlideInputSchema.safeParse(input({ [key]: ref })).success, true, ref);
    for (const ref of [
      "//evil.test/a.webp",
      "https://example.test/a.webp",
      "../a.webp",
      "/../a.webp",
      "/%2e%2e/a.webp",
      "/%2Fhost/a.webp",
      "/a\\b.webp",
      "/a\nb.webp",
      "/a.webp?x=1",
      "/a.webp#x",
      "/bad%xx.webp",
    ])
      assert.equal(heroSlideInputSchema.safeParse(input({ [key]: ref })).success, false, ref);
  }
});
test("CTA pairs accept fragments, local paths and absolute HTTP(S), with optional EN", () => {
  for (const prefix of ["primary", "secondary"]) {
    for (const url of [
      "/products",
      "/en/products?q=1#x",
      "#contact",
      "https://example.test/path?x=1",
      "http://example.test/",
    ])
      assert.equal(
        heroSlideInputSchema.safeParse(input({ [prefix + "Text"]: "Xem", [prefix + "Url"]: url }))
          .success,
        true,
        url,
      );
    assert.equal(
      heroSlideInputSchema.safeParse(
        input({ [prefix + "Text"]: "Xem", [prefix + "TextEn"]: "View", [prefix + "Url"]: "/" }),
      ).success,
      true,
    );
    for (const partial of [
      { [prefix + "Text"]: "Xem" },
      { [prefix + "Url"]: "/" },
      { [prefix + "TextEn"]: "View" },
    ])
      assert.equal(heroSlideInputSchema.safeParse(input(partial)).success, false);
    assert.equal(
      heroSlideInputSchema.safeParse(
        input({ [prefix + "Text"]: "Xem", [prefix + "Url"]: "/" + "x".repeat(2047) }),
      ).success,
      true,
    );
    assert.equal(
      heroSlideInputSchema.safeParse(
        input({ [prefix + "Text"]: "Xem", [prefix + "Url"]: "/" + "x".repeat(2048) }),
      ).success,
      false,
    );
  }
});
test("CTA schemes, controls, backslashes and protocol-relative hrefs reject", () => {
  for (const url of [
    "javascript:alert(1)",
    "data:text/html,x",
    "mailto:a@example.test",
    "ftp://example.test",
    "//evil.test",
    "///evil.test",
    "/\\evil.test",
    "/a\nb",
    "https://example.test/\u0000x",
    "\nhttps://example.test",
    "https:example.test",
    "https://",
  ])
    assert.equal(
      heroSlideInputSchema.safeParse(input({ primaryText: "Xem", primaryUrl: url })).success,
      false,
      JSON.stringify(url),
    );
});
test("schedules accept UTC only and require publish strictly before expiry", () => {
  assert.equal(
    heroSlideInputSchema.safeParse(
      input({ publishAt: now.toISOString(), expireAt: "2026-12-07T12:00:00Z" }),
    ).success,
    true,
  );
  for (const publishAt of [
    "2026-12-06",
    "2026-12-06T12:00:00",
    "2026-12-06T12:00:00+07:00",
    "2026-02-30T12:00:00Z",
    "invalid",
  ])
    assert.equal(heroSlideInputSchema.safeParse(input({ publishAt })).success, false);
  for (const expireAt of [now.toISOString(), "2026-12-06T11:59:59.999Z"])
    assert.equal(
      heroSlideInputSchema.safeParse(input({ publishAt: now.toISOString(), expireAt })).success,
      false,
    );
});
test("effective interval includes exact start, excludes exact end and honors all flags", () => {
  assert.equal(effectiveSlide(slide(), now), true);
  assert.equal(effectiveSlide(slide({ publishAt: now.toISOString() }), now), true);
  for (const value of [
    { active: false },
    { archivedAt: "2026-01-01T00:00:00Z" },
    { publishAt: "2026-12-06T12:00:00.001Z" },
    { expireAt: now.toISOString() },
  ])
    assert.equal(effectiveSlide(slide(value), now), false);
});
test("status precedence is archived, inactive, expired, scheduled, active", () => {
  assert.equal(
    heroStatus(
      slide({ archivedAt: now.toISOString(), active: false, expireAt: now.toISOString() }),
      now,
    ),
    "archived",
  );
  assert.equal(heroStatus(slide({ active: false, expireAt: now.toISOString() }), now), "inactive");
  assert.equal(heroStatus(slide({ expireAt: now.toISOString() }), now), "expired");
  assert.equal(heroStatus(slide({ publishAt: "2026-12-06T12:00:00.001Z" }), now), "scheduled");
  assert.equal(heroStatus(slide({ publishAt: now.toISOString() }), now), "active");
  assert.throws(() => effectiveSlide(slide(), new Date(NaN)), /clock/i);
  assert.throws(() => heroStatus(slide(), new Date(NaN)), /clock/i);
});

test("URLs reject all whitespace, separators, controls, formatting characters and backslashes", () => {
  for (const bad of [
    " ",
    "\t",
    "\n",
    "\u00a0",
    "\u2028",
    "\u2029",
    "\u2007",
    "\u200b",
    "\u0085",
    "\\",
  ]) {
    for (const key of ["primaryUrl", "secondaryUrl"]) {
      const prefix = key === "primaryUrl" ? "primary" : "secondary";
      assert.equal(
        heroSlideInputSchema.safeParse(input({ [prefix + "Text"]: "Xem", [key]: "/a" + bad + "b" }))
          .success,
        false,
        key + JSON.stringify(bad),
      );
      assert.equal(
        heroSlideInputSchema.safeParse(
          input({ [prefix + "Text"]: "Xem", [key]: "https://example.test/a" + bad + "b" }),
        ).success,
        false,
      );
    }
    for (const key of ["imageDesktop", "imageTablet", "imageMobile"]) {
      assert.equal(
        heroSlideInputSchema.safeParse(input({ [key]: "/a" + bad + "b.webp" })).success,
        false,
      );
      assert.equal(
        heroSlideInputSchema.safeParse(input({ [key]: "/a" + encodeURIComponent(bad) + "b.webp" }))
          .success,
        false,
      );
    }
  }
});
test("CTA URLs cannot carry usernames or passwords", () => {
  for (const url of [
    "https://user@example.test",
    "https://:password@example.test",
    "http://user:password@example.test",
    "https://user%40name@example.test",
    "https://@example.test/",
    "https://:@example.test/",
  ]) {
    for (const prefix of ["primary", "secondary"])
      assert.equal(
        heroSlideInputSchema.safeParse(input({ [prefix + "Text"]: "Xem", [prefix + "Url"]: url }))
          .success,
        false,
        url,
      );
  }
});
test("CTA labels normalize whitespace before pairing or storage", () => {
  for (const prefix of ["primary", "secondary"]) {
    const parsed = heroSlideInputSchema.parse(
      input({
        [prefix + "Text"]: "  Xem  ",
        [prefix + "TextEn"]: "  View  ",
        [prefix + "Url"]: "/",
      }),
    );
    assert.equal(parsed[prefix + "Text"], "Xem");
    assert.equal(parsed[prefix + "TextEn"], "View");
    const empty = heroSlideInputSchema.parse(
      input({ [prefix + "Text"]: " \u00a0 ", [prefix + "TextEn"]: " \u2028 " }),
    );
    assert.equal(empty[prefix + "Text"], "");
    assert.equal(empty[prefix + "TextEn"], "");
    assert.equal(
      heroSlideInputSchema.safeParse(
        input({ [prefix + "Text"]: " \u00a0 ", [prefix + "Url"]: "/" }),
      ).success,
      false,
    );
  }
});
test("tracking keys are bounded safe identifiers, with explicit blank normalized to null", () => {
  for (const trackingKey of ["hero:summer-2026.vi_1", "a", "x".repeat(128)])
    assert.equal(heroSlideInputSchema.parse(input({ trackingKey })).trackingKey, trackingKey);
  assert.equal(heroSlideInputSchema.parse(input({ trackingKey: "" })).trackingKey, null);
  assert.equal(heroSlideInputSchema.parse(input({ trackingKey: null })).trackingKey, null);
  for (const trackingKey of [" ", "a b", "a/b", "a?b", "<script>", "ảnh", "a\n", "x".repeat(129)])
    assert.equal(
      heroSlideInputSchema.safeParse(input({ trackingKey })).success,
      false,
      trackingKey,
    );
});
