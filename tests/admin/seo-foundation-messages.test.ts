import { describe, expect, it } from "vitest";
import { foundationSnapshotMessages } from "@/platform/seo-messages";
import * as model from "../../backend/src/seo/model";
import { localePublication, site } from "@/platform/site";

describe("foundation snapshot message projection", () => {
  it("shares the static SEO key map and exports only locale publication facts", () => {
    expect(model.STATIC_SEO_KEYS["/about"]).toEqual(["about.title", "about.description"]);
    expect(localePublication.indexableLocales).toEqual([site.defaultLocale]);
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
