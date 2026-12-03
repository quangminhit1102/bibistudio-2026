import { expect, it } from "vitest";
import { defineSite, type SiteConfig } from "@/platform/site-contract";
import blank from "../fixtures/site-blank/site.config";

it("rejects an auto-detection fallback outside the configured locales", () => {
  const config = {
    ...blank,
    i18n: { autoDetect: { enabled: true, fallbackLocale: "not-configured" } },
  } as SiteConfig;
  expect(() => defineSite(config)).toThrow(/fallbackLocale/);
});
it("leaves a blank site's detection absent", () => {
  expect(defineSite(blank).i18n).toBeUndefined();
});
