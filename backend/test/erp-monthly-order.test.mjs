import test from "node:test";
import assert from "node:assert/strict";
import context from "../dist/erp/read/context.js";
import { readMonthly } from "../dist/erp/read/reports.js";

test("monthly product reports order distinct public keys once across sparse months", async (t) => {
  t.mock.method(context, "readScope", () => ({ generation: "42" }));
  const keys = new Map();
  const rows = [];
  const expected = [];
  for (let i = 0; i < 501; i++) {
    const entityKey = String(18446744073709551614n - BigInt(i));
    const key = String((i * 97) % 501).padStart(36, "0");
    keys.set(entityKey, key);
    for (let m = 12; m >= 1; m--) {
      if ((i + m) % 5 === 0) continue;
      const month = "2025-" + String(m).padStart(2, "0") + "-01";
      const amount = "1234567890123456.12345678";
      const qty = "25.1234";
      rows.push({ entityKey, month, amount, qty });
      expected.push({ key, month, amount, qty });
    }
  }
  expected.sort((a, b) => a.month.localeCompare(b.month) || a.key.localeCompare(b.key));
  const batches = [];
  const connection = {
    async execute(sql, args) {
      if (sql.includes("FROM erp_product_month")) return [rows];
      const ids = JSON.parse(args[0]);
      batches.push(ids.length);
      return [ids.map((internalId) => ({ internalId, publicId: keys.get(internalId) }))];
    },
  };
  let comparisons = 0;
  const compare = String.prototype.localeCompare;
  const spy = t.mock.method(String.prototype, "localeCompare", function (other) {
    comparisons++;
    return compare.call(this, other);
  });
  const result = await readMonthly(connection, {
    basis: "product",
    from: "2025-01-01",
    to: "2026-01-01",
  });
  spy.mock.restore();
  assert.deepEqual(result, expected);
  assert.deepEqual(batches, [500, 1]);
  assert.ok(comparisons < 12 * keys.size, "sorting repeated across months: " + comparisons);
});
