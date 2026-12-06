import { mock } from "node:test";
import * as child from "node:child_process";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { root, isMain } from "./runtime.mjs";
import { assertTestDatabaseTarget } from "./test-database.mjs";
import { devices } from "playwright";
import * as finalEvidence from "./hero-final.mjs";

const [dir, scenario, mode = "final"] = process.argv.slice(2),
  sha = "721a6ec430e803eb6bdb84066440d3840191599e";
const target = fileURLToPath(new URL("./hero-evidence.mjs", import.meta.url)),
  out = join(dir, "output"),
  source = join(out, "source"),
  artifact = join(out, "package", "local-" + sha);
const hash = (b) => createHash("sha256").update(b).digest("hex"),
  json = async (p, v) => writeFile(p, JSON.stringify(v));
const frozen = join(dir, "frozen"),
  control = join(dir, "control"),
  baseline = join(dir, "baseline"),
  chrome = join(dir, "chrome"),
  seed = join(dir, "seed.json");
await Promise.all([frozen, control, baseline].map((p) => mkdir(p)));
await writeFile(chrome, "chrome fixture");
await writeFile(seed, "{}");
await json(join(frozen, "manifest.json"), { cases: [], fixture: { seedSha256: hash("{}") } });
await json(join(control, "manifest.json"), {});
const hashes = { fonts: "fonts" };
for (const [key, path] of Object.entries({
  seed,
  frozenManifest: join(frozen, "manifest.json"),
  errorManifest: join(control, "manifest.json"),
  chrome,
  comparator: join(root, "scripts/i18n-visual.mjs"),
}))
  hashes[key] = hash(await readFile(path));
await json(join(baseline, "receipt.json"), { hashes });
mock.module(new URL("./hero-final.mjs", import.meta.url).href, {
  exports: {
    ...finalEvidence,
    verifyFinalFiles: async () => {},
    captureFinalEvidence: async ({ receipt, legacyPerformance, vi }) => {
      const identity = {
        sourceSha: receipt.sourceSha,
        configSha256: "b".repeat(64),
        mediaIdentity: "c".repeat(64),
      };
      return {
        identity,
        baseline: { sourceSha: sha, receiptSha256: "d".repeat(64), performance: legacyPerformance },
        vi: { ...vi, cases: 31 },
        scenarios: ["legacy", ...finalEvidence.FINAL_LAYOUTS].map((scenario) => ({
          scenario,
          identity,
          performance: legacyPerformance,
        })),
        screenshots: finalEvidence.FINAL_SCREENSHOTS.slice(
          scenario === "MISSING_BUNDLE" ? 1 : 0,
        ).map((key) => ({ key, file: key + ".png", sha256: "e".repeat(64), identity })),
        rollback: [
          "bd45a06664f15ce07cabb1e5e39777568e547371",
          "721a6ec430e803eb6bdb84066440d3840191599e",
        ].map((sha) => ({
          sha,
          preserved: true,
          checksums: 7,
          capability: 8,
          sourceFiles: 134,
          schemaBinarySha256: "f".repeat(64),
          actions: ["content-status", "content-seed"],
        })),
      };
    },
  },
});
mock.module("node:child_process", {
  exports: {
    ...child,
    execFileSync: (command, args) =>
      command === chrome ? "Google Chrome 156.0.8078.4" : args.includes("--porcelain") ? "" : sha,
  },
});
mock.module(new URL("./runtime.mjs", import.meta.url).href, {
  exports: {
    root,
    isMain,
    run: async (command) => {
      if (command === "git") await mkdir(source);
      if (command === process.execPath) {
        await mkdir(artifact, { recursive: true });
        await json(join(artifact, "manifest.json"), { sourceSha: sha });
        await writeFile(artifact + ".tgz", "archive fixture");
      }
    },
  },
});
mock.module(new URL("./test-database.mjs", import.meta.url).href, {
  exports: { ensureTestDatabase: async () => ({}), assertTestDatabaseTarget },
});
const fontUrl = "https://fonts.example.invalid/font.woff2",
  resources = new Map([[fontUrl, { body: Buffer.from("font"), contentType: "font/woff2" }]]);
