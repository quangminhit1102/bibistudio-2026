import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createErpFixture } from "./helpers/erp.mjs";
import { applyTransition, transitionPayloadHash } from "../dist/erp/transitions.js";
import { rebuildErp } from "../dist/erp/rebuild.js";
import { changePrice } from "../dist/erp/workspace.js";
import { resolvePrices } from "../dist/erp/pricing.js";

async function fixture(t) {
  const f = await createErpFixture(t);
  await f.seed("masters");
  await f.pool.query("DELETE FROM erp_stock_balances");
  const key = await f.scalar("SELECT id FROM erp_report_keys");
  const next = {
    customerId: f.ids.customer,
    expectedCustomerRevision: 1,
    occurredAt: "2026-11-04T00:00:00Z",
    visible: true,
    status: "confirmed",
    lines: [
      { salesItemId: "1", qty: "10", unitPrice: "19", stockPolicy: "mapped", reportKeyId: key },
    ],
  };
  const run = (r, n = next) =>
    applyTransition(f, f.actor, { ...r, payloadHash: transitionPayloadHash(r, n) }, n);
  const request = {
    kind: "sale",
    action: "confirm",
    key: randomUUID(),
    documentId: randomUUID(),
    expectedRevision: 0,
    reason: "rebuild",
  };
  await run({
    ...request,
    kind: "receipt",
    action: "receipt_confirm",
    key: randomUUID(),
    documentId: randomUUID(),
  });
  await run(request, { ...next, lines: [{ ...next.lines[0], qty: "4" }] });
  return { ...f, next, run, request };
}
const options = () => ({ chunkSize: 1, cancelled: () => false });

test("X survives rebuild and cannot reprice posted lines", async (t) => {
  const f = await fixture(t);
  await changePrice(f, f.actor, {
    itemId: await f.scalar("SELECT public_id FROM sales_items WHERE id=1"),
    customerId: f.ids.customer,
    price: "X",
    generation: 0,
    defaultRevision: 1,
    key: randomUUID(),
    reason: "Manual",
  });
  assert.equal((await rebuildErp(f, f.actor, options())).mismatches, 0);
  const [price] = await resolvePrices(f.pool, f.ids.customer, ["1"]);
  assert.equal(price.source, "manual");
  assert.equal(price.price, null);
  assert.equal(await f.scalar("SELECT unit_price FROM sales_line_versions LIMIT 1"), "19.0000");
});

test("rebuild concurrent tail is not lost and certification never swaps live generations", async (t) => {
  const f = await fixture(t);
  await f.pool.query("UPDATE erp_aggregate_control SET data_revision=9007199254740995");
  const acquire = f.pool.getConnection.bind(f.pool);
  let leases = 0,
    posted = false;
  f.pool.getConnection = async () => {
    if (++leases === 3) {
      f.pool.getConnection = acquire;
      await f.run(
        { ...f.request, action: "edit", key: randomUUID(), expectedRevision: 1 },
        {
          ...f.next,
          occurredAt: "2027-01-01T00:00:00Z",
          lines: [{ ...f.next.lines[0], qty: "7" }],
        },
      );
      posted = true;
    }
    return acquire();
  };
  const result = await rebuildErp(f, f.actor, options());
  assert.equal(posted, true);
  assert.equal(result.mismatches, 0);
  assert.equal(result.dataRevision, "9007199254740996");
  assert.equal(await f.scalar("SELECT active_generation_id FROM erp_aggregate_control"), "1");
  assert.equal(await f.scalar("SELECT qty FROM erp_rebuild_rows WHERE kind=0"), "3.0000");
  assert.equal(
    await f.scalar("SELECT certified_data_revision FROM erp_aggregate_generations WHERE state=2"),
    "9007199254740996",
  );
  assert.equal(
    await f.scalar(
      "SELECT customer_subtotal FROM erp_customer_month WHERE month_start='2027-01-01'",
    ),
    "133.00000000",
  );
});

