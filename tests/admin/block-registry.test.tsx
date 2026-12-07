import { expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { blockRegistry, renderBlock } from "../../src/platform/blocks/registry";
import { heroBlock } from "./helpers/hero-fixtures";
it("renders registered blocks with parsed defaults and rejects invalid settings and non-array slides", () => {
  const result = renderBlock({ ...heroBlock(), settings: {} }, { locale: "en" });
  expect(result?.type).toBe(blockRegistry.hero_slider.Renderer);
  expect(result?.props.block.settings).toEqual(blockRegistry.hero_slider.defaults);
  expect(result?.props.locale).toBe("en");
  expect(
    renderBlock({ ...heroBlock(), settings: { delayMs: 15001 } }, { locale: "vi" }),
  ).toBeNull();
  expect(renderBlock({ ...heroBlock(), slides: {} }, { locale: "vi" })).toBeNull();
  expect(
    renderBlock({ ...heroBlock(), settings: { unsupported: true } }, { locale: "vi" }),
  ).toBeNull();
});
it("registers the public renderer and strict settings without importing admin implementations", () => {
  const entry = blockRegistry.hero_slider;
  expect(entry.adminEditor).toBe("hero_slider");
  expect(entry.Renderer).toBeTypeOf("function");
  expect(entry.settingsSchema.parse({})).toEqual(entry.defaults);
  expect(entry.settingsSchema.safeParse({ delayMs: 15001 }).success).toBe(false);
  expect(entry.settingsSchema.safeParse({ unknown: true }).success).toBe(false);
  expect(readFileSync(resolve("src/platform/blocks/registry.tsx"), "utf8")).not.toContain(
    "features/admin",
  );
});
it("unknown and blank blocks return null and imports do not initiate analytics", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  try {
    vi.resetModules();
    expect(
      render(renderBlock({ blockType: "unknown" }, { locale: "vi" })).container,
    ).toBeEmptyDOMElement();
    expect(renderBlock(null, { locale: "vi" })).toBeNull();
    await import("../../src/platform/blocks/registry");
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
