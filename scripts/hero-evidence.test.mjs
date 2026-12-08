import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { validateEvidenceInputs, summarizeHomeRuns, homeRunEvidence } from "./hero-evidence.mjs";
import * as evidence from "./hero-evidence.mjs";
import { PNG } from "pngjs";
import { pauseHeroForEvidence } from "./hero-final.mjs";

test("release evidence focuses and keyboard-activates the hidden pause control", async () => {
  const calls = [];
  await pauseHeroForEvidence({
    getByRole(role, options) {
      assert.equal(role, "button");
      assert.deepEqual(options, { name: "Tạm dừng", exact: true });
      return {
        async focus() {
          calls.push("focus");
        },
        async press(key) {
          assert.deepEqual(calls, ["focus"]);
          assert.equal(key, "Space");
          calls.push(key);
        },
      };
    },
  });
  assert.deepEqual(calls, ["focus", "Space"]);
  await assert.rejects(
    pauseHeroForEvidence({
      getByRole() {
        return {
          async focus() {
            throw new Error("missing pause control");
          },
        };
      },
    }),
    /missing pause control/,
  );
});

test("supplementary font bytes are scoped to the direct footer Maps frame and cannot override frozen fonts", () => {
  assert.equal(typeof evidence.frameFontResources, "function");
  assert.equal(typeof evidence.fontReplayResource, "function");
  const main = "https://fonts.gstatic.com/main.woff2",
    extra = "https://fonts.gstatic.com/maps.woff2",
    baseUrl = "http://127.0.0.1:12345/";
  const core = new Map([[main, { body: Buffer.from("main") }]]),
    supplement = new Map([[extra, { body: Buffer.from("maps") }]]);
  const fonts = { resources: core, frameResources: evidence.frameFontResources(core, supplement) };
  assert.equal(
    evidence.fontReplayResource(fonts, main, { frameUrl: baseUrl }, baseUrl),
    core.get(main),
  );
  assert.equal(
    evidence.fontReplayResource(
      fonts,
      extra,
      { frameUrl: "https://www.google.com/maps/embed?x=1", parentUrl: baseUrl },
      baseUrl,
    ),
    supplement.get(extra),
  );
  for (const owner of [
    { frameUrl: baseUrl },
    { frameUrl: "https://www.google.com/maps/embed?x=1" },
    { frameUrl: "https://www.google.com/maps/embed", parentUrl: "https://foreign.test/" },
    { frameUrl: "https://www.google.com/not-maps", parentUrl: baseUrl },
    { frameUrl: "https://evil.test/maps/embed", parentUrl: baseUrl },
    { frameUrl: "not-a-url", parentUrl: baseUrl },
  ])
    assert.equal(evidence.fontReplayResource(fonts, extra, owner, baseUrl), undefined);
  assert.equal(
    evidence.fontReplayResource({ resources: core }, extra, { frameUrl: baseUrl }, baseUrl),
    undefined,
  );
  assert.equal(
    evidence.fontReplayResource({ resources: new Map() }, main, { frameUrl: baseUrl }, baseUrl),
    undefined,
  );
  assert.throws(() => evidence.frameFontResources(core, new Map([[main, {}]])), /override/);
  assert.throws(
    () => evidence.frameFontResources(core, new Map([["https://evil.test/font", {}]])),
    /Google font/,
  );
  assert.throws(
    () => evidence.frameFontResources(core, new Map([["http://fonts.gstatic.com/font", {}]])),
    /Google font/,
  );
  assert.throws(() => evidence.frameFontResources(core, new Map()), /Empty/);
});

