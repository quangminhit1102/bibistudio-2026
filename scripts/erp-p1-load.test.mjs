import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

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
  assert.equal(receipt.gates.hostCapacity, "blocked");
  assert.equal(
    receipt.poolLimits.main +
      receipt.poolLimits.writer +
      receipt.poolLimits.export +
      receipt.poolLimits.import +
      receipt.poolLimits.collector,
    7,
  );
  assert.equal(receipt.poolLimits.writer, 2);
  assert.equal(receipt.exportWorker.pageLimit, 500);
  assert.equal(receipt.exportWorker.count, 600);
  assert.equal(receipt.exportWorker.pages.count, 2);
  assert.equal(receipt.exportWorker.pages.maxRows, 500);
  assert.ok(receipt.exportWorker.peakRssBytes > 0);
  assert.ok(receipt.exportWorker.actualMs > 0);
  for (const phase of [
    "readAcquire",
    "writeAcquire",
    "importAcquire",
    "lockAcquire",
    "transaction",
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
});
