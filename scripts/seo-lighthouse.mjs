import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify, parseArgs } from "node:util";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { SEO_ROUTES, assertSourceIdentity, assertMediaIdentity } from "./seo-evidence.mjs";

const execute = promisify(execFile);
const metricKeys = [
  "first-contentful-paint",
  "largest-contentful-paint",
  "total-blocking-time",
  "cumulative-layout-shift",
  "speed-index",
];
const minimumCategories = [
  "performance",
  "accessibility",
  "best-practices",
  "seo",
  "agentic-browsing",
];
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function summarizeLighthouse(reports, { productRuns = 3 } = {}) {
  assert.ok([3, 7].includes(productRuns), "Product requires three or seven runs");
  const failed = [],
    cells = [];
  const keys = [
    ...new Set([
      ...minimumCategories,
      ...reports.flatMap((r) => Object.keys(r.lhr?.categories ?? {})),
    ]),
  ];
  for (const report of reports)
    if (!SEO_ROUTES.includes(report.path) || !["mobile", "desktop"].includes(report.device))
      failed.push("Unexpected route/device");
  for (const path of SEO_ROUTES)
    for (const device of ["mobile", "desktop"]) {
      const runs = reports.filter((r) => r.path === path && r.device === device);
      const label = path + " " + device;
      const count =
        path === "/products/bun-bo-hue-notebook" && device === "mobile" ? productRuns : 3;
      if (
        runs.length !== count ||
        JSON.stringify(runs.map((r) => r.run).sort()) !==
          JSON.stringify(Array.from({ length: count }, (_, i) => i + 1))
      )
        failed.push(label + ": " + count + " unique runs required");
      for (const r of runs) {
        if (r.lhr?.runtimeError) failed.push(label + ": runtime " + r.lhr.runtimeError.code);
        for (const key of keys) {
          const score = r.lhr?.categories?.[key]?.score;
          if (typeof score !== "number" || !Number.isFinite(score) || score <= 0.95 || score > 1)
            failed.push(label + " run " + r.run + ": " + key + "=" + score);
        }
        for (const key of metricKeys)
          if (
            typeof r.lhr?.audits?.[key]?.numericValue !== "number" ||
            !Number.isFinite(r.lhr.audits[key].numericValue)
          )
            failed.push(label + ": missing metric " + key);
      }
      const values = (key) =>
        runs.map((r) => r.lhr?.audits?.[key]?.numericValue).filter(Number.isFinite);
      cells.push({
        path,
        device,
        categories: Object.fromEntries(
          keys.map((key) => [
            key,
            median(
              runs
                .map((r) => r.lhr?.categories?.[key]?.score)
                .filter((v) => typeof v === "number" && Number.isFinite(v)),
            ) ?? null,
          ]),
        ),
        metrics: Object.fromEntries(metricKeys.map((key) => [key, median(values(key)) ?? null])),
        metricRanges: Object.fromEntries(
          metricKeys.map((key) => [
            key,
            values(key).length ? [Math.min(...values(key)), Math.max(...values(key))] : null,
          ]),
        ),
      });
    }
  return { cells, failed };
}

export function auditEvidence(lhr) {
  return {
    lighthouseVersion: lhr.lighthouseVersion,
    environment: lhr.environment,
    configSettings: lhr.configSettings,
    categories: lhr.categories,
    metrics: Object.fromEntries(
      metricKeys.map((key) => [key, lhr.audits?.[key]?.numericValue ?? null]),
    ),
    lcp:
      lhr.audits?.["largest-contentful-paint-element"]?.details ??
      lhr.audits?.["lcp-discovery-insight"]?.details ??
      lhr.audits?.["lcp-breakdown-insight"]?.details ??
      null,
    cpu: lhr.audits?.["mainthread-work-breakdown"]?.details ?? null,
    unusedJs: lhr.audits?.["unused-javascript"]?.details ?? null,
    network: lhr.audits?.["network-requests"]?.details ?? null,
    requestChain: lhr.audits?.["network-dependency-tree-insight"]?.details ?? null,
    runWarnings: lhr.runWarnings ?? [],
    runtimeError: lhr.runtimeError ?? null,
  };
}

