import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import * as evidence from "./erp-p1-load-evidence.mjs";

test("SLO percentiles distinguish measurements on either side of the gate", () => {
  const sample = (early, late) => {
    const values = evidence.exactSamples();
    for (let i = 0; i < 100; i++) values.add(i < 95 ? early : late);
    return values.summary();
  };
  assert.equal(sample(199.9, 220).p95, 199.9);
  assert.equal(sample(199.9, 220).p99, 220);
  const site = (baseline, workload) =>
    evidence.loadGates({
      operations: { website: sample(workload, 200), websiteBaseline: sample(baseline, 200) },
    }).website;
  assert.equal(site(90, 99.09), false);
  assert.equal(site(93, 102.207), true);
});

test("load seed preserves skew and refuses shared targets", async () => {
  const { describeSeed } = await import("./erp-p1-load.mjs");
  const small = describeSeed(10, 1, 20261213);
  assert.equal(small.orders, 3890);
  assert.equal(small.lines, 42160);
  assert.equal(small.skus, 670);
  assert.equal(small.customers, 290);
  assert.equal(small.hotCustomerOrders, 1945);
  assert.equal(small.hotSkuLines, 8432);
  assert.equal(describeSeed(100, 5, 20261213).lineVersions, 6324000);
  assert.equal(describeSeed(10, 1, 20261213).seedHash, small.seedHash);
  assert.notEqual(describeSeed(10, 1, 20261214).seedHash, small.seedHash);
  assert.throws(
    () =>
      execFileSync(process.execPath, ["scripts/erp-p1-load.mjs", "--verify-harness"], {
        env: { ...process.env, BIBI_TEST_DB_HOST: "db.example.test" },
        stdio: "pipe",
      }),
    /test database|loopback/i,
  );
});

test("tiny harness exercises the workload and checks isolation and committed aggregates", () => {
  const output = execFileSync(process.execPath, ["scripts/erp-p1-load.mjs", "--verify-harness"], {
    encoding: "utf8",
  });
  assert.match(output, /ERP_LOAD_HARNESS_OK/);
  const receipt = JSON.parse(output.trim().split("\n").at(-1));
  assert.equal(receipt.mismatches, 0);
  assert.equal(receipt.maxConcurrentImportWriters, 1);
  assert.equal(receipt.maxConcurrentExports, 1);
  assert.equal(receipt.maxConcurrentJobs, 1);
  assert.equal(receipt.gates.hostCapacity, "blocked");
  assert.equal(
    receipt.poolLimits.interactive + receipt.poolLimits.jobs + receipt.poolLimits.collector,
    7,
  );
  assert.deepEqual(receipt.poolLimits.interactiveCaps, { read: 4, write: 2 });
  assert.equal(receipt.resource.before.fixtureConnections, 1);
  assert.ok(receipt.resource.after.fixtureConnections <= 7);
  assert.ok(receipt.db.admission.total <= 5);
  assert.ok(receipt.db.admission.read <= 4);
  assert.ok(receipt.db.admission.write <= 2);
  assert.equal(receipt.exportWorker.pageLimit, 500);
  assert.equal(receipt.exportWorker.count, 600);
  assert.equal(receipt.exportWorker.pages.count, 2);
  assert.equal(receipt.exportWorker.pages.maxRows, 500);
  assert.ok(receipt.exportWorker.peakRssBytes > 0);
  assert.ok(receipt.exportWorker.actualMs > 0);
  assert.ok(receipt.exportWorker.databaseWork.queries > 0);
  assert.equal(receipt.queriesPerRequest.export.max, receipt.exportWorker.databaseWork.queries);
  for (const phase of [
    "interactiveAcquire",
    "readAdmission",
    "writeAdmission",
    "jobsAcquire",
    "lockAcquire",
    "transaction",
    "websiteAdmissionWorkload",
    "websiteBaselineAdmissionBaseline",
  ])
    assert.ok(receipt.db.metrics[phase].count > 0, phase);
  for (const op of [
    "search",
    "price",
    "history",
    "monthly",
    "confirm",
    "writeTx",
    "export",
    "website",
  ]) {
    assert.ok(receipt.operations[op].count > 0, op);
  }
  for (const op of ["search", "price", "history", "monthly", "website", "confirm"])
    assert.ok(receipt.db.metrics[op + "SqlWorkload"].count > 0, op);
});

test("interactive reads and confirms reserve capacity for each other", async () => {
  const { interactiveAdmission } = await import("./erp-p1-load-runtime.mjs");
  for (const [kind, limit, other] of [
    ["read", 4, "write"],
    ["write", 2, "read"],
  ]) {
    const admit = interactiveAdmission();
    const entered = [];
    let release;
    const hold = new Promise((resolve) => (release = resolve));
    const saturated = Array.from({ length: limit + 1 }, (_, i) =>
      admit(kind, async () => {
        entered.push(i);
        await hold;
      }),
    );
    try {
      await admit(other, async () => {
        assert.equal(entered.length, limit);
      });
    } finally {
      release();
      await Promise.all(saturated);
    }
    assert.deepEqual(
      entered,
      Array.from({ length: limit + 1 }, (_, i) => i),
    );
  }
});