test("corruption stays private, is counted, and cannot repair or certify live values", async (t) => {
  const f = await fixture(t);
  await f.pool.query("UPDATE erp_customer_month SET customer_subtotal=999");
  await f.pool.query("UPDATE erp_stock_balances SET on_hand=88");
  await f.pool.query("UPDATE erp_order_current SET visible=0");
  const result = await rebuildErp(f, f.actor, options());
  assert.equal(result.mismatches, 3);
  assert.equal(
    await f.scalar("SELECT COUNT(*) FROM erp_rebuild_runs WHERE certified_at IS NOT NULL"),
    "0",
  );
  assert.equal(await f.scalar("SELECT on_hand FROM erp_stock_balances"), "88.0000");
  assert.equal(await f.scalar("SELECT customer_subtotal FROM erp_customer_month"), "999.00000000");
  assert.equal(await f.scalar("SELECT active_generation_id FROM erp_aggregate_control"), "1");
});

test("empty rebuild is zero, cancellation never certifies, invalid or revoked actors fail closed", async (t) => {
  const f = await createErpFixture(t);
  const empty = await rebuildErp(f, f.actor, options());
  assert.equal(empty.mismatches, 0);
  assert.equal(await f.scalar("SELECT row_count FROM erp_rebuild_runs"), "0");
  await assert.rejects(rebuildErp(f, f.actor, { ...options(), cancelled: () => true }), {
    code: "REBUILD_CANCELLED",
  });
  assert.equal(
    await f.scalar("SELECT COUNT(*) FROM erp_rebuild_runs WHERE state=3 AND certified_at IS NULL"),
    "1",
  );
  await assert.rejects(rebuildErp(f, f.actor, { ...options(), chunkSize: 0 }), { status: 400 });
  await f.pool.execute("UPDATE refresh_token_sessions SET revoked_at=? WHERE id=?", [
    f.clock.now(),
    f.actor.sid,
  ]);
  await assert.rejects(rebuildErp(f, f.actor, options()), { status: 401 });
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_rebuild_runs"), "2");
});

test("shadow chunk retries twice roll back partial work without double counting", async (t) => {
  const f = await fixture(t);
  const acquire = f.pool.getConnection.bind(f.pool);
  let failures = 0;
  const patched = new WeakSet();
  f.pool.getConnection = async () => {
    const c = await acquire();
    if (!patched.has(c)) {
      patched.add(c);
      const execute = c.execute.bind(c);
      c.execute = async (sql, ...args) => {
        const result = await execute(sql, ...args);
        if (
          typeof sql === "string" &&
          sql.startsWith("INSERT INTO erp_rebuild_rows") &&
          failures < 2
        ) {
          failures++;
          throw Object.assign(new Error("injected timeout"), {
            errno: 1205,
            code: "ER_LOCK_WAIT_TIMEOUT",
          });
        }
        return result;
      };
    }
    return c;
  };
  const result = await rebuildErp(f, f.actor, options());
  assert.equal(failures, 2);
  assert.equal(result.mismatches, 0);
  assert.equal(await f.scalar("SELECT qty FROM erp_rebuild_rows WHERE kind=0"), "6.0000");
});

test("posting during comparison restarts the comparison and drains the next tail", async (t) => {
  const f = await fixture(t);
  const acquire = f.pool.getConnection.bind(f.pool);
  let comparing = false,
    posted = false;
  f.pool.getConnection = async () => {
    if (comparing && !posted) {
      f.pool.getConnection = acquire;
      await f.run(
        { ...f.request, action: "hide", key: randomUUID(), expectedRevision: 1 },
        { ...f.next, visible: false },
      );
      posted = true;
    }
    const c = await acquire();
    const query = c.query.bind(c);
    c.query = (sql, ...args) => {
      if (typeof sql === "string" && sql.includes("entity_key>? ORDER BY entity_key"))
        comparing = true;
      return query(sql, ...args);
    };
    return c;
  };
  const result = await rebuildErp(f, f.actor, options());
  assert.equal(posted, true);
  assert.equal(result.mismatches, 0);
  assert.equal(result.dataRevision, "3");
  assert.equal(await f.scalar("SELECT qty FROM erp_rebuild_rows WHERE kind=0"), "10.0000");
  assert.equal(await f.scalar("SELECT customer_subtotal FROM erp_customer_month"), "0.00000000");
});

