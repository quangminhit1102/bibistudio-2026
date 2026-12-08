import assert from "node:assert/strict";
import { readFile, writeFile, mkdir, readdir, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { resolve, join, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { isMain, root, run } from "./runtime.mjs";
import { assertTestDatabaseTarget, ensureTestDatabase } from "./test-database.mjs";
import {
  capture,
  createFixtureManifest,
  compareCaptures,
  loadFontFixture,
  headParts,
} from "./i18n-visual.mjs";
import { withoutPublication } from "../tests/fixtures/i18n-translations/delta.mjs";
import { auditEvidence, assertLighthouseSettings } from "./seo-lighthouse.mjs";
import { startHeroArtifact } from "../tests/e2e/helpers/hero-artifact.mjs";
import { assertFinalBundle, captureFinalEvidence, verifyFinalFiles } from "./hero-final.mjs";
export { assertFinalBundle, compareHomePerformance, verifyFinalFiles } from "./hero-final.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const save = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + "\n");
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const metrics = [
  "largest-contentful-paint",
  "first-contentful-paint",
  "cumulative-layout-shift",
  "total-blocking-time",
  "speed-index",
];
const categories = ["performance", "accessibility", "best-practices", "seo"];

export function frameFontResources(core, supplement) {
  assert(supplement.size, "Empty frame font archive");
  for (const url of supplement.keys()) {
    assert(!core.has(url), "Frame fonts cannot override frozen fonts");
    const parsed = new URL(url);
    assert(
      parsed.protocol === "https:" &&
        ["fonts.googleapis.com", "fonts.gstatic.com"].includes(parsed.hostname),
      "Google font URLs required for frame archive",
    );
  }
  return supplement;
}

export function fontReplayResource(fonts, url, owner, baseUrl) {
  if (fonts.resources.has(url)) return fonts.resources.get(url);
  if (!fonts.frameResources?.has(url) || !owner.parentUrl) return undefined;
  try {
    const frame = new URL(owner.frameUrl);
    if (
      frame.origin === "https://www.google.com" &&
      frame.pathname === "/maps/embed" &&
      new URL(owner.parentUrl).origin === new URL(baseUrl).origin
    )
      return fonts.frameResources.get(url);
  } catch {
    return undefined;
  }
  return undefined;
}

export async function validateEvidenceInputs(input) {
  for (const key of [
    "sourceRoot",
    "artifactDir",
    "frozen",
    "errorControl",
    "seedInput",
    "chrome",
    "fontManifest",
  ]) {
    assert(input[key], "Missing " + key);
    await stat(input[key]);
  }
  assert.equal(git(input.sourceRoot, "status", "--porcelain"), "", "Producer source must be clean");
  const manifest = await json(join(input.artifactDir, "manifest.json"));
  assert.equal(
    manifest.sourceSha,
    git(input.sourceRoot, "rev-parse", "HEAD"),
    "Producer source SHA mismatch",
  );
  const frozen = await json(join(input.frozen, "manifest.json"));
  await json(join(input.errorControl, "manifest.json"));
  assert.equal(
    hash(await readFile(input.seedInput)),
    frozen.fixture.seedSha256,
    "Frozen seed hash mismatch",
  );
  assert((await loadFontFixture(input.fontManifest)).resources.size, "Missing archived fonts");
  if (input.fontSupplement)
    frameFontResources(
      (await loadFontFixture(input.fontManifest)).resources,
      (await loadFontFixture(input.fontSupplement)).resources,
    );
  if (input.db) assertTestDatabaseTarget(input.db);
  if (input.baseUrl) {
    const url = new URL(input.baseUrl);
    assert.equal(url.protocol, "http:");
    assert(
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname),
      "Only loopback origins allowed",
    );
    assert(
      !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash,
      "Bare loopback origin required",
    );
  }
}

export function summarizeHomeRuns(reports) {
  assert(reports.length, "Missing three home runs per device");
  const scenarios = [...new Set(reports.map((r) => r.scenario))],
    cells = [];
  for (const r of reports) {
    assert(typeof r.scenario === "string" && r.scenario.trim(), "Missing scenario");
    assert.equal(r.path, "/");
    assert(["mobile", "desktop"].includes(r.device));
    assert.equal(r.lhr?.lighthouseVersion, "13.6.0");
    assert(!r.lhr.runtimeError);
  }
  const keys = [
    ...metrics,
    ...new Set([...categories, ...reports.flatMap((r) => Object.keys(r.lhr.categories ?? {}))]),
  ];
  for (const scenario of scenarios)
    for (const device of ["mobile", "desktop"]) {
      const runs = reports.filter((r) => r.scenario === scenario && r.device === device);
      assert.deepEqual(
        runs.map((r) => r.run).sort(),
        [1, 2, 3],
        "Three unique runs required: " + device,
      );
      const medians = {},
        ranges = {};
      for (const key of keys) {
        const values = runs
          .map((r) =>
            metrics.includes(key)
              ? r.lhr.audits?.[key]?.numericValue
              : r.lhr.categories?.[key]?.score,
          )
          .sort((a, b) => a - b);
        assert(
          values.every((v) => typeof v === "number" && Number.isFinite(v)),
          "Missing/invalid " + key,
        );
        medians[key] = values[1];
        ranges[key] = [values[0], values[2]];
      }
      cells.push({ scenario, device, runs: runs.length, medians, ranges });
    }
  return { cells };
}

export function homeRunEvidence(lhr) {
  return {
    ...auditEvidence(lhr),
    lcpElement: lhr.audits?.["largest-contentful-paint-element"]?.details ?? null,
    lcpBreakdown: lhr.audits?.["lcp-breakdown-insight"]?.details ?? null,
    lcpDiscovery: lhr.audits?.["lcp-discovery-insight"]?.details ?? null,
  };
}

export function homeSettingsEvidence(lhr, device) {
  try {
    return { status: "MATCH", ...assertLighthouseSettings(lhr, device) };
  } catch (error) {
    if (
      !Number.isFinite(lhr.environment?.benchmarkIndex) ||
      lhr.environment.benchmarkIndex <= 0 ||
      !error.message.startsWith("benchmarkIndex outside perf-research reference ±25%:")
    )
      throw error;
    return {
      status: "CALIBRATION_DRIFT",
      error: error.message,
      benchmarkIndex: lhr.environment.benchmarkIndex,
    };
  }
}

export function assertFinalEvidence(vi, performance) {
  assert.equal(vi.status, "MATCH", "Final VI gate must MATCH");
  assert.equal(vi.comparisonStatus, "MATCH", "Final VI comparison must MATCH");
  const calibration = performance.calibration;
  assert(
    Array.isArray(calibration) && calibration.length === 6,
    "Missing final calibration evidence",
  );
  assert.deepEqual(
    calibration.map((r) => `${r.device}:${r.run}`).sort(),
    ["desktop:1", "desktop:2", "desktop:3", "mobile:1", "mobile:2", "mobile:3"],
    "Six unique calibration runs required",
  );
  assert(
    calibration.every((r) => r.status === "MATCH"),
    "Final calibration must MATCH; CALIBRATION_DRIFT is not accepted",
  );
}

async function treeHashes(dir, prefix = "") {
  const entries = {};
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (entry.name === "node_modules") continue;
    const name = prefix + entry.name,
      path = join(dir, entry.name);
    if (entry.isDirectory()) Object.assign(entries, await treeHashes(path, name + "/"));
    else if (entry.isFile()) entries[name] = hash(await readFile(path));
    else throw new Error("Unexpected package symlink " + path);
  }
  return entries;
}

