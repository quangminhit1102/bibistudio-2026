import type { ReactNode } from "react";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createLocaleCache } from "@/lib/i18n";
import { loadLocaleResources, site } from "@/platform/site";
import { getAllProducts } from "@/data/catalogue";
import { siteLocation, telHref, mailHref } from "@/lib/site-contact";
import { LanguageSwitcher } from "@/components/language-switcher";
import HomePage from "@/platform/pages/home";
import AboutPage from "@/platform/pages/about";
import ContactPage from "@/platform/pages/contact";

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
  Link: ({
    to,
    params,
    children,
    activeOptions: _options,
    activeProps: _active,
    ...props
  }: {
    to: string;
    params?: { slug?: string; locale?: string };
    children: ReactNode;
    activeOptions?: unknown;
    activeProps?: unknown;
  }) => (
    <a {...props} href={(to.replace("/{-$locale}", params?.locale ? `/${params.locale}` : "") || "/").replace("$slug", params?.slug ?? "")}>
      {children}
    </a>
  ),
}));

const frozen = JSON.parse(readFileSync("site/tests/fixtures/vn-output.json", "utf8"));
const pages = {
  home: <HomePage products={getAllProducts()} />,
  about: <AboutPage />,
  contact: <ContactPage />,
};

describe("page copy extraction", () => {
  it("retains serialized markup, text boundaries, paragraphs, br, classes and attributes for all three VI pages", async () => {
    const instance = await createLocaleCache().get("vi");
    splitCalls.length = 0;
    heroCalls.length = 0;
    for (const [name, element] of Object.entries(pages)) {
      const markup = renderToStaticMarkup(
        <I18nextProvider i18n={instance}>{element}</I18nextProvider>,
      );
      expect(createHash("sha256").update(markup).digest("hex")).toBe(
        frozen.pages[name].markupSha256,
      );
      const template = document.createElement("template");
      template.innerHTML = markup;
      const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
      const textNodes = [];
      while (walker.nextNode()) textNodes.push(walker.currentNode.textContent);
      expect(textNodes).toEqual(frozen.pages[name].textNodes);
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
    "localizes %s choices without activating EN by pointer or keyboard",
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
      expect(english.closest("a,button,[tabindex]")).toBeNull();
      expect(view.container.querySelector("[aria-disabled]")).toBeNull();
    if (variant === "header") expect(screen.getByText("HEADER_SOON")).toBeTruthy();
    else expect(screen.getByText(resources["language.soon"])).toBeTruthy();
      await user.click(english);
      fireEvent.keyDown(english, { key: "Enter" });
      fireEvent.keyDown(english, { key: " " });
      expect(window.location.href).toBe(location);
      expect(instance.language).toBe("vi");
      expect(document.activeElement).not.toBe(english);
    },
  );
});