test("cancellation after a computed chunk leaves shadows private", async (t) => {
  const f = await fixture(t);
  let commits = 0;
  const acquire = f.pool.getConnection.bind(f.pool),
    patched = new WeakSet();
  f.pool.getConnection = async () => {
    const c = await acquire();
    if (!patched.has(c)) {
      patched.add(c);
      const commit = c.commit.bind(c);
      c.commit = async () => {
        await commit();
        commits++;
      };
    }
    return c;
  };
  await assert.rejects(rebuildErp(f, f.actor, { chunkSize: 1, cancelled: () => commits >= 2 }), {
    code: "REBUILD_CANCELLED",
  });
  assert.ok(Number(await f.scalar("SELECT COUNT(*) FROM erp_rebuild_rows")) > 0);
  assert.equal(await f.scalar("SELECT state FROM erp_rebuild_runs"), "3");
  assert.equal(
    await f.scalar("SELECT COUNT(*) FROM erp_rebuild_runs WHERE certified_at IS NOT NULL"),
    "0",
  );
  assert.equal(await f.scalar("SELECT active_generation_id FROM erp_aggregate_control"), "1");
});

test("a crash after all retries never certifies incomplete shadows", async (t) => {
  const f = await fixture(t);
  const acquire = f.pool.getConnection.bind(f.pool);
  const patched = new WeakSet();
  let failures = 0;
  f.pool.getConnection = async () => {
    const c = await acquire();
    if (!patched.has(c)) {
      patched.add(c);
      const execute = c.execute.bind(c);
      c.execute = async (sql, ...args) => {
        const result = await execute(sql, ...args);
        if (typeof sql === "string" && sql.startsWith("INSERT INTO erp_rebuild_rows")) {
          failures++;
          throw Object.assign(new Error("injected crash"), {
            errno: 1205,
            code: "ER_LOCK_WAIT_TIMEOUT",
          });
        }
        return result;
      };
    }
    return c;
  };
  await assert.rejects(rebuildErp(f, f.actor, options()), /injected crash/);
  assert.equal(failures, 3);
  assert.equal(await f.scalar("SELECT state FROM erp_rebuild_runs"), "4");
  assert.equal(
    await f.scalar("SELECT COUNT(*) FROM erp_rebuild_runs WHERE certified_at IS NOT NULL"),
    "0",
  );
  assert.equal(await f.scalar("SELECT active_generation_id FROM erp_aggregate_control"), "1");
});

test("current authorization is required again after pinning a rebuild", async (t) => {
  const f = await fixture(t);
  const acquire = f.pool.getConnection.bind(f.pool);
  let leases = 0;
  f.pool.getConnection = async () => {
    if (++leases === 3) {
      f.pool.getConnection = acquire;
      await f.pool.execute("UPDATE refresh_token_sessions SET revoked_at=? WHERE id=?", [
        f.clock.now(),
        f.actor.sid,
      ]);
    }
    return acquire();
  };
  await assert.rejects(rebuildErp(f, f.actor, options()), { status: 401 });
  assert.equal(
    await f.scalar("SELECT COUNT(*) FROM erp_rebuild_runs WHERE certified_at IS NOT NULL"),
    "0",
  );
  assert.equal(await f.scalar("SELECT active_generation_id FROM erp_aggregate_control"), "1");
});