mock.module(new URL("./i18n-visual.mjs", import.meta.url).href, {
  exports: {
    capture: async ({ outDir }) => {
      await mkdir(outDir);
      await json(join(outDir, "manifest.json"), { cases: [] });
    },
    createFixtureManifest: async () => ({}),
    compareCaptures: async (_a, _b, outDir) => {
      if (scenario === "NEEDS_APPROVAL" && outDir.endsWith("vi-ledger-comparison"))
        throw new Error("Transport producer source differs");
      return { status: "MATCH", cases: [] };
    },
    loadFontFixture: async () => ({ sha256: "fonts", resources }),
    headParts: () => ({ nodes: [] }),
  },
});
mock.module(new URL("../tests/e2e/helpers/hero-artifact.mjs", import.meta.url).href, {
  exports: {
    startHeroArtifact: async () => ({
      baseUrl: "http://127.0.0.1:1234",
      database: { host: "127.0.0.1", database: "bibi_test_0123456789abcdef" },
      close: async () => {},
    }),
  },
});
mock.module("playwright", {
  exports: {
    devices,
    chromium: {
      connectOverCDP: async () => ({
        contexts: () => [
          {
            route: async (_pattern, handler) =>
              handler({ request: () => ({ url: () => fontUrl }), fulfill: async () => {} }),
          },
        ],
        close: async () => {},
      }),
    },
  },
});
mock.module("chrome-launcher", {
  exports: { launch: async () => ({ port: 1234, kill: async () => {} }) },
});
mock.module("lighthouse/core/config/desktop-config.js", {
  exports: { default: { desktop: true } },
});
mock.module("lighthouse/core/lib/asset-saver.js", { exports: { saveAssets: async () => {} } });
mock.module("lighthouse", {
  exports: {
    default: async (_url, _flags, config) => {
      const mobile = !config?.desktop,
        formFactor = mobile ? "mobile" : "desktop";
      return {
        report: ["{}", "<html></html>"],
        artifacts: {},
        lhr: {
          lighthouseVersion: "13.6.0",
          environment: { benchmarkIndex: scenario === "CALIBRATION_DRIFT" ? 1000 : 2220 },
          configSettings: {
            formFactor,
            throttlingMethod: "simulate",
            throttling: mobile
              ? {
                  rttMs: 150,
                  throughputKbps: 1638.4,
                  requestLatencyMs: 562.5,
                  downloadThroughputKbps: 1474.5600000000002,
                  uploadThroughputKbps: 675,
                  cpuSlowdownMultiplier: 4,
                }
              : {
                  rttMs: 40,
                  throughputKbps: 10240,
                  requestLatencyMs: 0,
                  downloadThroughputKbps: 0,
                  uploadThroughputKbps: 0,
                  cpuSlowdownMultiplier: 1,
                },
            screenEmulation: mobile
              ? { mobile: true, width: 412, height: 823, deviceScaleFactor: 1.75, disabled: false }
              : { mobile: false, width: 1350, height: 940, deviceScaleFactor: 1, disabled: false },
          },
          categories: Object.fromEntries(
            ["performance", "accessibility", "best-practices", "seo"].map((k) => [k, { score: 1 }]),
          ),
          audits: Object.fromEntries(
            [
              "largest-contentful-paint",
              "first-contentful-paint",
              "cumulative-layout-shift",
              "total-blocking-time",
              "speed-index",
            ].map((k) => [k, { numericValue: 100 }]),
          ),
        },
      };
    },
  },
});
process.argv = [
  process.execPath,
  target,
  mode,
  "--source-root",
  dir,
  "--out",
  out,
  "--chrome",
  chrome,
  "--frozen",
  frozen,
  "--error-control",
  control,
  "--seed-input",
  seed,
  "--baseline",
  baseline,
];
await import(target);
