import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { summarizeLighthouse, auditEvidence, assertLighthouseSettings } from "./seo-lighthouse.mjs";
import { SEO_ROUTES } from "./seo-evidence.mjs";

const categories = ["performance", "accessibility", "best-practices", "seo", "agentic-browsing"];
const metrics = [
  "first-contentful-paint",
  "largest-contentful-paint",
  "total-blocking-time",
  "cumulative-layout-shift",
  "speed-index",
];
const complete = () =>
  SEO_ROUTES.flatMap((path) =>
    ["mobile", "desktop"].flatMap((device) =>
      [1, 2, 3].map((run) => ({
        path,
        device,
        run,
        lhr: {
          categories: Object.fromEntries(categories.map((key) => [key, { score: 0.96 }])),
          audits: Object.fromEntries(metrics.map((key) => [key, { numericValue: 1 }])),
        },
      })),
    ),
  );

test("seven product-mobile runs are mandatory when requested", () => {
  const reports = complete(),
    product = reports.find(
      (r) => r.path === "/products/bun-bo-hue-notebook" && r.device === "mobile",
    );
  assert.ok(summarizeLighthouse(reports, { productRuns: 7 }).failed.length);
  for (let run = 4; run <= 7; run++) reports.push({ ...product, run });
  assert.deepEqual(summarizeLighthouse(reports, { productRuns: 7 }).failed, []);
});
test("each run matches pinned device settings and bounded comparable benchmarkIndex", () => {
  const mobile = {
    configSettings: {
      formFactor: "mobile",
      throttlingMethod: "simulate",
      throttling: {
        rttMs: 150,
        throughputKbps: 1638.4,
        requestLatencyMs: 562.5,
        downloadThroughputKbps: 1474.5600000000002,
        uploadThroughputKbps: 675,
        cpuSlowdownMultiplier: 4,
      },
      screenEmulation: {
        mobile: true,
        width: 412,
        height: 823,
        deviceScaleFactor: 1.75,
        disabled: false,
      },
    },
    environment: { benchmarkIndex: 2200 },
  };
  assert.equal(assertLighthouseSettings(mobile, "mobile", mobile).pairedBenchmarkRatio, 1);
  for (const change of [
    (r) => delete r.configSettings,
    (r) => (r.configSettings.formFactor = "desktop"),
    (r) => (r.configSettings.throttling.cpuSlowdownMultiplier = 1),
    (r) => (r.configSettings.screenEmulation.width = 390),
    (r) => (r.environment.benchmarkIndex = 0),
    (r) => delete r.environment.benchmarkIndex,
  ]) {
    const r = structuredClone(mobile);
    change(r);
    assert.throws(() => assertLighthouseSettings(r, "mobile"));
  }
  assert.throws(
    () => assertLighthouseSettings(mobile, "mobile", { environment: { benchmarkIndex: 1700 } }),
    /Paired benchmark/,
  );
});

test("all emitted categories above 0.95 and three complete runs pass", () => {
  const reports = complete();
  for (const report of reports) report.lhr.categories.extra = { score: 0.99 };
  const summary = summarizeLighthouse(reports);
  assert.deepEqual(summary.failed, []);
  assert.equal(summary.cells.length, 20);
  assert.equal(summary.cells[0].categories.extra, 0.99);
  assert.equal(summary.cells[0].metrics["largest-contentful-paint"], 1);
});
test("0.95, null/missing category, unknown-category regression and agentic 0.67 fail", () => {
  for (const [key, value] of [
    ["performance", 0.95],
    ["agentic-browsing", 0.67],
    ["seo", null],
    ["extra", 0.5],
  ]) {
    const reports = complete();
    reports[0].lhr.categories[key] = { score: value };
    assert.ok(summarizeLighthouse(reports).failed.length > 0);
  }
  const reports = complete();
  for (const report of reports) delete report.lhr.categories.seo;
  assert.ok(summarizeLighthouse(reports).failed.length > 0);
});
test("missing/duplicate runs, absent cells, empty input and runtime failures cannot pass", () => {
  for (const reports of [
    [],
    complete().slice(1),
    [...complete(), complete()[0]],
    complete().filter((r) => r.path !== "/"),
  ])
    assert.ok(summarizeLighthouse(reports).failed.length > 0);
  const reports = complete();
  reports[0].lhr.runtimeError = { code: "NO_FCP" };
  assert.ok(summarizeLighthouse(reports).failed.length > 0);
  delete reports[0].lhr.audits["speed-index"];
  assert.ok(summarizeLighthouse(reports).failed.some((s) => s.includes("speed-index")));
});
test("medians and baseline ranges retain numeric precision", () => {
  const reports = complete();
  for (const r of reports.filter((r) => r.path === "/" && r.device === "mobile"))
    r.lhr.audits["speed-index"].numericValue = [4, 1, 2][r.run - 1];
  const c = summarizeLighthouse(reports).cells.find((c) => c.path === "/" && c.device === "mobile");
  assert.equal(c.metrics["speed-index"], 2);
  assert.deepEqual(c.metricRanges["speed-index"], [1, 4]);
});
test("evidence retains all categories, versions, LCP, CPU and unused-JS audit details", () => {
  const lhr = complete()[0].lhr;
  lhr.lighthouseVersion = "13.6.0";
  lhr.environment = { hostUserAgent: "Chrome/156" };
  lhr.audits["lcp-discovery-insight"] = { details: { items: [{ node: { snippet: "<img>" } }] } };
  lhr.audits["unused-javascript"] = { details: { items: [{ url: "chunk.js", wastedBytes: 30 }] } };
  lhr.audits["mainthread-work-breakdown"] = {
    details: { items: [{ group: "script", duration: 20 }] },
  };
  const e = auditEvidence(lhr);
  assert.equal(e.lighthouseVersion, "13.6.0");
  assert.equal(e.lcp.items[0].node.snippet, "<img>");
  assert.equal(e.cpu.items[0].duration, 20);
  assert.equal(e.unusedJs.items[0].wastedBytes, 30);
  assert.deepEqual(Object.keys(e.categories), categories);
});
test("default records unmet targets, require-target rejects missing/unmet runs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "seo-lh-policy-"));
  try {
    const input = join(dir, "input.json");
    await writeFile(input, JSON.stringify([]));
    const run = (extra) =>
      spawnSync(process.execPath, ["scripts/seo-lighthouse.mjs", "--summarize", input, ...extra], {
        encoding: "utf8",
      });
    const ordinary = run([]);
    assert.equal(ordinary.status, 0);
    assert.match(ordinary.stdout, /TARGET_UNMET/);
    assert.doesNotMatch(ordinary.stdout, /TARGET_PASS/);
    assert.equal(run(["--require-target"]).status, 1);
    const unmet = complete();
    unmet[0].lhr.categories.performance.score = 0.95;
    await writeFile(input, JSON.stringify(unmet));
    assert.equal(run(["--require-target"]).status, 1);
    assert.match(run([]).stdout, /TARGET_UNMET/);
    await writeFile(input, JSON.stringify(complete()));
    assert.equal(run(["--require-target"]).status, 0);
  } finally {
    await rm(dir, { recursive: true });
  }
});
