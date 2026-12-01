// @vitest-environment node
import { describe, expect, it } from "vitest";
import config from "../performance.config";

describe("site image scopes", () => {
  it("limits home to its covers, featured products, first collection picks and real-life photographs", () => {
    expect(config.scopes.home).toContain("site/assets/hero-desk.jpg");
    expect(config.scopes.home).toContain("public/catalogue/notebook-bun-bo-hue.webp");
    expect(config.scopes.home).not.toContain("public/catalogue/notebook-bun-cha.webp");
    expect(config.scopes.home).not.toContain("public/catalogue/");
    expect(config.scopes.home.length).toBeLessThan(40);
  });

  it("keeps collection details to their cover, next cover and primary/hover thumbnails", () => {
    const scope = config.scopes["collection:explore-vietnam"];
    expect(scope).toContain("public/catalogue/collection-explore-vietnam.webp");
    expect(scope).toContain("public/catalogue/collection-vietnamese-food.webp");
    expect(scope).toContain("public/catalogue/notebook-map-sai-gon-mockup.webp");
    expect(scope).not.toContain("public/catalogue/notebook-bun-bo-hue.webp");
    expect(scope).not.toContain("public/catalogue/notebook-sai-gon-map-detail.webp");
    expect(config.scopes["collection:vietnamese-food"]).toContain(
      "public/catalogue/notebook-bun-bo-hue-detail.webp",
    );
    expect(new Set(config.images).size).toBe(config.images.length);
  });
});