const identities = (manifest) =>
  Object.fromEntries(
    manifest.cases
      .flatMap((c) => c.requests ?? [])
      .map((r) => r.url)
      .filter((url) => url.startsWith(manifest.baseUrl + "/assets/") && /\.(?:js|css)$/.test(url))
      .map((url) => [url, new URL(url).pathname]),
  );

async function compareVi(receipt, outDir) {
  const before = await json(join(receipt.frozen, "manifest.json")),
    after = await json(join(receipt.capture, "manifest.json"));
  const replacements = identities(before),
    candidateReplacements = identities(after);
  const options = {
    replacements,
    candidateReplacements,
    approvedPr3: true,
    pr3Published: true,
    baselineErrorsDir: receipt.errorControl,
    ...(receipt.homepageContract ? { homepageContract: await json(receipt.homepageContract) } : {}),
  };
  const result = await compareCaptures(
    receipt.frozen,
    receipt.capture,
    join(outDir, "vi-comparison"),
    options,
  );
  const pin = await json(
    new URL("../tests/fixtures/i18n-translations/vi-baseline.json", import.meta.url),
  );
  for (const c of result.cases) {
    assert(
      c.differences.every((d) => ["head", "clientHead"].includes(d)),
      "Non-transport VI regression: " + c.key + ": " + c.differences,
    );
    for (const field of ["head", "clientHead"]) {
      const a = before.cases.find((x) => x.key === c.key),
        b = after.cases.find((x) => x.key === c.key);
      if (!a.files[field] && !b.files[field]) continue;
      const oldHtml = await readFile(join(receipt.frozen, a.files[field]), "utf8");
      const newHtml = withoutPublication(
        await readFile(join(receipt.capture, b.files[field]), "utf8"),
        {
          origin: pin.origin,
          path: c.path,
          published: true,
          eligible: pin.eligiblePaths.includes(c.path),
        },
      );
      assert.deepEqual(
        headParts(newHtml, candidateReplacements, true).nodes,
        headParts(oldHtml, replacements, true).nodes,
        "Semantic head regression: " + c.key,
      );
    }
  }
  let ledgerStatus = "MATCH",
    ledgerResult = null,
    ledgerError = null;
  try {
    ledgerResult = await compareCaptures(
      receipt.frozen,
      receipt.capture,
      join(outDir, "vi-ledger-comparison"),
      {
        ...options,
        transportDeclaration: await json(join(root, "docs/i18n-transport-assets.json")),
      },
    );
    ledgerStatus = ledgerResult.status;
  } catch (error) {
    assert.match(error.message, /Transport producer source differs/, "Unexpected ledger rejection");
    ledgerStatus = "NEEDS_APPROVAL";
    ledgerError = error.message;
  }
  const summary = {
    status: ledgerStatus,
    comparisonStatus: ledgerResult?.status ?? result.status,
    strictComparisonStatus: result.status,
    cases: result.cases.length,
    changedPixels: result.cases.reduce((n, c) => n + c.changedPixels, 0),
    differences: result.cases
      .filter((c) => c.differences.length)
      .map((c) => ({ key: c.key, differences: c.differences })),
    ledgerError,
  };
  await save(join(outDir, "vi-result.json"), summary);
  console.log("HERO_VI_BASELINE", JSON.stringify(summary));
  return summary;
}