test("PF04 explicitly requested clean-generation activation is atomic and later posts use it", async (t) => {
  const f = await fixture(t);
  const result = await rebuildErp(f, f.actor, { ...options(), activate: true });
  assert.equal(result.mismatches, 0);
  const active = await f.scalar("SELECT active_generation_id FROM erp_aggregate_control");
  assert.notEqual(active, "1");
  assert.equal(
    await f.scalar("SELECT on_hand FROM erp_stock_balances WHERE generation_id=?", [active]),
    "6.0000",
  );
  assert.equal(
    await f.scalar("SELECT COUNT(*) FROM erp_rebuild_runs WHERE activated_at IS NOT NULL"),
    "1",
  );
  assert.equal(
    await f.scalar("SELECT last_operation_id FROM erp_stock_balances WHERE generation_id=?", [
      active,
    ]),
    await f.scalar("SELECT MAX(id) FROM erp_operations"),
  );
  await f.run(
    { ...f.request, action: "edit", key: randomUUID(), expectedRevision: 1 },
    { ...f.next, lines: [{ ...f.next.lines[0], qty: "7" }] },
  );
  assert.equal(
    await f.scalar("SELECT on_hand FROM erp_stock_balances WHERE generation_id=?", [active]),
    "3.0000",
  );
  assert.equal(
    await f.scalar("SELECT on_hand FROM erp_stock_balances WHERE generation_id=1"),
    "6.0000",
  );
  assert.equal(
    await f.scalar("SELECT customer_subtotal FROM erp_customer_month WHERE generation_id=?", [
      active,
    ]),
    "133.00000000",
  );
  assert.equal((await rebuildErp(f, f.actor, options())).mismatches, 0);
});

test("PF04 activation cannot publish mismatching or cancelled shadows", async (t) => {
  const f = await fixture(t);
  await f.pool.query("UPDATE erp_stock_balances SET on_hand=99");
  const bad = await rebuildErp(f, f.actor, { ...options(), activate: true });
  assert.equal(bad.mismatches, 1);
  await assert.rejects(
    rebuildErp(f, f.actor, { chunkSize: 1, cancelled: () => true, activate: true }),
    { code: "REBUILD_CANCELLED" },
  );
  assert.equal(
    await f.scalar("SELECT COUNT(*) FROM erp_rebuild_runs WHERE activated_at IS NOT NULL"),
    "0",
  );
  assert.equal(await f.scalar("SELECT active_generation_id FROM erp_aggregate_control"), "1");
});

test("activation failure rolls back the generation pointer and both generation states", async (t) => {
  const f = await fixture(t);
  await f.pool.query(
    "CREATE TRIGGER reject_activation BEFORE UPDATE ON erp_aggregate_control FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='activation failure'",
  );
  await assert.rejects(
    rebuildErp(f, f.actor, { ...options(), activate: true }),
    /activation failure/,
  );
  assert.equal(await f.scalar("SELECT active_generation_id FROM erp_aggregate_control"), "1");
  assert.equal(await f.scalar("SELECT state FROM erp_aggregate_generations WHERE id=1"), "1");
  assert.equal(
    await f.scalar(
      "SELECT COUNT(*) FROM erp_rebuild_runs WHERE activated_at IS NOT NULL OR certified_at IS NOT NULL",
    ),
    "0",
  );
  assert.equal(
    await f.scalar("SELECT on_hand FROM erp_stock_balances WHERE generation_id=1"),
    "6.0000",
  );
});

test("posting during activation materialization is replayed before the atomic switch", async (t) => {
  const f = await fixture(t);
  const acquire = f.pool.getConnection.bind(f.pool);
  let materializing = false,
    posted = false;
  f.pool.getConnection = async () => {
    if (materializing && !posted) {
      f.pool.getConnection = acquire;
      await f.run(
        { ...f.request, action: "edit", key: randomUUID(), expectedRevision: 1 },
        { ...f.next, lines: [{ ...f.next.lines[0], qty: "7" }] },
      );
      posted = true;
    }
    const c = await acquire();
    const execute = c.execute.bind(c);
    c.execute = (sql, ...args) => {
      if (typeof sql === "string" && sql.startsWith("INSERT INTO erp_stock_balances("))
        materializing = true;
      return execute(sql, ...args);
    };
    return c;
  };
  const result = await rebuildErp(f, f.actor, { ...options(), activate: true });
  assert.equal(posted, true);
  assert.equal(result.mismatches, 0);
  assert.equal(result.dataRevision, "3");
  const active = await f.scalar("SELECT active_generation_id FROM erp_aggregate_control");
  assert.notEqual(active, "1");
  assert.equal(
    await f.scalar("SELECT on_hand FROM erp_stock_balances WHERE generation_id=?", [active]),
    "3.0000",
  );
  assert.equal(
    await f.scalar("SELECT customer_subtotal FROM erp_customer_month WHERE generation_id=?", [
      active,
    ]),
    "133.00000000",
  );
});