const completeBundle = () => {
  const identity = {
      sourceSha: "a".repeat(40),
      configSha256: "b".repeat(64),
      mediaIdentity: "c".repeat(64),
    },
    performance = summarizeHomeRuns(reports());
  return {
    identity,
    baseline: { sourceSha: "d".repeat(40), receiptSha256: "e".repeat(64), performance },
    vi: { status: "MATCH", comparisonStatus: "MATCH", cases: 31 },
    scenarios: ["legacy", "split", "fullwidth", "center", "showcase", "editorial"].map(
      (scenario) => ({
        scenario,
        identity,
        performance: {
          ...performance,
          calibration: ["mobile", "desktop"].flatMap((device) =>
            [1, 2, 3].map((run) => ({ device, run, status: "MATCH" })),
          ),
        },
      }),
    ),
    screenshots: [
      ...["split", "fullwidth", "center", "showcase", "editorial"].flatMap((layout) =>
        [1920, 768, 390].map((width) => layout + "-" + width),
      ),
      "legacy",
      "admin-list",
      "admin-editor-vi",
      "admin-editor-en",
      "admin-settings",
      ...["1920", "768", "390"].map((width) => "admin-preview-" + width),
    ].map((key) => ({ key, file: key + ".png", sha256: "f".repeat(64), identity })),
    rollback: [
      "bd45a06664f15ce07cabb1e5e39777568e547371",
      "721a6ec430e803eb6bdb84066440d3840191599e",
    ].map((sha) => ({
      sha,
      preserved: true,
      capability: 8,
      checksums: 7,
      schemaBinarySha256: "1".repeat(64),
      sourceFiles: 100,
      actions: ["content-status", "content-seed"],
    })),
  };
};
test("final evidence requires the complete producer-bound matrix, baseline and rollback proof", () => {
  assert.equal(
    typeof evidence.assertFinalBundle,
    "function",
    "Final completeness validator missing",
  );
  assert.doesNotThrow(() => evidence.assertFinalBundle(completeBundle()));
  for (const mutate of [
    (b) => delete b.baseline,
    (b) => b.screenshots.pop(),
    (b) => b.scenarios.pop(),
    (b) => b.rollback.pop(),
    (b) => (b.vi.status = "NEEDS_APPROVAL"),
    (b) => (b.scenarios[1].identity = { ...b.identity, sourceSha: "0".repeat(40) }),
    (b) => (b.scenarios[1].identity = { ...b.identity, configSha256: "0".repeat(64) }),
    (b) => (b.scenarios[1].identity = { ...b.identity, mediaIdentity: "0".repeat(64) }),
    (b) => (b.scenarios[1].performance.calibration[0].status = "CALIBRATION_DRIFT"),
    (b) => (b.scenarios[1].performance.cells[0].medians["largest-contentful-paint"] = Infinity),
    (b) => delete b.scenarios[1].performance.cells[0].medians["largest-contentful-paint"],
    (b) => (b.screenshots[0].sha256 = ""),
    (b) => (b.rollback[0].preserved = false),
    (b) => (b.fontSupplement = { file: "archive.json", sha256: "1".repeat(64) }),
  ]) {
    const bundle = completeBundle();
    mutate(bundle);
    assert.throws(() => evidence.assertFinalBundle(bundle));
  }
});

test("retained frame font archive verifies the declared digest and resource bytes", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "hero-frame-font-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, "resources"));
  const url = "https://fonts.gstatic.com/maps.woff2",
    body = Buffer.from("fixture font bytes"),
    sha256 = createHash("sha256").update(body).digest("hex"),
    file = join(directory, "manifest.json");
  await writeFile(join(directory, "resources", sha256), body);
  await writeFile(
    file,
    JSON.stringify({
      baseUrl: "http://127.0.0.1:1234/",
      resources: [{ url, type: "font", status: 200, contentType: "font/woff2", sha256 }],
    }),
  );
  const digest = createHash("sha256")
      .update(JSON.stringify([[url, sha256]]))
      .digest("hex"),
    bundle = { screenshots: [], fontSupplement: { file, sha256: digest } };
  await evidence.verifyFinalFiles(bundle);
  await assert.rejects(
    evidence.verifyFinalFiles({ ...bundle, fontSupplement: { file, sha256: "0".repeat(64) } }),
    /Frame font archive changed/,
  );
  await writeFile(join(directory, "resources", sha256), "changed");
  await assert.rejects(evidence.verifyFinalFiles(bundle), /Font fixture hash mismatch/);
});