export function assertLighthouseSettings(lhr, device, paired) {
  assert.ok(["mobile", "desktop"].includes(device), "Known device required");
  const mobile = device === "mobile",
    settings = lhr.configSettings;
  assert.ok(settings, "Missing configSettings");
  assert.equal(settings.formFactor, device, "formFactor mismatch");
  assert.equal(settings.throttlingMethod, "simulate", "Simulated throttling required");
  assert.deepEqual(
    settings.throttling,
    mobile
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
    "throttling mismatch",
  );
  assert.deepEqual(
    settings.screenEmulation,
    mobile
      ? { mobile: true, width: 412, height: 823, deviceScaleFactor: 1.75, disabled: false }
      : { mobile: false, width: 1350, height: 940, deviceScaleFactor: 1, disabled: false },
    "screenEmulation mismatch",
  );
  const reference = mobile ? 2219 : 2221.5,
    index = lhr.environment?.benchmarkIndex,
    range = [reference * 0.75, reference * 1.25];
  assert.ok(
    Number.isFinite(index) && index >= range[0] && index <= range[1],
    "benchmarkIndex outside perf-research reference ±25%: " + index,
  );
  const pairedIndex = paired?.environment?.benchmarkIndex,
    ratio = paired ? Math.max(index, pairedIndex) / Math.min(index, pairedIndex) : null;
  if (paired)
    assert.ok(
      Number.isFinite(ratio) && ratio <= 1.2,
      "Paired benchmarkIndex differs by >20%: " + ratio,
    );
  return {
    formFactor: settings.formFactor,
    throttling: settings.throttling,
    screenEmulation: settings.screenEmulation,
    benchmarkIndex: index,
    referenceBenchmarkIndex: reference,
    benchmarkRange: range,
    pairedBenchmarkRatio: ratio,
  };
}

function loopback(value) {
  const url = new URL(value);
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error("Only loopback artifact origins are authorized");
  return url.origin;
}