test("persisted candidate stock and both revenue tables are compared before activation", async (t) => {
  const f = await fixture(t);
  for (const [table, column] of [
    ["erp_stock_balances", "on_hand"],
    ["erp_customer_month", "customer_subtotal"],
    ["erp_product_month", "line_subtotal"],
  ]) {
    await f.pool.query(
      `CREATE TRIGGER corrupt_${column} BEFORE INSERT ON ${table} FOR EACH ROW SET NEW.${column}=IF(NEW.generation_id<>1,999,NEW.${column})`,
    );
  }
  const result = await rebuildErp(f, f.actor, { ...options(), activate: true });
  assert.equal(result.mismatches, 3);
  assert.equal(await f.scalar("SELECT active_generation_id FROM erp_aggregate_control"), "1");
  assert.equal(
    await f.scalar(
      "SELECT COUNT(*) FROM erp_rebuild_runs WHERE certified_at IS NOT NULL OR activated_at IS NOT NULL",
    ),
    "0",
  );
});

test("future aggregate revisions cannot certify or be silently repaired", async (t) => {
  const f = await fixture(t);
  await f.pool.query("UPDATE erp_stock_balances SET last_operation_id=NULL,data_revision=999");
  await f.pool.query("UPDATE erp_customer_month SET data_revision=999");
  await f.pool.query("UPDATE erp_product_month SET data_revision=999");
  const result = await rebuildErp(f, f.actor, { ...options(), activate: true });
  assert.equal(result.mismatches, 3);
  assert.equal(await f.scalar("SELECT active_generation_id FROM erp_aggregate_control"), "1");
  assert.equal(
    await f.scalar("SELECT data_revision FROM erp_stock_balances WHERE generation_id=1"),
    "999",
  );
});

for (const pointer of [null, "1"]) {
  test(`stock metadata requires the latest ledger operation, not ${pointer}`, async (t) => {
    const f = await fixture(t);
    await f.pool.execute("UPDATE erp_stock_balances SET last_operation_id=?", [pointer]);
    const result = await rebuildErp(f, f.actor, options());
    assert.equal(result.mismatches, 1);
    assert.equal(
      await f.scalar("SELECT COUNT(*) FROM erp_rebuild_runs WHERE certified_at IS NOT NULL"),
      "0",
    );
  });
}

for (const phase of ["retry", "beforeCommit"]) {
  test(`cancellation during final ${phase} prevents certification and activation`, async (t) => {
    const f = await fixture(t);
    const acquire = f.pool.getConnection.bind(f.pool);
    const patched = new WeakSet();
    let stopped = false;
    f.pool.getConnection = async () => {
      const c = await acquire();
      if (!patched.has(c)) {
        patched.add(c);
        const execute = c.execute.bind(c);
        c.execute = async (sql, ...args) => {
          if (
            phase === "retry" &&
            !stopped &&
            typeof sql === "string" &&
            sql.startsWith("UPDATE erp_aggregate_generations SET state=?,certified_data_revision")
          ) {
            stopped = true;
            throw Object.assign(new Error("final timeout"), {
              errno: 1205,
              code: "ER_LOCK_WAIT_TIMEOUT",
            });
          }
          const result = await execute(sql, ...args);
          if (
            phase === "beforeCommit" &&
            typeof sql === "string" &&
            sql.startsWith("INSERT INTO audit_logs") &&
            args[0]?.[1] === "erp.rebuild.activate"
          )
            stopped = true;
          return result;
        };
      }
      return c;
    };
    await assert.rejects(
      rebuildErp(f, f.actor, { chunkSize: 1, activate: true, cancelled: () => stopped }),
      { code: "REBUILD_CANCELLED" },
    );
    assert.equal(stopped, true);
    assert.equal(await f.scalar("SELECT active_generation_id FROM erp_aggregate_control"), "1");
    assert.equal(
      await f.scalar(
        "SELECT COUNT(*) FROM erp_rebuild_runs WHERE certified_at IS NOT NULL OR activated_at IS NOT NULL",
      ),
      "0",
    );
  });
}

