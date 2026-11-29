import test from "node:test";
import assert from "node:assert/strict";
import { PNG } from "pngjs";
import {
  compareFrames,
  captureSeoEvidence,
  classifyBaselineErrors,
  differenceBounds,
  mapOnlyDifference,
  pairEvidenceVideos,
} from "./seo-evidence.mjs";

const png = (rgba = [20, 40, 60, 255], width = 2) => {
  const image = new PNG({ width, height: 2 });
  for (let i = 0; i < image.data.length; i += 4) image.data.set(rgba, i);
  return PNG.sync.write(image);
};

test("Map review classification retains exact mismatch bounds and never covers other UI", () => {
  const a = png(),
    b = PNG.sync.read(a);
  b.data[4]++;
  const bounds = differenceBounds(a, PNG.sync.write(b));
  assert.deepEqual(bounds, { left: 1, top: 0, right: 1, bottom: 0 });
  assert.equal(differenceBounds(a, a), null);
  const maps = [{ src: "https://www.google.com/maps?q=fixture", x: 1, y: 0, width: 1, height: 1 }];
  assert.equal(mapOnlyDifference(bounds, maps, maps), true);
  assert.equal(
    mapOnlyDifference(bounds, maps, [{ ...maps[0], src: "https://www.google.com/maps?q=changed" }]),
    false,
  );
  assert.equal(mapOnlyDifference({ ...bounds, left: 0 }, maps, maps), false);
  assert.equal(mapOnlyDifference(bounds, [], []), false);
  assert.equal(mapOnlyDifference(null, maps, maps), false);
});

test("paired video generation rejects missing roles", async () => {
  await assert.rejects(pairEvidenceVideos([], "unused"), /pair is required/);
});

test("only the exact paired home baseline exception is allowed per role", () => {
  const pair = [
    {
      role: "baseline",
      type: "console",
      message: "Unexpected duplicate view-transition-name: product-sai-gon-map-notebook",
    },
    {
      role: "baseline",
      type: "pageerror",
      message: "Transition was aborted because of invalid state. Animation start failed",
    },
  ];
  assert.deepEqual(classifyBaselineErrors("/", []), []);
  assert.deepEqual(
    classifyBaselineErrors("/", pair).map((e) => e.knownBaseline),
    [true, true],
  );
  assert.deepEqual(
    classifyBaselineErrors("/blog", pair).map((e) => e.knownBaseline),
    [false, false],
  );
  assert.equal(classifyBaselineErrors("/", [pair[0]])[0].knownBaseline, false);
  assert.deepEqual(
    classifyBaselineErrors("/", [pair[0], { ...pair[1], role: "candidate" }]).map(
      (e) => e.knownBaseline,
    ),
    [false, false],
  );
  assert.deepEqual(
    classifyBaselineErrors("/", [
      pair[0],
      {
        ...pair[1],
        message: "Transition was aborted because of invalid state. Snapshot capture failed",
      },
    ]).map((e) => e.knownBaseline),
    [false, false],
  );
  assert.deepEqual(
    classifyBaselineErrors("/", [...pair, pair[0]]).map((e) => e.knownBaseline),
    [true, true, false],
  );
  const snapshots = pair.map((error) =>
    error.type === "pageerror"
      ? {
          ...error,
          message: "Transition was aborted because of invalid state. Snapshot capture failed",
        }
      : error,
  );
  assert.deepEqual(
    classifyBaselineErrors("/", snapshots, true).map((e) => e.knownBaseline),
    [true, true],
  );
  assert.deepEqual(
    classifyBaselineErrors("/", snapshots, false).map((e) => e.knownBaseline),
    [false, false],
  );
});

test("capture requires offline resources before contacting even loopback", async () => {
  await assert.rejects(
    captureSeoEvidence({
      baselineUrl: "http://127.0.0.1:1",
      candidateUrl: "http://127.0.0.1:1",
      output: "unused",
    }),
    /local resource manifest/,
  );
});

test("capture refuses non-loopback targets before any network access", async () => {
  await assert.rejects(
    captureSeoEvidence({
      baselineUrl: "https://bibistudio.vn",
      candidateUrl: "http://127.0.0.1:1",
      output: "unused",
    }),
    /loopback-only/,
  );
  await assert.rejects(
    captureSeoEvidence({
      baselineUrl: "http://127.0.0.1:1",
      candidateUrl: "https://bibistudio.vn",
      output: "unused",
    }),
    /loopback-only/,
  );
});

test("identical decoded RGBA pixels pass without thresholds", () => {
  const a = png();
  assert.deepEqual(compareFrames(a, a), { differingPixels: 0, maxChannelDelta: 0 });
});

test("one changed channel of one pixel fails, including alpha", () => {
  const a = png();
  for (let channel = 0; channel < 4; channel++) {
    const b = PNG.sync.read(a);
    b.data[channel]--;
    assert.deepEqual(compareFrames(a, PNG.sync.write(b)), {
      differingPixels: 1,
      maxChannelDelta: 1,
    });
  }
});

test("count each pixel once and preserve the largest channel delta", () => {
  const b = PNG.sync.read(png());
  b.data.fill(255, 0, 4);
  b.data[4] = 0;
  assert.deepEqual(compareFrames(png(), PNG.sync.write(b)), {
    differingPixels: 2,
    maxChannelDelta: 235,
  });
});

test("empty, malformed, truncated or dimension-mismatched frames cannot pass", () => {
  for (const bad of [Buffer.alloc(0), Buffer.from("not PNG"), png().subarray(0, 30)])
    assert.throws(() => compareFrames(png(), bad));
  assert.throws(() => compareFrames(png(), png(undefined, 3)), /dimensions/i);
});
