import test from "node:test";
import assert from "node:assert/strict";
import { checkLifecycle } from "../dist/erp/customers/lifecycle.js";
test("draft allows deactivation but still protects VAT changes and deletion", async () => {
  const profile = { id: "customer", revision: 2, state: "active", vat: true, source: "erp_native" };
  const base = { id: profile.id, expectedRevision: 2 };
  const db = {
    execute: async (sql) => {
      assert.match(sql, /sales_order_versions/);
      return [[{ present: 1 }]];
    },
  };
  assert.deepEqual(await checkLifecycle(db, base.id, { ...base, action: "deactivate" }, profile), {
    state: "inactive",
    blockers: [],
  });
  assert.deepEqual(
    (
      await checkLifecycle(
        db,
        base.id,
        { ...base, action: "update", changes: { vat: false } },
        profile,
      )
    ).blockers,
    ["CUSTOMER_DRAFT"],
  );
  assert.ok(
    (
      await checkLifecycle(
        db,
        base.id,
        { ...base, action: "delete" },
        { ...profile, state: "inactive" },
      )
    ).blockers.includes("CUSTOMER_DRAFT"),
  );
  await assert.rejects(
    checkLifecycle(db, base.id, { ...base, expectedRevision: 1, action: "deactivate" }, profile),
    { code: "CUSTOMER_REVISION" },
  );
});