test("performance-only mode requires a retained candidate", () => {
  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        [join(import.meta.dirname, "hero-evidence.mjs"), "performance"],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
      ),
    (error) => /--candidate required/.test(error.stderr),
  );
});
test("final screenshot files must exist and match their retained PNG bytes", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hero-final-files-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "shot.png"),
    bytes = PNG.sync.write(new PNG({ width: 1, height: 1 })),
    bundle = { screenshots: [{ file, sha256: hash(bytes) }] };
  await assert.rejects(evidence.verifyFinalFiles(bundle), /ENOENT/);
  await writeFile(file, bytes);
  await evidence.verifyFinalFiles(bundle);
  await writeFile(file, "changed");
  await assert.rejects(evidence.verifyFinalFiles(bundle), /bytes changed/);
});
test("performance comparisons retain signed deltas and ranges without inventing a tolerance", () => {
  const bundle = completeBundle();
  const same = evidence.compareHomePerformance(bundle.baseline.performance, bundle.scenarios);
  assert.equal(same.length, 12);
  assert(same.every((row) => Object.values(row.metrics).every((metric) => !metric.worse)));
  bundle.scenarios[0].performance.cells[0].medians["largest-contentful-paint"] += 1;
  const independent = summarizeHomeRuns(reports());
  const changed = evidence.compareHomePerformance(independent, bundle.scenarios);
  assert.equal(changed[0].metrics["largest-contentful-paint"].delta, 1);
  assert.equal(changed[0].metrics["largest-contentful-paint"].worse, true);
  assert.throws(() => evidence.compareHomePerformance({ cells: [] }, []));
});

