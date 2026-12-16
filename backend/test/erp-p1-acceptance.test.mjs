import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateP1LoadReceipts as validate } from "../../scripts/erp-p1-acceptance.mjs";
import { withErpP1RunLock } from "../../scripts/erp-p1-run-lock.mjs";
import { describeSeed } from "../../scripts/erp-p1-load-evidence.mjs";

test("capacity evidence requires four distinct profiles from the candidate, with no overlaps", () => {
  const revision = "a".repeat(40);
  const runtimeSha256 = "e".repeat(64);
  const validateP1LoadReceipts = (receipts, commit) => validate(receipts, commit, runtimeSha256);
  const profile = (version, years, start, overrides = {}) => ({
    sha256: "b".repeat(64),
    value: {
      resource: { before: { version }, backup: { status: "measured", bytes: 100 } },
      seed: describeSeed(years === 1 ? 10 : 100, years, 20261213),
      requestedSeconds: 1800,
      actualSeconds: 1800,
      operations: Object.fromEntries(
        "search price history monthly confirm writeTx website websiteBaseline"
          .split(" ")
          .map((op) => [op, { count: 100, p95: 100, p99: 105 }]),
      ),
      mismatches: 0,
      baselineOperations: { confirm: { count: 5 } },
      writeChecks: 105,
      errors: {},
      maxConcurrentJobs: 1,
      maxConcurrentImportWriters: 1,
      maxConcurrentExports: 1,
      importChunks: 1,
      exported: years === 1 ? 42160 : 421600,
      exportTargetMs: 1000,
      exportProcessPeakBytes: 1024,
      exportWorker: {
        count: years === 1 ? 42160 : 421600,
        targetMs: 980,
        actualMs: 1300,
        wallMs: 1320,
        peakRssBytes: 1024,
      },
      measurement: {
        revision,
        runtimeSha256,
        startedAt: new Date(start).toISOString(),
        finishedAt: new Date(start + 1800000).toISOString(),
      },
      gates: Object.fromEntries(
        "duration search price history monthly confirm writeTx website export aggregates errors jobs backupEvidence"
          .split(" ")
          .map((gate) => [gate, overrides[gate] ?? true]),
      ),
    },
  });
  const [a, b, c, d] = [
    profile("10.11-MariaDB", 1, 0),
    profile("10.11-MariaDB", 5, 1800000),
    profile("8.4", 1, 3600000),
    profile("8.4", 5, 5400000),
  ];
  assert.equal(validateP1LoadReceipts([d, a, c, b], revision).status, "passed");
  assert.equal(validateP1LoadReceipts([a, b, c], revision).status, "blocked");
  const mismatched = structuredClone(d);
  mismatched.value.mismatches = 1;
  assert.equal(validateP1LoadReceipts([a, b, c, mismatched], revision).status, "failed");
  const regression = structuredClone(d);
  regression.value.operations.website = { count: 100, p95: 200, p99: 200 };
  assert.equal(validateP1LoadReceipts([a, b, c, regression], revision).status, "failed");
  for (const corrupt of [
    (load) => (load.exportWorker.count -= 1),
    (load) => (load.exportWorker.peakRssBytes = 256 * 1024 ** 2),
    (load) => (load.exportWorker.targetMs = 45000),
    (load) => (load.exportWorker.wallMs += 500),
    (load) => {
      load.exportWorker.wallMs = 1;
      load.exportTargetMs = load.exportWorker.targetMs;
    },
    (load) => {
      load.exportWorker.count = load.exported = 42160;
    },
    (load) => (load.writeChecks = 100),
  ]) {
    const inconsistent = structuredClone(d);
    corrupt(inconsistent.value);
    assert.equal(validateP1LoadReceipts([a, b, c, inconsistent], revision).status, "failed");
  }
  const underseeded = structuredClone(d);
  underseeded.value.seed.lines = 1;
  assert.throws(() => validateP1LoadReceipts([a, b, c, underseeded], revision), /capacity seed/);
  assert.equal(
    validateP1LoadReceipts([a, b, c, profile("8.4", 5, 5400000, { website: false })], revision)
      .status,
    "failed",
  );
  assert.throws(() => validateP1LoadReceipts([a, a], revision), /Duplicate/);
  assert.throws(
    () => validateP1LoadReceipts([a, profile("8.4", 1, 1799999)], revision),
    /Overlapping/,
  );
  assert.throws(() => validateP1LoadReceipts([a], "d".repeat(40)), /candidate revision/);
  const staleRuntime = structuredClone(a);
  staleRuntime.value.measurement.runtimeSha256 = "f".repeat(64);
  assert.throws(() => validateP1LoadReceipts([staleRuntime], revision), /candidate runtime/);
  const old = structuredClone(a);
  delete old.value.measurement;
  assert.throws(() => validateP1LoadReceipts([old], revision), /candidate revision/);
});

