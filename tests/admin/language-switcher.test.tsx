import { fireEvent, render } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { beforeEach, expect, it, vi } from "vitest";
import { LanguageSwitcher } from "@/components/language-switcher";
import { createLocaleCache } from "@/lib/i18n";
import { loadLocaleResources } from "@/platform/site";
import { switcherHref } from "@/lib/locale-path";
import { storeLocalePreference } from "@/lib/locale-preference";

const config = vi.hoisted(() => ({ defaultLocale: "fr", locales: ["fr"] }));
const navigation = vi.hoisted(() => ({
  parseLocation: vi.fn(() => ({ pathname: "/about", search: { x: "/" }, hash: "story" })),
  buildLocation: vi.fn(() => ({ href: "normalized", publicHref: "normalized" })),
  commitLocation: vi.fn(),
  history: { location: { href: "/about?x=%2F#story" } },
  options: { basepath: "/" },
}));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => navigation }));
vi.mock("@/platform/site", async (original) => {
  const actual = await original<typeof import("@/platform/site")>();
  const { default: blank } = await import("../fixtures/site-blank/site.config");
  return {
    ...actual,
    site: {
      ...blank,
      get defaultLocale() {
        return config.defaultLocale;
      },
      locales: config.locales,
    },
    availableLocales: config.locales,
  };
});

beforeEach(() => {
  config.defaultLocale = "fr";
  config.locales.splice(0, config.locales.length, "fr");
  navigation.commitLocation.mockReset();
  window.localStorage.clear();
});

async function switcher(variant: "header" | "drawer") {
  const instance = await createLocaleCache(() => loadLocaleResources("vi")).get(
    config.defaultLocale,
  );
  return render(
    <I18nextProvider i18n={instance}>
      <LanguageSwitcher variant={variant} />
    </I18nextProvider>,
  );
}

it.each(["header", "drawer"] as const)(
  "omits %s choices for a French-only blank site",
  async (variant) => {
    const view = await switcher(variant);
    expect(view.container).toBeEmptyDOMElement();
  },
);

it.each(["header", "drawer"] as const)(
  "activates %s English only deliberately, preserving the URL and storing the choice",
  async (variant) => {
    config.defaultLocale = "vi";
    config.locales.splice(0, config.locales.length, "vi", "en");
    const view = await switcher(variant);
    if (variant === "header") fireEvent.click(view.getByRole("button"));
    const english = view.getByText("English").closest("button");
    expect(english).not.toBeNull();
    expect(navigation.commitLocation).not.toHaveBeenCalled();
    fireEvent.click(english!);
    expect(navigation.commitLocation).toHaveBeenCalledWith({
      href: "normalized",
      publicHref: "/en/about?x=%2F#story",
    });
    expect(window.localStorage.getItem("site.locale.preference")).toBe("en");
  },
);

it.each([
  ["/", "en", "/en"],
  ["/about/?x=%2F#story", "en", "/en/about/?x=%2F#story"],
  ["/en/products/pap%65r?x=1&x=2#photo", "vi", "/products/pap%65r?x=1&x=2#photo"],
  ["/blog/story?page=2#body", "en", "/en/blog/story?page=2#body"],
  ["/unknown?from=x#top", "en", "/en?from=x#top"],
])("maps %s to %s without losing query/hash", (path, locale, expected) => {
  config.defaultLocale = "vi";
  config.locales.splice(0, config.locales.length, "vi", "en");
  expect(switcherHref(path, locale)).toBe(expected);
  expect(switcherHref("/base" + path, locale, "/base/")).toBe("/base" + expected);
});

it("does not let unavailable storage block a switch", () => {
  const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  expect(() => storeLocalePreference("fr", { locales: ["fr"] })).not.toThrow();
  spy.mockRestore();
});

it.each(["header", "drawer"] as const)(
  "omits %s when no configured choice remains",
  async (variant) => {
    config.locales.splice(0);
    const view = await switcher(variant);
    expect(view.container).toBeEmptyDOMElement();
  },
);

it.each(["header", "drawer"] as const)(
  "retains %s for the one-locale VI blank site",
  async (variant) => {
    config.defaultLocale = "vi";
    config.locales.splice(0, config.locales.length, "vi");
    const view = await switcher(variant);
    expect(view.container.querySelector("svg")).not.toBeNull();
  },
);
