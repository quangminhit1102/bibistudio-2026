import assert from "node:assert/strict";
import test from "node:test";

test("telemetry redacts customer and price values", async (t) => {
  const { recordErpQuery } = await import("../dist/erp/telemetry.js");
  const log = t.mock.method(console, "info", () => {});
  recordErpQuery({
    fingerprint: "SELECT 'Synthetic Customer', 142386.59 /* Synthetic Customer */",
    durationMs: 4,
    rows: 1,
    requestId: "Synthetic Customer",
  });
  assert.equal(log.mock.callCount(), 1);
  const serialized = JSON.stringify(log.mock.calls[0].arguments);
  assert.equal(serialized.includes("Synthetic Customer"), false);
  assert.equal(serialized.includes("142386.59"), false);
  assert.match(serialized, /durationMs/);
});