test("P1 acceptance refuses production mode and shared DB targets before writing a receipt", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bibi-erp-acceptance-guard-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const output = join(dir, "receipt.json");
  const script = fileURLToPath(new URL("../../scripts/erp-p1-acceptance.mjs", import.meta.url));
  for (const overrides of [
    { NODE_ENV: "production", BIBI_TEST_DB_HOST: "127.0.0.1" },
    { NODE_ENV: "test", BIBI_TEST_DB_HOST: "shared-db.example.invalid" },
  ]) {
    const run = spawnSync(process.execPath, [script, "--output", output], {
      env: { ...process.env, ...overrides },
      encoding: "utf8",
    });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /ERP_P1_ACCEPTANCE_FAILED/);
    await assert.rejects(stat(output), { code: "ENOENT" });
  }
});

test(
  "P1 rollback floor isolates legacy and preserves post-upgrade ERP data and receipts",
  { timeout: 300_000, skip: process.env.BIBI_REQUIRE_ERP_P1_ACCEPTANCE !== "1" },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "bibi-erp-acceptance-test-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const output = join(dir, "receipt.json");
    const { runP1Acceptance } = await import("../../scripts/erp-p1-acceptance.mjs");
    await withErpP1RunLock(async () => {
      await assert.rejects(runP1Acceptance({ output }), { code: "ERP_P1_RUN_BUSY" });
      const { runErpLoad } = await import("../../scripts/erp-p1-load.mjs");
      await assert.rejects(
        runErpLoad({ scale: 10, years: 1, seconds: 1800, seed: 20261213, output }),
        { code: "ERP_P1_RUN_BUSY" },
      );
      await assert.rejects(stat(output), { code: "ENOENT" });
    });
    const result = await runP1Acceptance({ output });
    const { evidence, gates } = JSON.parse(await readFile(output, "utf8"));

    assert.equal((await stat(output)).mode & 0o777, 0o600);
    assert.deepEqual(gates, result.gates);
    assert.equal(evidence.r0Before9.installedVersion, 8);
    assert.equal(evidence.candidate.installedVersion, 9);
    assert.equal(evidence.r0AfterWrite.readiness, "complete");
    assert.equal(evidence.r0Before9.httpReady, 200);
    assert.equal(evidence.r0AfterWrite.httpReady, 200);
    assert.equal(evidence.candidate.httpReady, 200);
    assert.equal(evidence.legacyErpLeakCount, 0);
    assert.equal(evidence.originalBinaryRollbackAllowed, false);
    assert.equal(evidence.restoredAllTableDigests, true);
    assert.equal(evidence.recoveryDelta.websiteAdjustments, 1);
    assert.equal(evidence.recoveryDelta.exactIdentityReplay, true);
    assert.equal(evidence.database.skuSearchEligibility, "ready");
    assert.deepEqual(evidence.transitionDeltas, ["-4", "4", "0", "-7", "7"]);
    assert.equal(evidence.aggregateMismatches, 0);
    assert.equal(evidence.originalWorkbookPublishAllowed, false);
    assert.deepEqual(evidence.pricing, {
      available: true,
      saved: true,
      replayed: true,
      staleRejected: true,
      restored: true,
      r0Status: 404,
    });
    assert.deepEqual(evidence.absentMutationRoutes, [
      "sales",
      "imports",
      "receipts",
      "adjustments",
    ]);
    assert.equal(evidence.productionChanges, 0);
    assert.equal(gates.technicalRehearsal, "passed");
    assert.equal(gates.originalWorkbook, "blocked");
    assert.equal(result.ok, false);
  },
);
