import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { I18nextProvider } from "react-i18next";
import { createLocaleCache } from "@/lib/i18n";
import { site } from "@/platform/site";

vi.mock("@/platform/site", async (importOriginal) => {
  const { defineSite } = await import("@/platform/site-contract");
  return {
    ...(await importOriginal<typeof import("@/platform/site")>()),
    site: defineSite({
      name: "Example",
      shortName: "Ex",
      url: "https://example.com",
      locales: ["vi"],
      defaultLocale: "vi",
      contact: {
        phone: "0900000000",
        phoneDisplay: "0900 000 000",
        email: "a@example.com",
        social: [
          { id: "tiktok", label: "TikTok", href: "https://tiktok.com/@example" },
          {
            id: "localized",
            label: "Localized",
            href: "https://example.com/localized",
            display: "Default display",
            ...{ displayTranslations: { vi: "Open chat", en: "Wrong locale" } },
          },
          {
            id: "empty",
            label: "Empty",
            href: "https://example.com/empty",
            display: "Default display",
            ...{ displayTranslations: { vi: "" } },
          },
          {
            id: "whitespace",
            label: "Whitespace",
            href: "https://example.com/whitespace",
            display: "Default display",
            ...{ displayTranslations: { vi: "  " } },
          },
          {
            id: "missing",
            label: "Missing",
            href: "https://example.com/missing",
            display: "Default display",
            ...{ displayTranslations: { en: "Other language" } },
          },
          { id: "bare", label: "Bare", href: "https://example.com/bare" },
          {
            id: "malformed",
            label: "Malformed",
            href: "https://example.com/malformed",
            display: "Default display",
            ...{ displayTranslations: { vi: 123 } as unknown as Record<string, string> },
          },
        ],
      },
      seo: { titleSuffix: "", description: "" },
      fonts: [],
      admin: { title: "Admin", modules: [] },
    }),
  };
});

import { ContactLinks } from "@/components/contact-cta";
import { FloatingContact } from "@/components/floating-contact";
import { ProductContactBar } from "@/components/product-contact-bar";

const instance = await createLocaleCache().get(site.defaultLocale);
const wrapper = ({ children }: { children: ReactNode }) => (
  <I18nextProvider i18n={instance}>{children}</I18nextProvider>
);

const hrefs = () => screen.getAllByRole("link").map((a) => a.getAttribute("href"));

describe("contact components on a site without Zalo, Facebook or Messenger", () => {
  it.each([
    ["localized", "Localized", "Open chat"],
    ["empty", "Empty", "Default display"],
    ["whitespace", "Whitespace", "Default display"],
    ["missing", "Missing", "Default display"],
    ["bare", "Bare", "Bare"],
    ["malformed", "Malformed", "Default display"],
  ])("selects only a usable current-locale channel display (%s)", (id, label, expected) => {
    render(<ContactLinks />, { wrapper });
    const link = screen.getByRole("link", { name: new RegExp(`^${label}\\s*${expected}$`) });
    expect(link.getAttribute("href")).toBe(`https://example.com/${id}`);
  });

  it("lists phone, email and the site's own channels only", () => {
    render(<ContactLinks />, { wrapper });
    expect(hrefs()).toEqual([
      "tel:0900000000",
      "mailto:a@example.com",
      "https://tiktok.com/@example",
      "https://example.com/localized",
      "https://example.com/empty",
      "https://example.com/whitespace",
      "https://example.com/missing",
      "https://example.com/bare",
      "https://example.com/malformed",
    ]);
    expect(screen.getByText("TikTok", { selector: ".eyebrow" })).toBeTruthy();
  });

  it("shows only the phone button in the floating bar", () => {
    render(<FloatingContact />, { wrapper });
    expect(hrefs()).toEqual(["tel:0900000000"]);
  });

  it("shows only the call button in the product bar", () => {
    render(<ProductContactBar name="Sổ A" />, { wrapper });
    expect(hrefs()).toEqual(["tel:0900000000"]);
  });
});