test("mixed-case customer UUIDs aggregate into one canonical bucket and paginate once", async (t) => {
  const f = await fixture(t);
  await f.run(
    { ...f.request, key: randomUUID(), documentId: randomUUID() },
    {
      ...f.next,
      customerId: f.ids.customer.toUpperCase(),
      lines: [{ ...f.next.lines[0], qty: "1" }],
    },
  );
  assert.equal(await f.scalar("SELECT customer_subtotal FROM erp_customer_month"), "95.00000000");
  const result = await rebuildErp(f, f.actor, { ...options(), activate: true });
  assert.equal(result.mismatches, 0);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_rebuild_rows WHERE kind=1"), "1");
  const active = await f.scalar("SELECT active_generation_id FROM erp_aggregate_control");
  assert.equal(
    await f.scalar("SELECT customer_subtotal FROM erp_customer_month WHERE generation_id=?", [
      active,
    ]),
    "95.00000000",
  );
});

test("persisted uppercase customer month keys paginate with canonical shadow keys", async (t) => {
  const f = await fixture(t);
  await f.pool.query("UPDATE erp_customer_month SET customer_id=UPPER(customer_id)");
  assert.equal(
    await f.scalar("SELECT customer_id FROM erp_customer_month"),
    f.ids.customer.toUpperCase(),
  );
  const result = await rebuildErp(f, f.actor, { ...options(), activate: true });
  assert.equal(result.mismatches, 0);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_rebuild_rows WHERE kind=1"), "1");
});

test("a missing sold-out balance still requires its ledger operation metadata", async (t) => {
  const f = await fixture(t);
  await f.run({ ...f.request, action: "edit", key: randomUUID(), expectedRevision: 1 }, f.next);
  assert.equal(await f.scalar("SELECT on_hand FROM erp_stock_balances"), "0.0000");
  await f.pool.query("DELETE FROM erp_stock_balances WHERE generation_id=1");
  const result = await rebuildErp(f, f.actor, { ...options(), activate: true });
  assert.equal(result.mismatches, 1);
  assert.equal(await f.scalar("SELECT active_generation_id FROM erp_aggregate_control"), "1");
  assert.equal(
    await f.scalar("SELECT COUNT(*) FROM erp_rebuild_runs WHERE certified_at IS NOT NULL"),
    "0",
  );
});

for (const revision of [0, 2])
  test(`all candidate tables require the exact pinned revision, not ${revision}`, async (t) => {
    const f = await fixture(t);
    if (revision === 2) await f.pool.query("UPDATE erp_aggregate_control SET data_revision=3");
    for (const table of ["erp_stock_balances", "erp_customer_month", "erp_product_month"]) {
      await f.pool.query(
        `CREATE TRIGGER stale_${table} BEFORE INSERT ON ${table} FOR EACH ROW SET NEW.data_revision=IF(NEW.generation_id<>1,${revision},NEW.data_revision)`,
      );
    }
    const result = await rebuildErp(f, f.actor, { ...options(), activate: true });
    assert.equal(result.mismatches, 3);
    assert.equal(await f.scalar("SELECT active_generation_id FROM erp_aggregate_control"), "1");
    assert.equal(
      await f.scalar("SELECT COUNT(*) FROM erp_rebuild_runs WHERE certified_at IS NOT NULL"),
      "0",
    );
  });
