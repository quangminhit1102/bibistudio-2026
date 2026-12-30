import test from "node:test";
import assert from "node:assert/strict";
import { saleDelta } from "../dist/erp/stock-floor.js";
test("stock is capped, decreased sales cancel unfulfilled units first, void returns issued only", () => {
  assert.deepEqual(saleDelta(3n, 0n, 5n, 0n), { delta: -3n, shortage: 2n });
  assert.deepEqual(saleDelta(0n, 0n, 5n, 0n), { delta: 0n, shortage: 5n });
  assert.deepEqual(saleDelta(7n, 5n, 4n, 3n), { delta: 0n, shortage: 1n });
  assert.deepEqual(saleDelta(7n, 5n, 2n, 3n), { delta: 1n, shortage: 0n });
  assert.deepEqual(saleDelta(7n, 5n, 0n, 3n), { delta: 3n, shortage: 0n });
  assert.deepEqual(saleDelta(7n, 5n, 6n, 3n), { delta: -1n, shortage: 2n });
});
