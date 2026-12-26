import test from "node:test";
import assert from "node:assert/strict";
import context from "../dist/erp/read/context.js";
import { readMonthly } from "../dist/erp/read/reports.js";

test("monthly product reports order distinct public keys once across sparse months", async (t) => {
  t.mock.method(context, "readScope", () => ({
    generation: "42",
    pool: {},
    principal: { id: "user" },
  }));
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

test("concurrent reports share only identical authorized snapshots and never share mutable results", async (t) => {
  const scope = {
    pool: {},
    generation: "1",
    publication: null,
    revision: "7",
    principal: { id: "user" },
  };
  let reads = 0;
  const guard = t.mock.method(context, "readScope", () => ({ ...scope }));
  const fetch = () =>
    readMonthly(
      {
        async execute() {
          reads++;
          return [[{ entityKey: "A", month: "2025-01-01", amount: "10", qty: null }]];
        },
      },
      { basis: "customer", from: "2025-01-01", to: "2025-02-01" },
    );
  const [a, b] = await Promise.all([fetch(), fetch()]);
  assert.equal(reads, 1);
  a[0].amount = "0";
  assert.equal(b[0].amount, "10");
  for (const change of [
    { revision: "8" },
    { generation: "2" },
    { publication: "1" },
    { principal: { id: "other" } },
    { pool: {} },
  ]) {
    const before = reads;
    const first = fetch();
    Object.assign(scope, change);
    await Promise.all([first, fetch()]);
    assert.equal(reads, before + 2);
  }
  assert.equal(guard.mock.callCount(), 12);
});
