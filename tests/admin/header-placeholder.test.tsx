import type { ReactNode } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { expect, it, vi } from "vitest";
import { SiteHeader } from "@/components/site-header";
import { availableLocales } from "@/platform/site";
import { createLocaleCache } from "@/lib/i18n";
import { tx } from "@/data/catalogue";

const taxonomy = vi.hoisted(() => ({
  productTypes: [
    {
      id: "missing",
      slug: "missing",
      plural: { vi: "Giấy thử", en: "Sample paper" },
      tagline: { vi: "Mô tả", en: "Description" },
      image: undefined as string | undefined,
    },
    {
      id: "pictured",
      slug: "pictured",
      plural: { vi: "Thiệp thử", en: "Sample card" },
      tagline: { vi: "Mô tả", en: "Description" },
      image: "/catalogue/sample.webp",
    },
  ],
  collections: [],
}));
vi.mock("@/lib/catalogue-taxonomy", () => ({ useTaxonomy: () => taxonomy }));
vi.mock("@/components/localized-link", () => ({
  LocalizedLink: ({
    children,
    to,
    onClick,
    className,
  }: {
    children: ReactNode;
    to: string;
    onClick?: () => void;
    className?: string;
  }) => (
    <a href={to} onClick={onClick} className={className}>
      {children}
    </a>
  ),
}));
vi.mock("@/components/quick-search", () => ({ QuickSearch: () => null }));
vi.mock("@/components/language-switcher", () => ({ LanguageSwitcher: () => null }));

it.each(availableLocales)(
  "labels image-free mega-menu cards in %s without changing images",
  async (locale) => {
    const i18n = await createLocaleCache().get(locale);
    render(
      <I18nextProvider i18n={i18n}>
        <SiteHeader />
      </I18nextProvider>,
    );
    fireEvent.mouseEnter(screen.getByRole("link", { name: i18n.t("nav.products"), exact: true }));
    const missing = screen.getByRole("link", {
      name: new RegExp(tx(taxonomy.productTypes[0].plural, locale)),
    });
    const placeholder = missing.querySelector(".paper-texture")!;
    expect(placeholder).toHaveTextContent(tx(taxonomy.productTypes[0].plural, locale));
    const name = within(placeholder as HTMLElement).getByText(
      tx(taxonomy.productTypes[0].plural, locale),
    );
    expect(name).toHaveClass("font-display", "text-base", "font-normal", "italic");
    const label = within(placeholder as HTMLElement).getByText(i18n.t("header.comingSoon"));
    expect(label).toBeVisible();
    expect(label).toHaveClass("uppercase", "tracking-[0.2em]");
    expect(placeholder.querySelector('[aria-hidden="true"]')).toHaveClass("h-px", "bg-border");
    expect(placeholder).toHaveClass("aspect-[3/2]");
    expect(missing.querySelector("img")).toBeNull();
    const pictured = screen.getByRole("link", {
      name: new RegExp(tx(taxonomy.productTypes[1].plural, locale)),
    });
    expect(pictured.querySelector("img")).toHaveAttribute("src", "/catalogue/sample.webp");
    expect(pictured.querySelector("img")).toHaveClass("aspect-[3/2]", "object-cover");
    expect(within(pictured).queryByText(i18n.t("header.comingSoon"))).toBeNull();
  },
);

it("leaves an empty taxonomy menu empty", async () => {
  const items = taxonomy.productTypes.splice(0);
  try {
    const i18n = await createLocaleCache().get(availableLocales[0]);
    const view = render(
      <I18nextProvider i18n={i18n}>
        <SiteHeader />
      </I18nextProvider>,
    );
    fireEvent.mouseEnter(screen.getByRole("link", { name: i18n.t("nav.products"), exact: true }));
    expect(view.container.querySelector("header .grid-cols-4")?.children).toHaveLength(0);
  } finally {
    taxonomy.productTypes.push(...items);
  }
});
