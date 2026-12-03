import { describe, expect, it } from "vitest";
import { site, loadLocaleResources } from "@/platform/site";
import { localizedSiteSeo, materializeSiteMessages } from "@/platform/site-contract";
import { makeSeoSite } from "../../scripts/seo-site.mjs";
import { seoSiteForLocale } from "../../backend/src/seo/resolve";

describe("site-owned SEO text", () => {
  const config = {
    ...site,
    defaultLocale: "fr",
    locales: ["fr", "de"],
    seo: {
      ...site.seo,
      indexableLocales: ["fr"],
      description: "Default description",
      descriptionTranslations: { de: "Translated description" },
      ogImage: { url: "/share.jpg", alt: "Default alt", altTranslations: { de: "Translated alt" } },
      pageImages: {
        "/": { url: "/home.jpg", alt: "Default home", altTranslations: { de: "Translated home" } },
      },
    },
  };
  it("selects explicit locale text without leaking translation maps into the VI snapshot", () => {
    expect(localizedSiteSeo(config, "de")).toMatchObject({
      description: "Translated description",
      ogImage: { url: "/share.jpg", alt: "Translated alt" },
      pageImages: { "/": { url: "/home.jpg", alt: "Translated home" } },
    });
    expect(localizedSiteSeo(config, "fr").ogImage).toEqual({
      url: "/share.jpg",
      alt: "Default alt",
    });
    expect(config.seo.ogImage.alt).toBe("Default alt");
  });
  it.each([undefined, "", " \n", 12])(
    "falls back for absent or invalid translations: %j",
    (value) => {
      const changed = {
        ...config,
        seo: {
          ...config.seo,
          descriptionTranslations: { de: value },
          ogImage: { ...config.seo.ogImage, altTranslations: { de: value } },
        },
      } as unknown as typeof config;
      expect(localizedSiteSeo(changed, "de").description).toBe("Default description");
      expect(localizedSiteSeo(changed, "de").ogImage).toEqual({
        url: "/share.jpg",
        alt: "Default alt",
      });
    },
  );
  it("preserves missing images and the blank site's optional configuration", () => {
    const minimal = { ...config, seo: { titleSuffix: "", description: "Default" } };
    expect(localizedSiteSeo(minimal, "de")).toMatchObject({ description: "Default" });
    expect(localizedSiteSeo(minimal, "de").ogImage).toBeUndefined();
  });
  it("carries translated descriptions and alts through backend locale variants", async () => {
    const messages = materializeSiteMessages(await loadLocaleResources(site.defaultLocale), site);
    const snapshot = makeSeoSite(
      config,
      messages,
      {},
      { raw: { fr: messages, de: messages }, effective: { fr: messages, de: messages } },
    );
    expect(seoSiteForLocale(snapshot, "de").ogImage).toEqual({
      url: "/share.jpg",
      alt: "Translated alt",
    });
    expect(seoSiteForLocale(snapshot, "de").description).toBe("Translated description");
    expect(seoSiteForLocale(snapshot, "de").staticPages["/"].image).toEqual({
      url: "/home.jpg",
      alt: "Translated home",
    });
  });
});
