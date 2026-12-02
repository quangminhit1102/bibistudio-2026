import { describe, expect, it } from "vitest";
import { foundationSnapshotMessages } from "@/platform/seo-messages";

describe("foundation snapshot message projection", () => {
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
