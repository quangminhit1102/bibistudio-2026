import { render } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { beforeEach, expect, it, vi } from "vitest";
import { LanguageSwitcher } from "@/components/language-switcher";
import { createLocaleCache } from "@/lib/i18n";
import { loadLocaleResources } from "@/platform/site";

const config = vi.hoisted(() => ({ defaultLocale: "fr", locales: ["fr"] }));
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
