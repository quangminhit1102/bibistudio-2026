import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { validateHomeContract, homeVariant } from "./i18n-hero-controls.mjs";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const original = { dom: "original DOM", geometry: "[]", pixels: "original pixels" };
const approved = { dom: "approved DOM", geometry: "[1]", pixels: "approved pixels" };
const hashes = (value) => Object.fromEntries(Object.entries(value).map(([k, v]) => [k, hash(v)]));
const entry = {
  key: "home-390",
  path: "/",
  viewport: { width: 390, height: 844 },
  state: "initial",
};
const before = {
  sourceSha: "a".repeat(40),
  cases: [entry, { ...entry, key: "about", path: "/about" }],
};
const after = { ...before, sourceSha: "b".repeat(40) };
const contract = () => ({
  schema: 1,
  approval: "2026-12-08T08:39:00+07:00",
  baselineSha: before.sourceSha,
  producer: { sourceSha: after.sourceSha },
  cases: [{ ...structuredClone(entry), original: hashes(original), approved: hashes(approved) }],
});

test("accepts only the exact approved homepage DOM, geometry and pixels for its producer", () => {
  const value = contract();
  const pins = validateHomeContract(value, before, after);
  assert.equal(homeVariant(pins.get(entry.key), original, approved), "controls-a");
  for (const field of ["dom", "geometry", "pixels"]) {
    assert.throws(
      () =>
        homeVariant(pins.get(entry.key), original, {
          ...approved,
          [field]: "outside-controls mutation",
        }),
      /Unapproved homepage/,
    );
    assert.throws(
      () =>
        homeVariant(pins.get(entry.key), { ...original, [field]: "changed baseline" }, approved),
      /Frozen homepage/,
    );
  }
});

test("rejects non-homepage cases, missing widths/states, changed viewports and another producer", () => {
  for (const mutate of [
    (c) => c.cases.push({ ...c.cases[0], key: "about", path: "/about" }),
    (c) => c.cases.splice(0, 1),
    (c) => {
      c.cases[0].viewport.width++;
    },
    (c) => {
      c.cases[0].state = "other";
    },
    (c) => {
      c.producer.sourceSha = "c".repeat(40);
    },
    (c) => {
      c.baselineSha = "c".repeat(40);
    },
    (c) => {
      c.approval = "undated";
    },
  ]) {
    const value = contract();
    mutate(value);
    assert.throws(() => validateHomeContract(value, before, after));
  }
  assert.equal(validateHomeContract(contract(), before, after).get("about"), undefined);
});

test("rejects candidate viewport or state drift even with unchanged contract pins", () => {
  for (const field of ["viewport", "state", "path", "key"]) {
    const candidate = structuredClone(after);
    candidate.cases[0][field] = field === "viewport" ? { width: 391, height: 844 } : "changed";
    assert.throws(() => validateHomeContract(contract(), before, candidate), /candidate states/);
  }
});
