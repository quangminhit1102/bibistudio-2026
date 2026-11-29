import test from "node:test";
import assert from "node:assert/strict";
import { PNG } from "pngjs";
import { chromium } from "playwright";
import {
  compareFrames,
  captureSeoEvidence,
  classifyBaselineErrors,
  differenceBounds,
  mapOnlyDifference,
  pairEvidenceVideos,
  compareGatedFrames,
  classifyCaptureErrors,
  assertSourceIdentity,
  assertFullBranchEvidence,
  assertMediaIdentity,
  SEO_ROUTES,
  unoccludedMapPixels,
  isMapsTimingBeacon,
} from "./seo-evidence.mjs";

test("only the exact non-rendering vendor timing beacon has an explicit synthetic response", () => {
  const url = "https://maps.googleapis.com/maps_api_js_slo/log?hasfast=true";
  assert.equal(isMapsTimingBeacon("POST", url), true);
  assert.equal(isMapsTimingBeacon("OPTIONS", url), true);
  for (const [method, target] of [
    ["GET", url],
    ["POST", url + "&other=1"],
    ["POST", "https://evil.invalid/maps_api_js_slo/log?hasfast=true"],
  ])
    assert.equal(isMapsTimingBeacon(method, target), false);
});

test("occlusion probe handles non-interactive painted maps/overlays and restores exact inline styles", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) =>
      route.fulfill({ body: "<html></html>", contentType: "text/html" }),
    );
    await page.setContent(
      '<iframe src="https://www.google.com/maps?q=fixture" style="pointer-events:none;position:fixed;left:0;top:0;width:100px;height:100px;border:0"></iframe><div style="pointer-events:none;position:fixed;left:0;top:0;width:20px;height:20px;z-index:999;background:red"></div>',
    );
    const before = await page
      .locator("iframe,div")
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("style")));
    assert.deepEqual(
      await page.evaluate(unoccludedMapPixels, [
        [5, 5],
        [40, 40],
      ]),
      ["40:40"],
    );
    assert.deepEqual(await page.evaluate(unoccludedMapPixels, []), []);
    assert.deepEqual(
      await page
        .locator("iframe,div")
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("style"))),
      before,
    );
  } finally {
    await browser.close();
  }
});

const png = (rgba = [20, 40, 60, 255], width = 2) => {
  const image = new PNG({ width, height: 2 });
  for (let i = 0; i < image.data.length; i += 4) image.data.set(rgba, i);
  return PNG.sync.write(image);
};

test("home transition exception requires identical per-message counts on both main controls", () => {
  const events = [
    ...Array(3).fill({
      type: "console",
      message: "Unexpected duplicate view-transition-name: product-sai-gon-map-notebook",
    }),
    ...Array(2).fill({
      type: "pageerror",
      message: "Transition was aborted because of invalid state. Animation start failed",
    }),
    {
      type: "pageerror",
      message: "Transition was aborted because of invalid state. Snapshot capture failed",
    },
  ];
  const branch = events.map((error) => ({ ...error, role: "candidate" }));
  const main = ["baseline", "candidate"].flatMap((role) =>
    events.map((error) => ({ ...error, role })),
  );
  assert.ok(
    classifyCaptureErrors("/", branch, false, true, main).every((error) => error.knownBaseline),
  );
  for (const reference of [[], main.slice(1), [...main, main[0]]])
    assert.ok(
      classifyCaptureErrors("/", branch, false, true, reference).every(
        (error) => !error.knownBaseline,
      ),
    );
  for (const errors of [branch.slice(1), [...branch, branch[0]]])
    assert.ok(
      classifyCaptureErrors("/", errors, false, true, main).every((error) => !error.knownBaseline),
    );
  assert.ok(
    classifyCaptureErrors("/about", branch, false, true, main).every(
      (error) => !error.knownBaseline,
    ),
  );
  const mainSide = main.filter((error) => error.role === "baseline");
  for (const baseline of [mainSide.slice(1), [...mainSide, mainSide[0]]])
    assert.ok(
      classifyCaptureErrors("/", [...baseline, ...branch], false, true, main)
        .filter((error) => error.role === "baseline")
        .every((error) => !error.knownBaseline),
    );
  assert.equal(
    classifyCaptureErrors(
      "/",
      [{ role: "candidate", type: "pageerror", message: "other" }],
      false,
      true,
      main,
    )[0].knownBaseline,
    false,
  );
});

