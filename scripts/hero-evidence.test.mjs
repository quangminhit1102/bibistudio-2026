import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { validateEvidenceInputs, summarizeHomeRuns, homeRunEvidence } from "./hero-evidence.mjs";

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

test("actual CLI final orchestration exits nonzero on approval/drift, while MATCH and qualified baseline finish", async (t) => {
  for (const [mode, scenario, expected] of [
    ["final", "NEEDS_APPROVAL", 1],
    ["final", "CALIBRATION_DRIFT", 1],
    ["final", "MATCH", 0],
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
        scenario === "NEEDS_APPROVAL" ? /Final VI gate must MATCH/ : /Final calibration must MATCH/,
      );
      await assert.rejects(readFile(join(dir, "output/result.json")), { code: "ENOENT" });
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
