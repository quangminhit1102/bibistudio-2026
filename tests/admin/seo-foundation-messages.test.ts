import { describe, expect, it } from "vitest";
import { foundationSnapshotMessages, localePublicationFor } from "@/platform/seo-messages";
import * as model from "../../backend/src/seo/model";
import { localePublication, site } from "@/platform/site";

describe("foundation snapshot message projection", () => {
  it("records raw blog metadata readiness and rejects placeholder-only static SEO fields", () => {
    const configured = {
      ...site,
      defaultLocale: "vi",
      locales: ["vi", "en"],
      seo: { ...site.seo, indexableLocales: ["vi", "en"] },
    };
    for (const value of ["", " \n", "{siteName}", "{siteName} — {siteShortName}"]) {
      for (const field of [
        "about.title",
        "about.description",
        "blog.metaTitle",
        "blog.metaDescription",
      ]) {
        const raw = {
          "about.title": "Our story",
          "about.description": "About our work",
          "blog.metaTitle": "Journal",
          "blog.metaDescription": "News",
          [field]: value,
        };
        const facts = localePublicationFor(configured, { en: raw }, model.STATIC_SEO_KEYS);
        expect(facts.readyStaticPaths.en).not.toContain(
          field.startsWith("blog.") ? "/blog" : "/about",
        );
      }
    }
    const raw = {
      "about.title": "About {siteName}",
      "about.description": "Story 2026",
      "blog.metaTitle": "Journal",
      "blog.metaDescription": "News",
    };
    expect(
      localePublicationFor(configured, { en: raw }, model.STATIC_SEO_KEYS).readyStaticPaths.en,
    ).toEqual(["/blog", "/about"]);
  });
  it("shares the static SEO key map and exports only locale publication facts", () => {
    expect(model.STATIC_SEO_KEYS["/about"]).toEqual(["about.title", "about.description"]);
    expect(localePublication.indexableLocales).toEqual(
      site.seo.indexableLocales ?? [site.defaultLocale],
    );
    expect(localePublication.readyStaticPaths[site.defaultLocale]).toContain("/about");
    expect(JSON.stringify(localePublication)).not.toContain("about.title");
  });
  it("uses the snapshot contract rather than a brand's page namespaces", () => {
    const messages = {
      "nav.home": "Home",
      "bespokeLanding.hero": "Brand-owned page copy",
      "anotherBrand.editorial": "Other copy",
    };
    expect(foundationSnapshotMessages(messages)).toEqual({ "nav.home": "Home" });
    expect(messages["bespokeLanding.hero"]).toBe("Brand-owned page copy");
  });
  it("accepts an empty projection without adding missing text", () => {
    expect(foundationSnapshotMessages({})).toEqual({});
  });
});
