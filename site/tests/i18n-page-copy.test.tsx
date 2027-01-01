import "@testing-library/jest-dom/vitest";
import type { ReactNode } from "react";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createLocaleCache, translatorFor } from "@/lib/i18n";
import { loadLocaleResources, site } from "@/platform/site";
import { getAllProducts } from "@/data/catalogue";
import * as catalogue from "@/data/catalogue";
import { getCollection, getProductType } from "@/lib/catalogue-taxonomy";
import { siteLocation, telHref, mailHref } from "@/lib/site-contact";
import { LanguageSwitcher } from "@/components/language-switcher";
import { SiteHeader } from "@/components/site-header";
import { FloatingContact } from "@/components/floating-contact";
import { QuickSearch } from "@/components/quick-search";
import { ContactBand } from "@/components/contact-cta";
import { ProductContactBar } from "@/components/product-contact-bar";
import HomePage from "@/platform/pages/home";
import AboutPage from "@/platform/pages/about";
import ContactPage from "@/platform/pages/contact";
import { approvedHomeOutput } from "./hero-controls-output";
import { renderVietnameseBaseline } from "./render-vn-baseline";

const splitCalls = vi.hoisted(() => [] as { text: string; delay?: number }[]);
const heroCalls = vi.hoisted(() => [] as { alt: string; label?: string }[][]);

vi.mock("@/components/brand/hero-slides", async (original) => {
  const actual = await original<typeof import("@/components/brand/hero-slides")>();
  return {
    ...actual,
    HeroSlides: (props: Parameters<typeof actual.HeroSlides>[0]) => {
      heroCalls.push(props.slides);
      return <actual.HeroSlides {...props} />;
    },
  };
});
vi.mock("@/components/brand/motion", async (original) => {
  const actual = await original<typeof import("@/components/brand/motion")>();
  return {
    ...actual,
    SplitWords: (props: Parameters<typeof actual.SplitWords>[0]) => {
      splitCalls.push({ text: props.text, delay: props.delay });
      return <actual.SplitWords {...props} />;
    },
  };
});
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => null,
  Link: ({
    to,
    params,
    children,
    activeOptions: _options,
    activeProps: _active,
    viewTransition: _transition,
    ...props
  }: {
    to: string;
    params?: { slug?: string; locale?: string };
    children: ReactNode;
    activeOptions?: unknown;
    activeProps?: unknown;
    viewTransition?: unknown;
  }) => (
    <a
      {...props}
      href={(to.replace("/{-$locale}", params?.locale ? `/${params.locale}` : "") || "/").replace(
        "$slug",
        params?.slug ?? "",
      )}
    >
      {children}
    </a>
  ),
}));

const frozen = JSON.parse(readFileSync("site/tests/fixtures/vn-output.json", "utf8"));
it("renders localized Home product photos through the EN provider", async () => {
  const instance = await createLocaleCache().get("en");
  const product = {
    ...getAllProducts()[0],
    featured: true,
    name: { vi: "Sổ minh họa", en: "Illustrated travel notebook" },
    images: ["/test-polished.webp", "/test-photo.webp"],
  };
  const container = document.createElement("div");
  container.innerHTML = renderToStaticMarkup(
    <I18nextProvider i18n={instance}>
      <HomePage products={[product]} />
    </I18nextProvider>,
  );
  expect(
    within(container).getByAltText("Illustrated travel notebook — real-life photo"),
  ).toBeTruthy();
  const track = within(container).getByRole("group", { name: "Photographed on BiBi's desk." });
  expect(track).toHaveAttribute("tabindex", "0");
  for (const name of ["Previous image", "Next image"]) {
    expect(within(container).getByRole("button", { name })).toHaveAttribute(
      "aria-controls",
      track.id,
    );
  }
});

