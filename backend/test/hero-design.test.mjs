import test from "node:test";
import assert from "node:assert/strict";
import { heroSlideInputSchema } from "../dist/homepage/definitions.js";
import { defaultHeroDesign, heroDesignSchema } from "../dist/homepage/design.js";
const design = {
  v: 1,
  overlay: { color: "#000000", opacity: 0.4 },
  contentWidth: "md",
  padding: "md",
  elements: [],
};
const input = {
  blockId: "00000000-0000-4000-8000-000000000001",
  title: "Title",
  imageDesktop: "/image.jpg",
};
test("design v1 is accepted by the shared slide input validator", () => {
  assert.equal(heroSlideInputSchema.safeParse({ ...input, design }).success, true);
});
test("style weight accepts the whole specified range and strict nested validation rejects unsafe properties", () => {
  const value = defaultHeroDesign();
  value.elements[0].style.weight = 450;
  assert.equal(heroDesignSchema.safeParse(value).success, true);
  const base = defaultHeroDesign().elements[0];
  for (const element of [
    { ...base, text: "second source of bound copy" },
    { ...base, style: { ...base.style, css: "position:fixed" } },
    { ...base, style: { ...base.style, color: "url(evil)" } },
    { ...base, style: { ...base.style, font: "Comic Sans" } },
    { ...base, style: { ...base.style, weight: 801 } },
    { ...base, mobile: { css: "display:none" } },
    { ...base, type: "text", text: "x".repeat(301) },
  ])
    assert.equal(heroDesignSchema.safeParse({ ...value, elements: [element] }).success, false);
  assert.equal(heroDesignSchema.safeParse({ ...value, elements: [base, base] }).success, false);
});
test("design rejects unknown keys, excessive elements, invalid colors and opacity", () => {
  for (const patch of [
    { extra: true },
    { overlay: { color: "red", opacity: 0.4 } },
    { overlay: { color: "#000", opacity: 0.81 } },
    { elements: Array(13).fill({}) },
  ])
    assert.equal(
      heroSlideInputSchema.safeParse({ ...input, design: { ...design, ...patch } }).success,
      false,
    );
});