test("Maps exclusion asserts exact cross-origin identity and excludes interior pixels only", () => {
  const a = png(),
    b = PNG.sync.read(a);
  b.data[4]++;
  const map = {
    src: "https://www.google.com/maps?q=fixture",
    crossOrigin: true,
    x: 1,
    y: 0,
    width: 1,
    height: 1,
    interior: { left: 1, top: 0, right: 2, bottom: 1 },
  };
  const result = compareGatedFrames(a, PNG.sync.write(b), [map], [map]);
  assert.equal(result.differingPixels, 1);
  assert.equal(result.gatedDifferingPixels, 0);
  assert.equal(result.excludedPixels, 1);
  assert.equal(
    compareGatedFrames(a, PNG.sync.write(b), [map], [map], new Set()).gatedDifferingPixels,
    1,
  );
  const fractionalEdge = {
    ...map,
    width: 0.75,
    interior: { left: 1, top: 0, right: 1.75, bottom: 1 },
  };
  assert.equal(
    compareGatedFrames(a, PNG.sync.write(b), [fractionalEdge], [fractionalEdge])
      .gatedDifferingPixels,
    0,
  );
  b.data[0]++;
  assert.equal(compareGatedFrames(a, PNG.sync.write(b), [map], [map]).gatedDifferingPixels, 1);
  assert.equal(compareGatedFrames(a, a, [], []).excludedPixels, 0);
  for (const change of [
    { x: 1.1 },
    { width: 0.9 },
    { src: "https://www.google.com/maps?q=changed" },
    { crossOrigin: false },
  ])
    assert.throws(
      () => compareGatedFrames(a, a, [map], [{ ...map, ...change }]),
      /iframe identity/,
    );
  assert.throws(() => compareGatedFrames(a, a, [map], []), /iframe identity/);
  const impostor = { ...map, src: "https://evil.invalid/?google.com/maps" };
  assert.equal(
    compareGatedFrames(a, PNG.sync.write(b), [impostor], [impostor]).gatedDifferingPixels,
    2,
  );
  const fractional = {
    ...map,
    x: 0.5,
    width: 1.5,
    interior: { left: 0.5, top: 0, right: 2, bottom: 1 },
  };
  assert.equal(
    compareGatedFrames(a, PNG.sync.write(b), [fractional], [fractional]).gatedDifferingPixels,
    1,
  );
});

test("article sanitizer errors are main-only and every real branch error fails", () => {
  const path = "/blog/5-thoi-quen-viet-tay-de-song-cham-hon";
  const error = {
    role: "baseline",
    type: "console",
    message: "Failed to load resource: net::ERR_UNKNOWN_URL_SCHEME",
    url: "bibi-media:fixture",
  };
  assert.equal(classifyCaptureErrors(path, [error])[0].knownBaseline, true);
  assert.equal(
    classifyCaptureErrors(path, [{ ...error, role: "candidate" }])[0].knownBaseline,
    false,
  );
  assert.equal(
    classifyCaptureErrors(path, [{ ...error, role: "candidate" }], true)[0].knownBaseline,
    true,
  );
  assert.equal(classifyCaptureErrors("/about", [error])[0].knownBaseline, false);
  assert.equal(
    classifyCaptureErrors(path, [{ ...error, url: "other:fixture" }])[0].knownBaseline,
    false,
  );
  assert.equal(classifyCaptureErrors(path, [])[0], undefined);
  assert.equal(
    classifyCaptureErrors(path, [{ ...error, message: "other error" }])[0].knownBaseline,
    false,
  );
});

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

test("acceptance rejects control-only, partial, duplicate and incorrectly pinned sources", () => {
  const baselineSha = "a".repeat(40),
    candidateSha = "b".repeat(40);
  const sources = [{ sourceSha: baselineSha }, { sourceSha: candidateSha }];
  const expected = { baselineSha, candidateSha };
  assertSourceIdentity(sources, expected);
  assertSourceIdentity([sources[0], sources[0]], { ...expected, controlRun: true });
  for (const bad of [
    [sources[1], sources[1]],
    [sources[0], sources[0]],
    [sources[0], { sourceSha: "c".repeat(40) }],
  ])
    assert.throws(() => assertSourceIdentity(bad, expected), /source/i);
  assert.throws(() => assertSourceIdentity(sources, {}), /source/i);
  const manifest = {
    comparisonRole: "branch",
    status: "ZERO_PIXELS_VIDEO_REVIEW_REQUIRED",
    sources,
    cases: SEO_ROUTES.flatMap((path) =>
      ["desktop", "mobile"].map((device) => ({
        path,
        device,
        verdict: "PIXELS_MATCH_VIDEO_REVIEW_REQUIRED",
      })),
    ),
  };
  assertFullBranchEvidence(manifest);
  for (const change of [
    { comparisonRole: "control" },
    { cases: manifest.cases.slice(1) },
    { cases: [...manifest.cases.slice(1), manifest.cases[1]] },
    { sources: [sources[0], sources[0]] },
  ])
    assert.throws(() => assertFullBranchEvidence({ ...manifest, ...change }), /full|branch/i);
});

test("all candidate media bytes must equal main, including unrequested media", () => {
  const media = { "catalogue/one.webp": "a".repeat(64) };
  assertMediaIdentity(media, { ...media });
  for (const value of [
    {},
    { "catalogue/one.webp": "b".repeat(64) },
    { ...media, "new.png": "a".repeat(64) },
  ])
    assert.throws(() => assertMediaIdentity(media, value), /media/i);
});