export async function main(args = process.argv.slice(2)) {
  const { values } = parseArgs({
    args,
    options: {
      "baseline-url": { type: "string" },
      "candidate-url": { type: "string" },
      "baseline-sha": { type: "string" },
      "candidate-sha": { type: "string" },
      output: { type: "string" },
      runs: { type: "string", default: "3" },
      "product-runs": { type: "string", default: "3" },
      chrome: { type: "string" },
      summarize: { type: "string" },
      "require-target": { type: "boolean", default: false },
    },
  });
  let result;
  if (values.summarize) {
    result = summarizeLighthouse(JSON.parse(await readFile(values.summarize, "utf8")));
  } else {
    if (
      values.runs !== "3" ||
      !["3", "7"].includes(values["product-runs"]) ||
      !values.output ||
      !values.chrome
    )
      throw new Error("Require --runs 3, --output and pinned --chrome");
    const origins = [loopback(values["baseline-url"]), loopback(values["candidate-url"])];
    if (origins[0] === origins[1])
      throw new Error("Distinct main and branch artifact servers required");
    const sources = await Promise.all(
      origins.map(async (origin) => {
        const r = await fetch(origin + "/__seo-evidence.json");
        if (!r.ok) throw new Error("Missing artifact identity");
        return r.json();
      }),
    );
    assertSourceIdentity(sources, {
      baselineSha: values["baseline-sha"],
      candidateSha: values["candidate-sha"],
    });
    assertMediaIdentity(sources[0].media, sources[1].media);
    const chromeVersion = (await execute(values.chrome, ["--version"])).stdout.trim();
    if (!chromeVersion.endsWith("156.0.8078.4"))
      throw new Error("Chrome version must match perf-research: " + chromeVersion);
    const output = resolve(values.output);
    await mkdir(output);
    const manifest = {
      status: "RUNNING",
      sources,
      chromeVersion,
      chromeSha256: hash(await readFile(values.chrome)),
      nodeVersion: process.version,
      settings: {
        lighthouse: "13.6.0",
        runs: 3,
        productMobileRuns: Number(values["product-runs"]),
        coldChromePerRun: true,
        normalMotion: true,
        spacingMs: 10000,
        mobile: "defaults: simulated throttling, 4x CPU",
        desktop: "preset desktop: 1x CPU, 40ms RTT, 10240Kbps",
        maxWaitForLoad: 60000,
        maxWaitForFcp: 30000,
      },
      attempts: [],
      settingsViolations: [],
    };
    const pairs = new Map();
    const reports = { baseline: [], candidate: [] };
    const save = () =>
      writeFile(join(output, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
    for (const [routeIndex, path] of SEO_ROUTES.entries())
      for (const device of ["mobile", "desktop"])
        for (const run of Array.from(
          {
            length:
              path === "/products/bun-bo-hue-notebook" && device === "mobile"
                ? Number(values["product-runs"])
                : 3,
          },
          (_, i) => i + 1,
        ))
          for (const role of run % 2 === 0
            ? ["candidate", "baseline"]
            : ["baseline", "candidate"]) {
            for (const attempt of [1, 2]) {
              const label = `${routeIndex}-${device}-${role}-r${run}-a${attempt}`,
                prefix = join(output, label);
              const command = [
                resolve("node_modules/lighthouse/cli/index.js"),
                origins[role === "baseline" ? 0 : 1] + path,
                "--output=json",
                "--output-path=" + prefix + ".json",
                "--save-assets",
                "--chrome-flags=--headless --no-sandbox --disable-dev-shm-usage",
                "--max-wait-for-load=60000",
                "--max-wait-for-fcp=30000",
                ...(device === "desktop" ? ["--preset=desktop"] : []),
              ];
              console.log("LIGHTHOUSE_START", path, device, role, run, attempt);
              let failure = null,
                stdout = "",
                stderr = "",
                lhr;
              try {
                ({ stdout, stderr } = await execute(process.execPath, command, {
                  timeout: 180000,
                  maxBuffer: 16 * 1024 * 1024,
                  env: { ...process.env, CHROME_PATH: resolve(values.chrome) },
                }));
              } catch (error) {
                failure = error.message;
                stdout = error.stdout ?? "";
                stderr = error.stderr ?? "";
              }
              await writeFile(prefix + ".log", stdout + stderr);
              try {
                lhr = JSON.parse(await readFile(prefix + ".json", "utf8"));
              } catch {
                failure ??= "Missing Lighthouse report";
              }
              if (lhr?.lighthouseVersion !== "13.6.0")
                failure ??= "Unexpected or missing Lighthouse version";
              if (lhr?.runtimeError) failure ??= lhr.runtimeError.code;
              let settingsCheck = null;
              if (!failure) {
                try {
                  const key = path + "|" + device + "|" + run;
                  settingsCheck = assertLighthouseSettings(lhr, device, pairs.get(key));
                  pairs.set(key, lhr);
                } catch (error) {
                  failure = "Settings validation: " + error.message;
                  manifest.settingsViolations.push({ path, device, role, run, failure });
                }
              }
              const files = await Promise.all(
                (await readdir(output))
                  .filter((file) => file.startsWith(label + ".") || file.startsWith(label + "-"))
                  .map(async (file) => ({
                    file,
                    sha256: hash(await readFile(join(output, file))),
                  })),
              );
              manifest.attempts.push({
                path,
                device,
                role,
                run,
                attempt,
                command: [process.execPath, ...command],
                failure,
                files,
                evidence: lhr ? auditEvidence(lhr) : null,
                settingsCheck,
              });
              await save();
              console.log(
                "LIGHTHOUSE_RESULT",
                path,
                device,
                role,
                run,
                failure ??
                  Object.fromEntries(Object.entries(lhr.categories).map(([k, v]) => [k, v.score])),
              );
              const transport =
                ["FAILED_DOCUMENT_REQUEST", "ERRORED_DOCUMENT_REQUEST"].includes(
                  lhr?.runtimeError?.code,
                ) ||
                (!lhr && /ECONNRESET|ECONNREFUSED|ERR_CONNECTION/.test(stderr));
              if (!failure && lhr) {
                reports[role].push({ path, device, run, lhr });
                break;
              }
              if (attempt === 2 || !transport) break;
              await delay(10000);
            }
            await delay(10000);
          }
    result = {
      baseline: summarizeLighthouse(reports.baseline, {
        productRuns: Number(values["product-runs"]),
      }),
      candidate: summarizeLighthouse(reports.candidate, {
        productRuns: Number(values["product-runs"]),
      }),
    };
    result.settingsViolations = manifest.settingsViolations;
    result.failed = [
      ...result.baseline.failed.map((s) => "main: " + s),
      ...result.candidate.failed.map((s) => "branch: " + s),
      ...manifest.settingsViolations.map((s) => s.failure),
    ];
    manifest.status = result.failed.length ? "TARGET_UNMET" : "TARGET_PASS";
    await save();
    await writeFile(join(output, "summary.json"), JSON.stringify(result, null, 2) + "\n");
  }
  console.log(result.failed.length ? "TARGET_UNMET" : "TARGET_PASS", JSON.stringify(result));
  return result.settingsViolations?.length || (values["require-target"] && result.failed.length)
    ? 1
    : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