it("renders localized search results through the EN provider", async () => {
  const instance = await createLocaleCache().get("en");
  const view = render(
    <I18nextProvider i18n={instance}>
      <QuickSearch />
    </I18nextProvider>,
  );
  fireEvent.click(view.getByRole("button"));
  const result = getAllProducts().find((p) => p.name.en !== p.name.vi && p.name.en.trim())!;
  fireEvent.change(view.getByRole("textbox"), { target: { value: result.name.en } });
  expect(
    view.getByRole("link", {
      name: new RegExp(result.name.en.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    }),
  ).toHaveAttribute("href", "/en/products/" + result.slug);
});
const pages = {
  home: <HomePage products={getAllProducts()} />,
  about: <AboutPage />,
  contact: <ContactPage />,
};

it("searches active-locale taxonomy names and plurals without widening VI results", async () => {
  const product = { ...getAllProducts()[0], name: { vi: "Mẫu yên bình", en: "Quiet design" } };
  const type = getProductType(product.productType);
  const collection = getCollection(product.collection);
  const spy = vi.spyOn(catalogue, "getAllProducts").mockReturnValue([product]);
  const cache = createLocaleCache();
  const english = await cache.get("en");
  const vietnamese = await cache.get("vi");
  const view = render(
    <I18nextProvider i18n={english}>
      <QuickSearch />
    </I18nextProvider>,
  );
  try {
    fireEvent.click(view.getByRole("button"));
    for (const query of [type.name.en, type.plural.en, collection.name.en]) {
      expect(query.trim()).not.toBe("");
      fireEvent.change(view.getByRole("textbox"), { target: { value: query } });
      expect(view.getAllByRole("listitem")).toHaveLength(1);
    }
    view.rerender(
      <I18nextProvider i18n={vietnamese}>
        <QuickSearch />
      </I18nextProvider>,
    );
    expect(view.queryAllByRole("listitem")).toHaveLength(0);
    fireEvent.change(view.getByRole("textbox"), { target: { value: type.name.vi } });
    expect(view.getAllByRole("listitem")).toHaveLength(1);
    fireEvent.change(view.getByRole("textbox"), { target: { value: "  " } });
    expect(view.queryAllByRole("listitem")).toHaveLength(0);
    fireEvent.change(view.getByRole("textbox"), { target: { value: "no-such-taxonomy" } });
    expect(view.queryAllByRole("listitem")).toHaveLength(0);
  } finally {
    spy.mockRestore();
  }
});

describe("English Contact copy", () => {
  it("renders contact prose, directions and map accessibility text with unchanged destinations", async () => {
    const instance = await createLocaleCache().get("en");
    const container = document.createElement("div");
    container.innerHTML = renderToStaticMarkup(
      <I18nextProvider i18n={instance}>
        <ContactPage />
      </I18nextProvider>,
    );
    const main = within(within(container).getByRole("main"));
    expect(main.getByRole("heading", { level: 1 })).toHaveTextContent("Let's talk.");
    expect(main.getByText("Contact BiBi Studio")).toBeTruthy();
    expect(
      main.getByText(
        "For product questions, wholesale inquiries, collaborations, or custom projects, get in touch through any channel below.",
      ),
    ).toBeTruthy();
    expect(main.getByRole("heading", { name: "Visit BiBi on Book Street." })).toBeTruthy();
    expect(main.getByText("Map", { exact: true })).toBeTruthy();
    expect(main.getByText("Location", { exact: true })).toBeTruthy();
    expect(
      main.getByText(
        "You'll often find BiBi Studio at Nguyễn Văn Bình Book Street (Đường sách Nguyễn Văn Bình), sharing our notebooks, cards, and postcards with book lovers. Thinking of visiting or meeting us there?",
      ),
    ).toBeTruthy();
    const query = encodeURIComponent("Đường sách Nguyễn Văn Bình, Quận 1, TP. Hồ Chí Minh");
    expect(main.getByRole("link", { name: "Get directions" })).toHaveAttribute(
      "href",
      `https://www.google.com/maps/dir/?api=1&destination=${query}`,
    );
    expect(main.getByRole("link", { name: "Open in Google Maps" })).toHaveAttribute(
      "href",
      `https://www.google.com/maps/search/?api=1&query=${query}`,
    );
    expect(
      main.getByTitle(
        "Map of Nguyễn Văn Bình Book Street (Đường sách Nguyễn Văn Bình), Ben Nghe Ward, District 1, Ho Chi Minh City",
      ),
    ).toHaveAttribute("src", `https://www.google.com/maps?q=${query}&z=16&output=embed`);
    expect(main.getByRole("link", { name: /^Phone\s*0392 969 000$/ })).toHaveAttribute(
      "href",
      "tel:0392969000",
    );
    expect(main.getByRole("link", { name: /^Email\s*bibistudio@gmail.com$/ })).toHaveAttribute(
      "href",
      "mailto:bibistudio@gmail.com",
    );
  });

  it.each(["vi", "en"])(
    "uses the site's localized Messenger display on Contact and ContactBand in %s",
    async (locale) => {
      const instance = await createLocaleCache().get(locale);
      const container = document.createElement("div");
      container.innerHTML = renderToStaticMarkup(
        <I18nextProvider i18n={instance}>
          <ContactPage />
          <ContactBand />
        </I18nextProvider>,
      );
      const view = within(container);
      expect(
        view.getAllByRole("link", {
          name: new RegExp(`^Messenger\\s*${locale === "en" ? "Message us" : "Nhắn tin"}$`),
        }),
      ).toHaveLength(2);
      for (const link of view.getAllByRole("link", { name: /^Messenger.+/ }))
        expect(link).toHaveAttribute("href", "https://m.me/bidiary");
      expect(view.queryByText(locale === "en" ? "Nhắn tin" : "Message us")).toBeNull();
    },
  );
});

describe("English About copy", () => {
  const en: Record<string, string> = JSON.parse(readFileSync("site/locales/en.json", "utf8"));
  const viCopy: Record<string, string> = JSON.parse(readFileSync("site/locales/vi.json", "utf8"));
  const keys = Object.keys(viCopy).filter((key) => key.startsWith("aboutPage."));

  it.each([
    [
      "hand-lettered artwork",
      /^We draw the patterns, choose the palettes, and hand-draw the lettering for each product line\./,
    ],
    ["concise intro", "Small paper goods made to touch your heart."],
    ["genuine sketches", /keep each line natural and genuine\./],
    ["coffee gloss", /cà phê sữa đá \(Vietnamese iced milk coffee\)/],
    ["sticky note", /or a sticky note on a desk/],
  ])("renders the reviewed %s copy through the EN provider", async (_label, text) => {
    const instance = await createLocaleCache().get("en");
    const container = document.createElement("div");
    container.innerHTML = renderToStaticMarkup(
      <I18nextProvider i18n={instance}>
        <AboutPage />
      </I18nextProvider>,
    );
    expect(within(within(container).getByRole("main")).getByText(text)).toBeTruthy();
  });

  it("supplies all 53 raw translations without changing placeholders or adding manufacturing claims", () => {
    expect(keys).toHaveLength(53);
    for (const key of keys) {
      expect(en[key].trim(), key).not.toBe("");
      expect(en[key], key).not.toMatch(/\b(?:TODO|TBD|handmade|sustainable|certified)\b|^EN_/i);
      expect(en[key].match(/\{\w+\}/g), key).toEqual(viCopy[key].match(/\{\w+\}/g));
    }
  });

  it("renders the full EN story, three values, four steps, images and locale-preserving CTAs", async () => {
    const instance = await createLocaleCache().get("en");
    const container = document.createElement("div");
    container.innerHTML = renderToStaticMarkup(
      <I18nextProvider i18n={instance}>
        <AboutPage />
      </I18nextProvider>,
    );
    const view = within(within(container).getByRole("main"));
    expect(view.getByRole("heading", { level: 1 })).toHaveTextContent(
      "A little world made of paper.",
    );
    expect(view.getByRole("heading", { name: "Paper can hold a memory." })).toBeTruthy();
    const accent = view.getByText(
      "BiBi Studio began with a simple belief: little things can still touch your heart.",
    );
    expect(accent).toHaveClass("italic");
    const quote = container.querySelector("blockquote");
    expect(quote).toHaveClass("italic");
    expect(quote).toHaveTextContent(
      "“We make little things so stories and feelings have a place to stay.”",
    );
    expect(view.getAllByRole("heading", { level: 3 })).toHaveLength(7);
    for (const label of [
      "Stories in pictures",
      "Drawn by hand, with care",
      "Small details, real care",
      "Gather",
      "Sketch",
      "Tell",
      "Touch",
    ])
      expect(view.getByRole("heading", { level: 3, name: label })).toBeTruthy();
    for (const step of [1, 2, 3, 4])
      expect(view.getByText(`Step ${step}`, { exact: true })).toBeTruthy();
    for (const caption of ["Explore Vietnam", "Cà phê", "Hội An", "Hồ Gươm"])
      expect(view.getByText(caption, { exact: true })).toBeTruthy();
    expect(view.getByRole("img", { name: "Magnet featuring Hồ Gươm" })).toBeTruthy();
    expect(
      view.getByRole("img", { name: "Illustrated postcards inspired by Vietnam" }),
    ).toBeTruthy();
    expect(view.getByRole("link", { name: /View all products/ })).toHaveAttribute(
      "href",
      "/en/products",
    );
    expect(view.getByRole("link", { name: /Browse our collections/ })).toHaveAttribute(
      "href",
      "/en/collections",
    );
    const content =
      container.textContent +
      JSON.stringify([...container.querySelectorAll("img")].map((image) => image.alt));
    for (const key of keys) expect(content, key).toContain(en[key]);
    expect(content).toContain("cà phê sữa đá");
    expect(content).toContain("Sài Gòn");
    expect(content).toContain("áo dài");
  });
});

describe("English Home copy", () => {
  const en: Record<string, string> = JSON.parse(readFileSync("site/locales/en.json", "utf8"));
  const viCopy: Record<string, string> = JSON.parse(readFileSync("site/locales/vi.json", "utf8"));
  const keys = Object.keys(viCopy).filter((key) => key.startsWith("homePage."));
  const placeholders = (text: string) =>
    [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();

  it("owns exactly 36 raw translations, preserving interpolation and dictionary structure", () => {
    expect(keys).toHaveLength(36);
    expect(Object.keys(en).sort()).toEqual(Object.keys(viCopy).sort());
    for (const key of keys) {
      expect(en[key].trim(), key).not.toBe("");
      expect(en[key], key).not.toMatch(/\b(?:TODO|TBD)\b|^EN_/i);
      expect(placeholders(en[key]), key).toEqual(placeholders(viCopy[key]));
    }
  });

  it.each([false, true])(
    "renders real EN Home copy and emphasis with empty products: %s",
    async (empty) => {
      const instance = await createLocaleCache().get("en");
      splitCalls.length = 0;
      heroCalls.length = 0;
      const container = document.createElement("div");
      container.innerHTML = renderToStaticMarkup(
        <I18nextProvider i18n={instance}>
          <HomePage products={empty ? [] : getAllProducts()} />
        </I18nextProvider>,
      );
      const view = within(container);
      expect(splitCalls).toEqual([
        { text: "Little things,", delay: 300 },
        { text: "made to touch", delay: 460 },
        { text: "your heart.", delay: 680 },
      ]);
      const hero = view.getByRole("heading", { level: 1 });
      expect(hero.querySelectorAll("br")).toHaveLength(2);
      expect(hero.querySelector("em")).toHaveTextContent("made to touch");
      expect(
        view.getByText(
          "Notebooks, cards, and writing paper — small paper goods inspired by Vietnam.",
        ),
      ).toBeTruthy();
      expect(view.getByRole("link", { name: "Explore collections" })).toHaveAttribute(
        "href",
        "/en/collections",
      );
      expect(view.getByRole("link", { name: "View products" })).toHaveAttribute(
        "href",
        "/en/products",
      );
      expect(
        view.getByText("A little note. A place we miss. A feeling worth keeping."),
      ).toBeTruthy();
      for (const label of ["On BiBi's desk", "What we make", "A card for every occasion"])
        expect(view.getByRole("heading", { name: label })).toBeTruthy();
      const story = view.getByRole("heading", { name: /Vietnam,.*one page at a time\./ });
      expect(story.querySelector("em")).toHaveTextContent("one page at a time.");
      expect(
        within(story.closest("section")!).getByRole("link", { name: "Explore Vietnam" }),
      ).toHaveAttribute("href", "/en/collections/explore-vietnam");
      expect(view.getByRole("link", { name: "Read our story" })).toHaveAttribute(
        "href",
        "/en/about",
      );
      expect(heroCalls[0][0]).toMatchObject({
        alt: "BiBi Studio notebooks, postcards, envelopes, and writing paper on a wooden desk",
        label: "BiBi's desk",
      });
      expect(
        view.getByRole("img", {
          name: "BiBi Studio notebooks, postcards, envelopes, and writing paper on a wooden desk",
        }),
      ).toBeTruthy();
      expect(view.getByRole("group", { name: "Choose image" })).toBeTruthy();
      if (empty) expect(view.getAllByText("Coming soon").length).toBeGreaterThan(0);
      else {
        expect(view.getByRole("heading", { name: "Photographed on BiBi's desk." })).toBeTruthy();
        expect(container.querySelector('img[alt$="— real-life photo"]')).not.toBeNull();
      }
    },
  );

  it("uses count-neutral occasion copy for zero, one and many, preserving Vietnamese names", async () => {
    const t = translatorFor(await createLocaleCache().get("en"));
    for (const count of [0, 1, 24])
      expect(t("homePage.occasion.count", { count })).toBe(`${count} to discover`);
    expect(t("homePage.photos.alt", { name: "Bún bò Huế" })).toBe("Bún bò Huế — real-life photo");
    expect(t("homePage.occasion.comingSoon")).toBe("Coming soon");
  });
});

describe("English shared chrome", () => {
  it("retains the exact VI search field classes while English gets placeholder-only sizing", async () => {
    const instance = await createLocaleCache().get("vi");
    const view = render(
      <I18nextProvider i18n={instance}>
        <QuickSearch />
      </I18nextProvider>,
    );
    fireEvent.click(view.getByRole("button"));
    expect(view.getByRole("textbox")).toHaveAttribute(
      "class",
      "min-w-0 flex-1 bg-transparent font-display text-3xl outline-none placeholder:text-muted-foreground/60 md:text-5xl",
    );
  });

  it.each(["vi", "en"])("localizes displayed addresses only for %s", async (locale) => {
    const instance = await createLocaleCache().get(locale);
    const container = document.createElement("div");
    container.innerHTML = renderToStaticMarkup(
      <I18nextProvider i18n={instance}>
        <ContactPage />
        <FloatingContact />
      </I18nextProvider>,
    );
    const view = within(container);
    const address = "Phường Bến Nghé, Quận 1, TP. Hồ Chí Minh";
    const englishAddress = "Ben Nghe Ward, District 1, Ho Chi Minh City";
    expect(
      view.getAllByText(locale === "en" ? englishAddress : address, { exact: true }),
    ).toHaveLength(2);
    expect(
      view.queryByText(locale === "en" ? address : englishAddress, { exact: true }),
    ).toBeNull();
    if (locale === "en") {
      expect(view.getByTitle(`${site.name} on the map`).tagName).toBe("IFRAME");
      expect(container.querySelector(".floating-contact")).toHaveAttribute(
        "aria-label",
        "Order inquiries",
      );
    }
  });

  it("renders full navigation and drawer labels through an explicit EN provider", async () => {
    const instance = await createLocaleCache().get("en");
    const user = userEvent.setup();
    const view = render(
      <I18nextProvider i18n={instance}>
        <SiteHeader />
      </I18nextProvider>,
    );
    const main = screen.getByRole("navigation", { name: "Main navigation" });
    for (const [label, href] of [
      ["Home", "/en"],
      ["Products", "/en/products"],
      ["Collections", "/en/collections"],
      ["Journal", "/en/blog"],
      [`About ${site.shortName}`, "/en/about"],
      ["Contact", "/en/contact"],
    ]) {
      expect(within(main).getByRole("link", { name: label })).toHaveAttribute("href", href);
    }
    await user.click(screen.getByRole("button", { name: "Open menu" }));
    const drawer = screen.getByRole("navigation", { name: "Mobile menu" });
    expect(within(drawer).getByRole("link", { name: "Collections" })).toHaveAttribute(
      "href",
      "/en/collections",
    );
    expect(within(drawer).getByText("Language")).toBeInTheDocument();
    expect(within(drawer).queryByText("Coming soon")).toBeNull();
    expect(within(drawer).getByText("English").closest("a,button,[tabindex]")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Close menu" }));
    expect(view.queryByRole("navigation", { name: "Mobile menu" })).toBeNull();
  });

  it("renders English search, results and empty states without translating catalogue data yet", async () => {
    const instance = await createLocaleCache().get("en");
    const user = userEvent.setup();
    const view = render(
      <I18nextProvider i18n={instance}>
        <QuickSearch />
      </I18nextProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Search products" }));
    const search = screen.getByRole("dialog", { name: "Search products" });
    const input = within(search).getByRole("textbox", { name: "Search term" });
    expect(input).toHaveAttribute("placeholder", "Search notebooks, cards, magnets…");
    expect(within(search).queryByText(/Results:/)).toBeNull();
    await user.type(input, "Bun Bo Hue");
    expect(within(search).getByText(/^Results: \d+$/)).toBeInTheDocument();
    expect(within(search).getAllByRole("listitem").length).toBeGreaterThan(0);
    await user.clear(input);
    await user.type(input, "no-paper-goods-match-12345");
    expect(within(search).getByText("No designs found. Try another search.")).toBeInTheDocument();
    expect(within(search).queryAllByRole("listitem")).toHaveLength(0);
    await user.clear(input);
    await user.type(input, "   ");
    expect(within(search).queryByText(/Results:|No designs found/)).toBeNull();
    await user.click(within(search).getByRole("button", { name: "Close search" }));
    expect(view.queryByRole("dialog")).toBeNull();
  });

  it("uses English inquiry labels and configured contact facts without changing product names", async () => {
    const instance = await createLocaleCache().get("en");
    const name = "Bún Bò Huế notebook";
    const view = render(
      <I18nextProvider i18n={instance}>
        <ContactBand />
        <ProductContactBar name={name} />
      </I18nextProvider>,
    );
    expect(
      screen.getByRole("heading", {
        name: new RegExp(`Found a favorite\\?\\s*Talk to ${site.shortName}\\.`),
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: `Contact ${site.name}` })).toHaveAttribute(
      "href",
      "/en/contact",
    );
    expect(screen.getByText("Phone")).toBeInTheDocument();
    expect(screen.getByText("Email")).toBeInTheDocument();
    expect(view.container.querySelector(`a[href="${telHref(site)}"]`)).toBeTruthy();
    expect(view.container.querySelector(`a[href="${mailHref(site)}"]`)).toBeTruthy();
    expect(screen.getByText("Product inquiries:", { exact: false })).toHaveTextContent(name);
    const message = screen.getByRole("link", { name: "Message" });
    expect(new URL(message.getAttribute("href")!).searchParams.get("text")).toBe(
      `Hi ${site.name}, I'm interested in "${name}".`,
    );
  });
});

describe("page copy extraction", () => {
  it("retains serialized markup, text boundaries, paragraphs, br, classes and attributes for all three VI pages", async () => {
    const instance = await createLocaleCache().get("vi");
    splitCalls.length = 0;
    heroCalls.length = 0;
    for (const [name, element] of Object.entries(pages)) {
      const expected = name === "home" ? approvedHomeOutput(frozen.pages.home) : frozen.pages[name];
      const markup = renderVietnameseBaseline(
        <I18nextProvider i18n={instance}>{element}</I18nextProvider>,
      );
      expect(createHash("sha256").update(markup).digest("hex")).toBe(expected.markupSha256);
      const template = document.createElement("template");
      template.innerHTML = markup;
      const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
      const textNodes = [];
      while (walker.nextNode()) textNodes.push(walker.currentNode.textContent);
      expect(textNodes).toEqual(expected.textNodes);
      if (name === "home")
        expect(template.content.querySelector("h1")?.querySelectorAll("br")).toHaveLength(2);
      if (name === "contact") {
        expect(template.content.querySelector(`a[href="${telHref(site)}"]`)).not.toBeNull();
        expect(template.content.querySelector(`a[href="${mailHref(site)}"]`)).not.toBeNull();
        expect(template.content.querySelector("iframe")?.getAttribute("title")).toBe(
          `Bản đồ ${siteLocation(site)!.name}, ${siteLocation(site)!.address}`,
        );
      }
    }
    expect(splitCalls).toEqual([
      { text: "Little things,", delay: 300 },
      { text: "made to touch", delay: 460 },
      { text: "your heart.", delay: 680 },
    ]);
    expect(heroCalls[0][0]).toMatchObject({
      alt: "Sổ tay, postcard, bao thư và giấy viết thư BiBi Studio trên bàn gỗ",
      label: "Bàn giấy của BiBi",
    });
    const resources = await loadLocaleResources("vi");
    expect(
      Object.fromEntries(
        Object.keys(frozen.messages).map((key) => [key, resources[key as keyof typeof resources]]),
      ),
    ).toEqual(frozen.messages);
  });

  it("reads every semantic page key reactively, including data arrays, alts and empty-product copy", async () => {
    const resources = await loadLocaleResources("vi");
    const required = [
      "homePage.hero.eyebrow",
      "homePage.hero.firstLine",
      "homePage.occasion.count",
      "homePage.occasion.comingSoon",
      "aboutPage.intro.title",
      "aboutPage.values.story.title",
      "aboutPage.steps.gather.title",
      "contactPage.intro.title",
      "contactPage.map.title",
    ];
    for (const key of required) expect(Object.hasOwn(resources, key)).toBe(true);
    const keys = Object.keys(resources).filter((key) =>
      /^(homePage|aboutPage|contactPage)\./.test(key),
    );
    const marker = (key: string) => "EN_" + key.replaceAll(".", "_");
    const translated = {
      ...resources,
      ...Object.fromEntries(keys.map((key) => [key, marker(key)])),
    };
    const instance = await createLocaleCache(async () => translated).get("en");
    heroCalls.length = 0;
    const markup = renderToStaticMarkup(
      <I18nextProvider i18n={instance}>
        {Object.entries(pages).map(([key, page]) => (
          <div key={key}>{page}</div>
        ))}
        <HomePage products={[]} />
      </I18nextProvider>,
    );
    for (const key of keys) expect(markup + JSON.stringify(heroCalls), key).toContain(marker(key));
  });

  it.each(["header", "drawer"] as const)(
    "localizes enabled %s choices without activation on opening",
    async (variant) => {
      const resources = await loadLocaleResources("vi");
      const instance = await createLocaleCache(async () => ({
        ...resources,
        "language.vietnamese": "VI_LABEL",
        "language.english": "EN_LABEL",
        "language.headerSoon": "HEADER_SOON",
      })).get("vi");
      const location = window.location.href;
      const user = userEvent.setup();
      const view = render(
        <I18nextProvider i18n={instance}>
          <LanguageSwitcher variant={variant} />
        </I18nextProvider>,
      );
      if (variant === "header") await user.click(screen.getByRole("button"));
      const english = screen.getByText("EN_LABEL");
      expect(screen.getByText("VI_LABEL")).toBeTruthy();
      expect(english.closest("button")).not.toBeNull();
      expect(view.container.querySelector("[aria-disabled]")).toBeNull();
      expect(screen.queryByText("HEADER_SOON")).toBeNull();
      expect(screen.queryByText(resources["language.soon"])).toBeNull();
      expect(window.location.href).toBe(location);
      expect(instance.language).toBe("vi");
      expect(document.activeElement).not.toBe(english);
    },
  );
});
