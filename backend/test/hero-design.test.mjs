import test from "node:test";
import assert from "node:assert/strict";
import { heroSlideInputSchema } from "../dist/homepage/definitions.js";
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