async function homeLighthouse(baseUrl, input, outDir, scenario = "legacy") {
  const { default: lighthouse } = await import("lighthouse");
  const { launch } = await import("chrome-launcher");
  const { default: desktopConfig } = await import("lighthouse/core/config/desktop-config.js");
  const { saveAssets } = await import("lighthouse/core/lib/asset-saver.js");
  const fonts = await loadFontFixture(input.fontManifest),
    reports = [];
  if (input.hashes?.fonts)
    assert.equal(fonts.sha256, input.hashes.fonts, "Frozen font input changed");
  let frameArchive;
  if (input.fontSupplement) {
    frameArchive = await loadFontFixture(input.fontSupplement);
    if (input.hashes?.fontSupplement)
      assert.equal(frameArchive.sha256, input.hashes.fontSupplement, "Frame font archive changed");
    fonts.frameResources = frameFontResources(fonts.resources, frameArchive.resources);
  }
  await mkdir(outDir);
  for (const device of ["mobile", "desktop"])
    for (const runNumber of [1, 2, 3]) {
      const prefix = join(outDir, device + "-" + runNumber),
        violations = [],
        replayed = [],
        frameFonts = [],
        fontOwners = [];
      const chrome = await launch({
        chromePath: input.chrome,
        chromeFlags: ["--headless", "--no-sandbox", "--disable-dev-shm-usage", "--lang=vi-VN"],
      });
      let browser;
      try {
        browser = await chromium.connectOverCDP(`http://127.0.0.1:${chrome.port}`);
        await browser.contexts()[0].route("**/*", async (route) => {
          const request = route.request(),
            url = request.url();
          let owner = {};
          if (["fonts.googleapis.com", "fonts.gstatic.com"].includes(new URL(url).hostname))
            try {
              const frame = request.frame();
              owner = { frameUrl: frame.url(), parentUrl: frame.parentFrame()?.url() };
            } catch {}
          const resource = fontReplayResource(fonts, url, owner, baseUrl);
          if (resource) {
            replayed.push(url);
            if (fonts.frameResources?.has(url)) frameFonts.push({ url, ...owner });
            return route.fulfill({
              status: 200,
              contentType: resource.contentType,
              body: resource.body,
              headers: { "access-control-allow-origin": "*", "cache-control": "no-store" },
            });
          }
          if (["fonts.googleapis.com", "fonts.gstatic.com"].includes(new URL(url).hostname)) {
            violations.push(url);
            fontOwners.push({ url, ...owner });
            return route.abort();
          }
          return route.continue();
        });
        console.log("HERO_LIGHTHOUSE_START", device, runNumber);
        const result = await lighthouse(
          baseUrl + "/",
          {
            port: chrome.port,
            output: ["json", "html"],
            logLevel: "error",
            maxWaitForLoad: 60000,
            maxWaitForFcp: 30000,
          },
          device === "desktop" ? desktopConfig : undefined,
        );
        await writeFile(prefix + ".json", JSON.stringify(result.lhr, null, 2));
        await save(prefix + "-run.json", {
          path: "/",
          scenario,
          device,
          run: runNumber,
          lhr: result.lhr,
        });
        await writeFile(prefix + ".html", result.report[1]);
        await saveAssets(result.artifacts, result.lhr.audits, prefix);
        const evidence = homeRunEvidence(result.lhr);
        await save(prefix + "-evidence.json", {
          ...evidence,
          replayedFonts: replayed,
          fontViolations: violations,
          replayedFrameFonts: frameFonts,
          fontViolationOwners: fontOwners,
          frameFontArchiveSha256: frameArchive?.sha256 ?? null,
          settingsValidation: homeSettingsEvidence(result.lhr, device),
        });
        assert.equal(result.lhr.lighthouseVersion, "13.6.0");
        assert(!result.lhr.runtimeError, JSON.stringify(result.lhr.runtimeError));
        assert.equal(violations.length, 0, "Unpinned font request");
        assert(replayed.length, "Fonts were not replayed");
        reports.push({ path: "/", scenario, device, run: runNumber, lhr: result.lhr });
      } finally {
        await browser?.close();
        await chrome.kill();
      }
    }
  const summary = {
    ...summarizeHomeRuns(reports),
    calibration: reports.map((r) => ({
      device: r.device,
      run: r.run,
      ...homeSettingsEvidence(r.lhr, r.device),
    })),
  };
  await save(join(outDir, "summary.json"), summary);
  return summary;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: Object.fromEntries(
      [
        "source-root",
        "out",
        "chrome",
        "frozen",
        "error-control",
        "seed-input",
        "baseline",
        "candidate",
        "font-supplement",
      ].map((k) => [k, { type: "string" }]),
    ),
  });
  const mode = positionals[0],
    outDir = resolve(values.out ?? "hero-evidence");
  if (mode === "performance") {
    assert(values.candidate, "--candidate required");
    assert(values.out, "--out required");
    const candidate = resolve(values.candidate),
      bytes = await readFile(join(candidate, "receipt.json")),
      receipt = JSON.parse(bytes);
    await validateEvidenceInputs(receipt);
    const current = {
      seed: hash(await readFile(receipt.seedInput)),
      frozenManifest: hash(await readFile(join(receipt.frozen, "manifest.json"))),
      errorManifest: hash(await readFile(join(receipt.errorControl, "manifest.json"))),
      fonts: (await loadFontFixture(receipt.fontManifest)).sha256,
      chrome: hash(await readFile(receipt.chrome)),
      comparator: hash(await readFile(join(root, "scripts/i18n-visual.mjs"))),
      helper: hash(await readFile(join(root, "tests/e2e/helpers/hero-artifact.mjs"))),
    };
    if (receipt.fontSupplement)
      current.fontSupplement = (await loadFontFixture(receipt.fontSupplement)).sha256;
    if (values["font-supplement"])
      assert.equal(
        resolve(values["font-supplement"]),
        receipt.fontSupplement,
        "Retained font archive differs",
      );
    for (const [key, value] of Object.entries(current))
      assert.equal(value, receipt.hashes[key], "Retained input changed: " + key);
    assert.deepEqual(await treeHashes(receipt.artifactDir), receipt.hashes.package);
    await mkdir(outDir);
    await save(join(outDir, "receipt.json"), {
      candidate,
      retainedReceiptSha256: hash(bytes),
      sourceSha: receipt.sourceSha,
      driverSourceSha: git(root, "rev-parse", "HEAD"),
      driverSha256: hash(await readFile(new URL(import.meta.url))),
      inputs: current,
      viStatus: "NOT_RUN; see retained candidate and baseline report",
    });
    Object.assign(process.env, await ensureTestDatabase());
    const server = await startHeroArtifact({
      artifactDir: receipt.artifactDir,
      clock: new Date(receipt.clock),
      seedInput: receipt.seedInput,
      scenario: "legacy",
      dependencyRoot: join(receipt.sourceRoot, "backend/node_modules"),
    });
    try {
      await validateEvidenceInputs({ ...receipt, baseUrl: server.baseUrl, db: server.database });
      const performance = await homeLighthouse(server.baseUrl, receipt, join(outDir, "lighthouse"));
      await save(join(outDir, "result.json"), {
        status: "HERO_HOME_PERFORMANCE_CAPTURED",
        performance,
      });
      console.log("HERO_HOME_PERFORMANCE_CAPTURED", JSON.stringify(performance));
    } finally {
      await server.close();
    }
    return;
  }
  if (mode === "compare-vi") {
    assert(values.candidate, "--candidate required");
    await mkdir(outDir, { recursive: true });
    const vi = await compareVi(await json(join(resolve(values.candidate), "receipt.json")), outDir);
    assert.equal(vi.status, "MATCH", "VI transport approval required");
    assert.equal(vi.comparisonStatus, "MATCH", "Complete VI comparison must MATCH");
    console.log("VI_PIXEL_DOM_GATE MATCH");
    return;
  }
  assert(["baseline", "final"].includes(mode), "Expected baseline, final or compare-vi");
  for (const key of ["source-root", "out", "chrome", "frozen", "error-control", "seed-input"])
    assert(values[key], "Missing --" + key);
  const baseSha =
    mode === "baseline"
      ? (process.env.HERO_BASE_SHA ?? "721a6ec430e803eb6bdb84066440d3840191599e")
      : git(resolve(values["source-root"]), "rev-parse", "HEAD");
  if (mode === "final") assert(values.baseline, "--baseline required");
  if (mode === "final")
    assert.equal(
      git(resolve(values["source-root"]), "status", "--porcelain"),
      "",
      "Final caller source must be clean",
    );
  await mkdir(outDir);
  const sourceRoot = join(outDir, "source");
  await run("git", ["worktree", "add", "--detach", sourceRoot, baseSha], {
    cwd: resolve(values["source-root"]),
  });
  await run("npm", ["ci", "--no-audit", "--no-fund"], { cwd: sourceRoot });
  await run(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import {buildRelease} from ${JSON.stringify(pathToFileURL(join(sourceRoot, "scripts/build.mjs")).href)}; console.log('HERO_PACKAGE',JSON.stringify(await buildRelease({outputDir:${JSON.stringify(join(outDir, "package"))}})));`,
    ],
    { cwd: sourceRoot },
  );
  const artifactDir = join(outDir, "package", "local-" + baseSha);
  const input = {
    sourceRoot,
    artifactDir,
    frozen: resolve(values.frozen),
    errorControl: resolve(values["error-control"]),
    seedInput: resolve(values["seed-input"]),
    chrome: resolve(values.chrome),
    fontManifest: join(resolve(values.frozen), "manifest.json"),
    ...(values["font-supplement"] ? { fontSupplement: resolve(values["font-supplement"]) } : {}),
  };
  await validateEvidenceInputs(input);
  const chromeVersion = execFileSync(input.chrome, ["--version"], { encoding: "utf8" }).trim();
  assert(
    chromeVersion.endsWith("156.0.8078.4"),
    "Pinned Chrome 156.0.8078.4 required: " + chromeVersion,
  );
  const fixture = await createFixtureManifest({
    artifactDir,
    sourceRoot,
    seedInput: input.seedInput,
    approvedPr3: true,
  });
  await save(join(outDir, "fixture.json"), fixture);
  const receipt = {
    ...input,
    sourceSha: baseSha,
    driverSourceSha: git(root, "rev-parse", "HEAD"),
    clock: "2026-11-29T12:00:00.000Z",
    chromeVersion,
    nodeVersion: process.version,
    lighthouseVersion: "13.6.0",
    capture: join(outDir, "vi-capture"),
    fixture,
    hashes: {
      package: await treeHashes(artifactDir),
      archive: hash(await readFile(artifactDir + ".tgz")),
      seed: hash(await readFile(input.seedInput)),
      frozenManifest: hash(await readFile(join(input.frozen, "manifest.json"))),
      errorManifest: hash(await readFile(join(input.errorControl, "manifest.json"))),
      fonts: (await loadFontFixture(input.fontManifest)).sha256,
      chrome: hash(await readFile(input.chrome)),
      harness: hash(await readFile(new URL(import.meta.url))),
      helper: hash(await readFile(join(root, "tests/e2e/helpers/hero-artifact.mjs"))),
      comparator: hash(await readFile(join(root, "scripts/i18n-visual.mjs"))),
      ...(input.fontSupplement
        ? { fontSupplement: (await loadFontFixture(input.fontSupplement)).sha256 }
        : {}),
    },
  };
  await save(join(outDir, "receipt.json"), receipt);
  if (mode === "final") {
    const prior = await json(join(resolve(values.baseline), "receipt.json"));
    for (const key of ["seed", "frozenManifest", "errorManifest", "fonts", "chrome", "comparator"])
      assert.equal(receipt.hashes[key], prior.hashes[key], "Baseline input changed: " + key);
  }
  Object.assign(process.env, await ensureTestDatabase());
  const server = await startHeroArtifact({
    artifactDir,
    clock: new Date(receipt.clock),
    seedInput: input.seedInput,
    scenario: "legacy",
    dependencyRoot: join(sourceRoot, "backend/node_modules"),
  });
  try {
    await validateEvidenceInputs({ ...input, baseUrl: server.baseUrl, db: server.database });
    await capture({
      baseUrl: server.baseUrl,
      outDir: receipt.capture,
      sourceRoot,
      fixtureManifest: join(outDir, "fixture.json"),
      fontManifest: input.fontManifest,
      approvedPr3: true,
    });
    let vi;
    try {
      vi = await compareVi(receipt, outDir);
    } catch (error) {
      if (mode !== "final") throw error;
      vi = { status: "FAIL", comparisonStatus: "FAIL", error: error.stack };
      await save(join(outDir, "vi-result.json"), vi);
      console.error("HERO_VI_FAILURE", error.stack);
    }
    const performance = await homeLighthouse(server.baseUrl, receipt, join(outDir, "lighthouse"));
    if (mode === "final") {
      await server.close();
      const bundle = await captureFinalEvidence({
        receipt,
        outDir,
        baselineRoot: resolve(values.baseline),
        legacyPerformance: performance,
        vi,
        homeLighthouse,
      });
      assert.deepEqual(
        await treeHashes(artifactDir),
        receipt.hashes.package,
        "Package changed during capture",
      );
      assert.equal(
        hash(await readFile(artifactDir + ".tgz")),
        receipt.hashes.archive,
        "Archive changed during capture",
      );
      assert.equal(
        git(sourceRoot, "status", "--porcelain"),
        "",
        "Producer source changed during capture",
      );
      await save(join(outDir, "result.json"), {
        status: vi.status === "NEEDS_APPROVAL" ? "NEEDS_APPROVAL" : "FAIL",
        vi,
        performance,
        bundle: join(outDir, "final-bundle.json"),
      });
      await verifyFinalFiles(bundle);
      assertFinalEvidence(vi, performance);
      assertFinalBundle(bundle);
    }
    await save(join(outDir, "result.json"), {
      status: mode === "baseline" ? "HERO_BASELINE_CAPTURED" : "HERO_FINAL_CAPTURED",
      vi,
      performance,
    });
    console.log(
      mode === "baseline" ? "HERO_BASELINE_CAPTURED" : "HERO_FINAL_CAPTURED",
      JSON.stringify(performance),
    );
  } finally {
    await server.close();
  }
}

if (isMain(import.meta.url))
  main().catch((error) => {
    console.error(error.stack);
    process.exitCode = 1;
  });