test("actual CLI final orchestration exits nonzero on approval/drift, while MATCH and qualified baseline finish", async (t) => {
  for (const [mode, scenario, expected] of [
    ["final", "NEEDS_APPROVAL", 1],
    ["final", "CALIBRATION_DRIFT", 1],
    ["final", "MATCH", 0],
    ["final", "MISSING_BUNDLE", 1],
    ["baseline", "CALIBRATION_DRIFT", 0],
  ]) {
    const dir = await mkdtemp(join(tmpdir(), "hero-cli-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const child = spawnSync(
      process.execPath,
      [
        "--experimental-test-module-mocks",
        join(import.meta.dirname, "hero-evidence-cli-fixture.mjs"),
        dir,
        scenario,
        mode,
      ],
      { encoding: "utf8", timeout: 30000 },
    );
    assert.equal(child.status, expected, child.stdout + "\n" + child.stderr);
    if (expected) {
      assert.match(
        child.stderr,
        scenario === "NEEDS_APPROVAL"
          ? /Final VI gate must MATCH/
          : scenario === "MISSING_BUNDLE"
            ? /Missing required public\/admin screenshots/
            : /Final calibration must MATCH/,
      );
      const incomplete = JSON.parse(await readFile(join(dir, "output/result.json"), "utf8"));
      assert(["FAIL", "NEEDS_APPROVAL"].includes(incomplete.status));
      assert(!child.stdout.includes("HERO_FINAL_CAPTURED"));
    } else {
      const result = JSON.parse(await readFile(join(dir, "output/result.json"), "utf8"));
      assert.equal(
        result.status,
        mode === "final" ? "HERO_FINAL_CAPTURED" : "HERO_BASELINE_CAPTURED",
      );
    }
  }
});

const hash = (v) => createHash("sha256").update(v).digest("hex");
const desktopRun = (index = 2221.5) => ({
  environment: { benchmarkIndex: index },
  configSettings: {
    formFactor: "desktop",
    throttlingMethod: "simulate",
    throttling: {
      rttMs: 40,
      throughputKbps: 10240,
      requestLatencyMs: 0,
      downloadThroughputKbps: 0,
      uploadThroughputKbps: 0,
      cpuSlowdownMultiplier: 1,
    },
    screenEmulation: {
      mobile: false,
      width: 1350,
      height: 940,
      deviceScaleFactor: 1,
      disabled: false,
    },
  },
});
test("home settings retain successful calibration", async () => {
  const { homeSettingsEvidence } = await import("./hero-evidence.mjs");
  assert.equal(homeSettingsEvidence(desktopRun(), "desktop").status, "MATCH");
});
test("home baseline retains machine calibration drift without approving comparability", async () => {
  const { homeSettingsEvidence } = await import("./hero-evidence.mjs");
  const evidence = homeSettingsEvidence(desktopRun(1595), "desktop");
  assert.equal(evidence.status, "CALIBRATION_DRIFT");
  assert.match(evidence.error, /benchmarkIndex/);
});
test("home settings still reject bad throttling and invalid benchmark", async () => {
  const { homeSettingsEvidence } = await import("./hero-evidence.mjs");
  const bad = desktopRun(1595);
  bad.configSettings.throttling.cpuSlowdownMultiplier = 4;
  assert.throws(() => homeSettingsEvidence(bad, "desktop"), /throttling/);
  assert.throws(() => homeSettingsEvidence(desktopRun(NaN), "desktop"));
});

test("final evidence accepts only MATCH VI and six matching calibrations", async () => {
  const { assertFinalEvidence } = await import("./hero-evidence.mjs");
  const vi = { status: "MATCH", comparisonStatus: "MATCH" };
  const calibration = ["mobile", "desktop"].flatMap((device) =>
    [1, 2, 3].map((run) => ({ device, run, status: "MATCH" })),
  );
  assert.doesNotThrow(() => assertFinalEvidence(vi, { calibration }));
  for (const bad of [
    { ...vi, status: "NEEDS_APPROVAL" },
    { ...vi, comparisonStatus: "DIFFERENT" },
    {},
  ])
    assert.throws(() => assertFinalEvidence(bad, { calibration }), /VI/);
  for (const bad of [
    undefined,
    [],
    calibration.slice(1),
    calibration.map((r, i) => (i === 0 ? { ...r, status: "CALIBRATION_DRIFT" } : r)),
    calibration.map((r, i) => (i === 0 ? { ...r, status: "UNKNOWN" } : r)),
    calibration.map(() => calibration[0]),
  ])
    assert.throws(() => assertFinalEvidence(vi, { calibration: bad }), /calibration/i);
});
const metrics = [
  "largest-contentful-paint",
  "first-contentful-paint",
  "cumulative-layout-shift",
  "total-blocking-time",
  "speed-index",
];
const reports = () =>
  ["mobile", "desktop"].flatMap((device) =>
    [1, 2, 3].map((run) => ({
      device,
      run,
      scenario: "legacy",
      path: "/",
      lhr: {
        lighthouseVersion: "13.6.0",
        configSettings: { formFactor: device },
        categories: Object.fromEntries(
          ["performance", "accessibility", "best-practices", "seo"].map((k) => [
            k,
            { score: run / 4 },
          ]),
        ),
        audits: Object.fromEntries(metrics.map((k) => [k, { numericValue: run * 100 }])),
      },
    })),
  );

async function inputs(t) {
  const dir = await mkdtemp(join(tmpdir(), "hero-inputs-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sourceRoot = join(dir, "source"),
    artifactDir = join(dir, "artifact");
  await mkdir(sourceRoot);
  await mkdir(artifactDir);
  const git = (...args) => execFileSync("git", args, { cwd: sourceRoot, encoding: "utf8" });
  git("init", "--quiet");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "--quiet",
    "--allow-empty",
    "-m",
    "fixture",
  );
  const sourceSha = git("rev-parse", "HEAD").trim();
  await writeFile(join(artifactDir, "manifest.json"), JSON.stringify({ sourceSha }));
  const seedInput = join(dir, "seed.json");
  await writeFile(seedInput, "{}");
  const frozen = join(dir, "frozen"),
    errorControl = join(dir, "control");
  await mkdir(join(frozen, "resources"), { recursive: true });
  await mkdir(errorControl);
  const body = Buffer.from("archived font fixture");
  await writeFile(join(frozen, "resources", hash(body)), body);
  const manifest = {
    baseUrl: "http://127.0.0.1:1234",
    fixture: { seedSha256: hash("{}") },
    resources: [
      {
        url: "https://fonts.example.invalid/font.woff2",
        type: "font",
        status: 200,
        sha256: hash(body),
      },
    ],
  };
  const fontManifest = join(frozen, "manifest.json");
  await writeFile(fontManifest, JSON.stringify(manifest));
  await writeFile(join(errorControl, "manifest.json"), JSON.stringify(manifest));
  return {
    sourceRoot,
    artifactDir,
    seedInput,
    frozen,
    errorControl,
    fontManifest,
    chrome: process.execPath,
  };
}

test("accepts clean matching source and archived input bytes", async (t) => {
  await validateEvidenceInputs(await inputs(t));
});
for (const key of ["fontManifest", "seedInput", "errorControl", "chrome"])
  test("rejects missing " + key, async (t) => {
    const input = await inputs(t);
    input[key] += "-missing";
    await assert.rejects(validateEvidenceInputs(input));
  });
test("rejects dirty source including untracked files", async (t) => {
  const input = await inputs(t);
  await writeFile(join(input.sourceRoot, "dirty"), "x");
  await assert.rejects(validateEvidenceInputs(input), /clean|dirty/i);
});
test("rejects mismatched producer", async (t) => {
  const input = await inputs(t);
  await writeFile(
    join(input.artifactDir, "manifest.json"),
    JSON.stringify({ sourceSha: "0".repeat(40) }),
  );
  await assert.rejects(validateEvidenceInputs(input), /source|producer/i);
});
test("rejects changed original seed bytes", async (t) => {
  const input = await inputs(t);
  await writeFile(input.seedInput, '{"changed":true}');
  await assert.rejects(validateEvidenceInputs(input), /seed/i);
});
for (const change of [
  { baseUrl: "https://example.com" },
  { baseUrl: "http://127.0.0.1.evil.invalid" },
  { db: { host: "db.example.com", database: "bibi_test_0123456789abcdef" } },
  { db: { host: "127.0.0.1", database: "production" } },
])
  test("rejects unsafe origin/database " + JSON.stringify(change), async (t) => {
    await assert.rejects(validateEvidenceInputs({ ...(await inputs(t)), ...change }));
  });
test("rejects incomplete home evidence", () =>
  assert.throws(() => summarizeHomeRuns([]), /three|missing/i));
test("three unique mobile and desktop runs produce median/range for metrics and every category", () => {
  const summary = summarizeHomeRuns(reports());
  assert.equal(summary.cells.length, 2);
  assert.equal(summary.cells[0].medians["largest-contentful-paint"], 200);
  assert.deepEqual(summary.cells[0].ranges["largest-contentful-paint"], [100, 300]);
  assert.equal(summary.cells[0].medians.performance, 0.5);
  assert.equal(summary.cells[0].runs, 3);
});
test("retains LCP element, request timing, all categories and settings", () => {
  const lhr = reports()[0].lhr;
  lhr.audits["largest-contentful-paint-element"] = {
    details: { items: [{ node: { selector: "img.hero" } }] },
  };
  lhr.audits["network-requests"] = {
    details: { items: [{ url: "/hero.webp", startTime: 1, endTime: 2 }] },
  };
  const evidence = homeRunEvidence(lhr);
  assert.deepEqual(evidence.lcpElement, lhr.audits["largest-contentful-paint-element"].details);
  assert.deepEqual(evidence.network, lhr.audits["network-requests"].details);
  assert.deepEqual(evidence.categories, lhr.categories);
  assert.deepEqual(evidence.configSettings, lhr.configSettings);
  assert.equal(evidence.metrics["cumulative-layout-shift"], 100);
});
for (const mutate of [
  (r) => r.pop(),
  (r) => r.push(r[0]),
  (r) => {
    r[0].run = 2;
  },
  (r) => {
    delete r[0].lhr.audits["largest-contentful-paint"];
  },
  (r) => {
    r[0].lhr.audits["first-contentful-paint"].numericValue = NaN;
  },
  (r) => {
    delete r[0].lhr.categories.seo;
  },
  (r) => {
    r[0].lhr.runtimeError = { code: "ERROR" };
  },
  (r) => {
    r[0].path = "/about";
  },
  (r) => {
    r[0].lhr.lighthouseVersion = "other";
  },
])
  test("rejects incomplete/invalid run " + mutate.toString(), () => {
    const r = reports();
    mutate(r);
    assert.throws(() => summarizeHomeRuns(r));
  });
