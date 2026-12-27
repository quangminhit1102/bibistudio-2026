import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createErpFixture } from "./helpers/erp.mjs";
import { applyTransition, transitionPayloadHash } from "../dist/erp/transitions.js";
import { createDbPool } from "../dist/db/pool.js";
import { withErpWrite } from "../dist/erp/transaction.js";
import { createRoleService } from "../dist/roles/service.js";
import { parseIntent } from "../dist/erp/customers/contracts.js";
import { previewCustomer } from "../dist/erp/customers/preview.js";
import { saveCustomer } from "../dist/erp/customers/write.js";
import { changePrice } from "../dist/erp/workspace.js";

async function draftFixture(t) {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const customerId = f.ids.customer;
  const reportKeyId = await f.scalar("SELECT id FROM erp_report_keys");
  const next = {
    customerId,
    expectedCustomerRevision: 1,
    occurredAt: "2026-11-04T00:00:00Z",
    visible: true,
    status: "draft",
    lines: [{ salesItemId: "1", qty: "1", unitPrice: "19", stockPolicy: "mapped", reportKeyId }],
  };
  const documentId = randomUUID();
  const save = (doc = next, expectedRevision = 0) => {
    const request = {
      kind: "sale",
      action: doc.status === "confirmed" ? "confirm" : "edit",
      key: randomUUID(),
      documentId,
      expectedRevision,
      reason: "draft",
    };
    return applyTransition(
      f,
      f.actor,
      { ...request, payloadHash: transitionPayloadHash(request, doc) },
      doc,
    );
  };
  const command = async (action, expectedRevision, changes) => {
    const intent = parseIntent({
      action,
      id: customerId,
      expectedRevision,
      reason: "review",
      ...(changes ? { changes } : {}),
    });
    const { token } = await previewCustomer(f.pool, f.actor, intent, f.config.jwtSecret);
    return () => saveCustomer(f, f.actor, { key: randomUUID(), intent, token }, f.config.jwtSecret);
  };
  const itemId = await f.scalar("SELECT public_id FROM sales_items");
  const price = () =>
    changePrice(f, f.actor, {
      itemId,
      customerId,
      defaultRevision: 1,
      key: randomUUID(),
      price: "17",
      generation: 0,
      reason: "price",
    });
  return { ...f, next, save, command, price };
}

test("draft and VAT change cannot both commit against stale data", async (t) => {
  const f = await draftFixture(t);
  const vat = await f.command("update", 1, { vat: false });
  const results = await Promise.allSettled([f.save(), vat(), f.price()]);
  assert.equal(results[2].status, "fulfilled");
  assert.deepEqual(
    results
      .slice(0, 2)
      .map((r) => r.status)
      .sort(),
    ["fulfilled", "rejected"],
  );
  assert.equal(results.find((r) => r.status === "rejected").reason.status, 409);
  if (results[0].status === "fulfilled") {
    assert.equal(await f.scalar("SELECT vat_enabled FROM customers"), "1");
    assert.equal(await f.scalar("SELECT grand_total FROM sales_order_versions"), "20.5200000000");
  } else {
    assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_orders"), "0");
    assert.equal(await f.scalar("SELECT vat_enabled FROM customers"), "0");
  }
});

test("new draft and direct confirmation require the reviewed customer revision", async (t) => {
  const f = await draftFixture(t);
  await (
    await f.command("update", 1, { vat: false })
  )();
  for (const status of ["draft", "confirmed"])
    for (const expectedCustomerRevision of [undefined, 1])
      await assert.rejects(f.save({ ...f.next, status, expectedCustomerRevision }), {
        status: 409,
        code: "CUSTOMER_REVISION",
      });
  await f.save({ ...f.next, expectedCustomerRevision: 2 });
  assert.equal(await f.scalar("SELECT vat_enabled FROM sales_order_versions"), "0");
});

test("draft-to-draft quote refresh keeps the saved price but an explicit override changes it", async (t) => {
  const f = await draftFixture(t);
  await f.save();
  await f.price();
  for (const [revision, unitPrice] of [
    [1, "17"],
    [2, "18"],
  ]) {
    const sourceLineId = await f.scalar(
      "SELECT public_id FROM sales_line_versions ORDER BY id DESC LIMIT 1",
    );
    await f.save({ ...f.next, lines: [{ ...f.next.lines[0], sourceLineId, unitPrice }] }, revision);
  }
  assert.deepEqual(
    (await f.rows("SELECT unit_price FROM sales_line_versions ORDER BY id")).map(
      (row) => row.unit_price,
    ),
    ["19.0000", "19.0000", "18.0000"],
  );
});

test("explicit draft quote selection applies the new price to only the chosen line", async (t) => {
  const f = await draftFixture(t);
  const [line] = f.next.lines;
  await f.save({ ...f.next, lines: [line, line] });
  await f.price();
  const [first, second] = await f.rows(
    "SELECT public_id FROM sales_line_versions ORDER BY line_no",
  );
  await f.save(
    {
      ...f.next,
      lines: [
        { ...line, sourceLineId: first.public_id, unitPrice: "17", priceIntent: "use_quote" },
        { ...line, sourceLineId: second.public_id, unitPrice: "17" },
      ],
    },
    1,
  );
  assert.deepEqual(
    (
      await f.rows(
        "SELECT unit_price,price_source,cell_generation FROM sales_line_versions ORDER BY id",
      )
    ).map((row) => [row.unit_price, Number(row.price_source), Number(row.cell_generation)]),
    [
      ["19.0000", 0, 0],
      ["19.0000", 0, 0],
      ["17.0000", 1, 1],
      ["19.0000", 0, 0],
    ],
  );
});

test("draft line prices survive refreshed quotes on confirmation", async (t) => {
  const f = await draftFixture(t);
  await f.save();
  await f.price();
  const sourceLineId = await f.scalar("SELECT public_id FROM sales_line_versions");
  await f.save(
    {
      ...f.next,
      status: "confirmed",
      lines: [{ ...f.next.lines[0], sourceLineId, unitPrice: "17" }],
    },
    1,
  );
  assert.equal(await f.scalar("SELECT COUNT(DISTINCT unit_price) FROM sales_line_versions"), "1");
});

test("deactivation preserves a draft and prevents posting it for an inactive customer", async (t) => {
  const f = await draftFixture(t);
  await f.save();
  const before = await f.rows("SELECT revision,status,grand_total FROM sales_order_versions");
  await (
    await f.command("deactivate", 1)
  )();
  assert.equal(await f.scalar("SELECT active FROM customers"), "0");
  await assert.rejects(f.save({ ...f.next, status: "confirmed", expectedCustomerRevision: 2 }, 1), {
    status: 404,
    code: "MASTER_NOT_FOUND",
  });
  assert.deepEqual(
    await f.rows("SELECT revision,status,grand_total FROM sales_order_versions"),
    before,
  );
});
test("draft protects VAT and confirmation keeps retained prices and old totals", async (t) => {
  const f = await draftFixture(t);
  await f.save();
  const totals = () =>
    f.rows("SELECT vat_amount,grand_total FROM sales_order_versions ORDER BY revision");
  const before = await totals();
  await assert.rejects(await f.command("update", 1, { vat: false }), {
    status: 409,
    code: "CUSTOMER_DRAFT",
  });
  await (
    await f.command("update", 1, { phone: "00123" })
  )();
  await f.price();
  const sourceLineId = await f.scalar("SELECT public_id FROM sales_line_versions");
  const confirm = {
    ...f.next,
    status: "confirmed",
    lines: [{ ...f.next.lines[0], sourceLineId, unitPrice: "17" }],
  };
  await assert.rejects(f.save(confirm, 1), { status: 409, code: "CUSTOMER_REVISION" });
  await f.save({ ...confirm, expectedCustomerRevision: 2 }, 1);
  await (
    await f.command("update", 2, { vat: false })
  )();
  await (
    await f.command("deactivate", 3)
  )();
  await assert.rejects(await f.command("delete", 4), {
    status: 409,
    code: "CUSTOMER_DEPENDENCIES",
  });
  assert.deepEqual(await totals(), [...before, ...before]);
});

test("two shared ERP writers enter with the same user/session; live role mutation waits", async (t) => {
  const f = await createErpFixture(t);
  const roles = createRoleService({ pool: f.pool, clock: f.clock });
  const role = await roles.create(
    { name: "Concurrent", description: "", permissionIds: ["sales.confirm"] },
    f.actor,
  );
  const user = await f.scalar("SELECT id FROM users WHERE username='user01'");
  await f.pool.execute("INSERT INTO user_roles VALUES(?,?)", [user, role.id]);
  const { accessToken } = await f.auth.login({
    username: "user01",
    password: f.secrets.userPassword,
  });
  const actor = await f.auth.authenticate(accessToken);
  const writers = createDbPool({ ...f.dbConfig, connectionLimit: 2 });
  t.after(() => writers.end());
  let entered = 0;
  let release, ready;
  const hold = new Promise((resolve) => (release = resolve));
  const both = new Promise((resolve) => (ready = resolve));
  const results = Promise.allSettled(
    Array.from({ length: 2 }, () =>
      withErpWrite(
        { ...f, writerPool: writers },
        actor,
        "sales.confirm",
        async () => {
          if (++entered === 2) ready(true);
          await hold;
        },
        { shared: true },
      ),
    ),
  );
  let timer;
  let mutation;
  try {
    assert.equal(
      await Promise.race([
        both,
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(false), 1000);
        }),
      ]),
      true,
    );
    let changed = false;
    mutation = roles.setPermissions(role.id, [], role.revision, f.actor).then(() => {
      changed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 75));
    assert.equal(changed, false);
  } finally {
    clearTimeout(timer);
    release();
    assert.deepEqual(
      (await results).map((result) => result.status),
      ["fulfilled", "fulfilled"],
    );
    await mutation;
  }
  await assert.rejects(
    withErpWrite(f, actor, "sales.confirm", async () => assert.fail("stale grant"), {
      shared: true,
    }),
    { status: 401 },
  );
});

test("concurrent requests have one unique operation and stale edits have one winner", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const report = await f.scalar("SELECT id FROM erp_report_keys");
  const next = {
    customerId: f.ids.customer,
    expectedCustomerRevision: 1,
    occurredAt: "2026-11-04T00:00:00Z",
    visible: true,
    status: "confirmed",
    lines: [
      { salesItemId: "1", qty: "4", unitPrice: "19", stockPolicy: "mapped", reportKeyId: report },
    ],
  };
  const r = {
    kind: "sale",
    action: "confirm",
    key: randomUUID(),
    documentId: randomUUID(),
    expectedRevision: 0,
    reason: "concurrent",
  };
  const run = (request = r, n = next) =>
    applyTransition(f, f.actor, { ...request, payloadHash: transitionPayloadHash(request, n) }, n);
  const getConnection = f.pool.getConnection.bind(f.pool);
  const connections = new Set();
  let start;
  const ready = new Promise((resolve) => {
    start = resolve;
  });
  f.pool.getConnection = async () => {
    const c = await getConnection();
    connections.add(c);
    if (connections.size === 2) start();
    await ready;
    return c;
  };
  let results;
  try {
    results = await Promise.all([run(), run()]);
  } finally {
    f.pool.getConnection = getConnection;
  }
  assert.equal(connections.size, 2);
  assert.equal(new Set(results.map((x) => x.operationId)).size, 1);
  assert.equal(results.filter((x) => !x.replayed).length, 1);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM stock_movements"), "1");
  await assert.rejects(run(r, { ...next, lines: [{ ...next.lines[0], qty: "5" }] }), {
    code: "IDEMPOTENCY_CONFLICT",
  });
  const contenders = [1, 2].map((qty) => ({
    request: { ...r, key: randomUUID(), action: "edit", expectedRevision: 1 },
    next: { ...next, lines: [{ ...next.lines[0], qty: String(qty) }] },
  }));
  const settled = await Promise.allSettled(contenders.map((x) => run(x.request, x.next)));
  assert.equal(settled.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(settled.find((x) => x.status === "rejected").reason.status, 409);
  await f.pool.execute("UPDATE refresh_token_sessions SET revoked_at=? WHERE id=?", [
    f.clock.now(),
    f.actor.sid,
  ]);
  await assert.rejects(run(), { status: 401 });
});

for (const scenario of ["permission revoked", "session expired", "session revoked"]) {
  test(`writer waiting for the DB gate leaves readers free and rejects when ${scenario}`, async (t) => {
    const f = await createErpFixture(t);
    const readers = createDbPool({ ...f.dbConfig, connectionLimit: 1 });
    const writerPool = createDbPool({ ...f.dbConfig, connectionLimit: 1 });
    t.after(() => Promise.all([readers.end(), writerPool.end()]));
    const role = randomUUID();
    const user = await f.scalar("SELECT id FROM users WHERE username='user01'");
    await f.pool.execute("INSERT INTO roles(id,name)VALUES(?,'queued writer')", [role]);
    await f.pool.execute("INSERT INTO user_roles VALUES(?,?)", [user, role]);
    await f.pool.execute("INSERT INTO role_permissions VALUES(?,'sales.confirm')", [role]);
    const { accessToken } = await f.auth.login({
      username: "user01",
      password: f.secrets.userPassword,
    });
    const actor = await f.auth.authenticate(accessToken);
    const gate = await f.pool.getConnection();
    await gate.beginTransaction();
    await gate.query("SELECT id FROM roles WHERE id='system-admin' FOR UPDATE");
    let entered = false;
    let start;
    const queued = new Promise((resolve) => (start = resolve));
    for (const pool of [readers, writerPool]) {
      const acquire = pool.getConnection.bind(pool);
      pool.getConnection = async () => {
        const connection = await acquire();
        const query = connection.query.bind(connection);
        connection.query = (sql, params) => {
          const work = query(sql, params);
          if ((typeof sql === "string" ? sql : sql.sql).includes("LOCK IN SHARE MODE")) start();
          return work;
        };
        return connection;
      };
    }
    const counts = await f.counts();
    const pending = withErpWrite(
      { ...f, pool: readers, writerPool },
      actor,
      "sales.confirm",
      async () => {
        entered = true;
      },
      { shared: true },
    );
    pending.catch(() => {});
    try {
      await queued;
      assert.equal(readers.pool._allConnections.length, 0);
      await readers.query("SELECT 1");
      if (scenario === "permission revoked")
        await gate.execute(
          "DELETE FROM role_permissions WHERE role_id=? AND permission_id='sales.confirm'",
          [role],
        );
      else if (scenario === "session revoked")
        await gate.execute("UPDATE refresh_token_sessions SET revoked_at=? WHERE id=?", [
          f.clock.now(),
          actor.sid,
        ]);
      else f.clock.set(new Date(+f.clock.now() + 31 * 86400000));
    } finally {
      await gate.commit();
      gate.release();
    }
    await assert.rejects(pending, { status: scenario === "permission revoked" ? 403 : 401 });
    assert.equal(entered, false);
    const after = await f.counts();
    for (const key of ["sales_orders", "erp_operations", "audit_logs"])
      assert.equal(after[key], counts[key], key);
  });
}

test("concurrent distinct confirms on the same SKU serialize stock changes without losing a revision", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const events = [];
  const writers = createDbPool(
    { ...f.dbConfig, connectionLimit: 2 },
    { observer: (event) => events.push(event) },
  );
  t.after(() => writers.end());
  const reportKeyId = await f.scalar("SELECT id FROM erp_report_keys");
  const next = {
    customerId: f.ids.customer,
    expectedCustomerRevision: 1,
    occurredAt: "2026-11-04T00:00:00Z",
    visible: true,
    status: "confirmed",
    lines: [
      { salesItemId: f.ids.sku, qty: "4", unitPrice: "19", stockPolicy: "mapped", reportKeyId },
    ],
  };
  const results = await Promise.all(
    Array.from({ length: 2 }, () => {
      const request = {
        kind: "sale",
        action: "confirm",
        key: randomUUID(),
        documentId: randomUUID(),
        expectedRevision: 0,
        reason: "same SKU",
      };
      return applyTransition(
        { ...f, writerPool: writers },
        f.actor,
        {
          ...request,
          payloadHash: transitionPayloadHash(request, next),
        },
        next,
      );
    }),
  );
  assert.deepEqual(results.map((result) => result.dataRevision).sort(), ["1", "2"]);
  assert.equal(await f.scalar("SELECT on_hand FROM erp_stock_balances"), "2.0000");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM stock_movements"), "2");
  assert.equal(events.filter((event) => event.kind === "retry").length, 0);
});

async function seedTwoSkuLines(f) {
  await f.seed("masters");
  await f.pool.execute(
    "INSERT INTO sales_items(id,public_id,name,name_search,default_price,active) VALUES(2,?,'Second SKU','second sku',19,1)",
    [randomUUID()],
  );
  await f.pool.execute(
    "INSERT INTO erp_report_keys(public_id,raw_identity,sales_item_id) VALUES(?,'second-sku',2)",
    [randomUUID()],
  );
  await f.pool.execute(
    "INSERT INTO erp_stock_balances(generation_id,sales_item_id,on_hand,data_revision) VALUES(1,2,10,0)",
  );
  return (await f.rows("SELECT id,sales_item_id FROM erp_report_keys ORDER BY sales_item_id")).map(
    ({ id, sales_item_id }) => ({
      salesItemId: String(sales_item_id),
      qty: "4",
      unitPrice: "19",
      stockPolicy: "mapped",
      reportKeyId: String(id),
    }),
  );
}

function synchronizeStatements(pool, matches) {
  let enter;
  let arrivals = 0;
  const ready = new Promise((resolve) => (enter = resolve));
  const acquire = pool.getConnection.bind(pool);
  pool.getConnection = async () => {
    const connection = await acquire();
    const execute = connection.execute.bind(connection);
    connection.execute = async (sql, ...args) => {
      if (matches(sql) && arrivals < 2) {
        if (++arrivals === 2) enter();
        let timeout;
        try {
          await Promise.race([
            ready,
            new Promise((_, reject) => {
              timeout = setTimeout(
                () => reject(new Error("Second writer did not reach the barrier")),
                5000,
              );
            }),
          ]);
        } finally {
          clearTimeout(timeout);
        }
      }
      return execute(sql, ...args);
    };
    return connection;
  };
  return () => arrivals;
}

function confirmSale(f, writerPool, documentId, occurredAt, lines) {
  const request = {
    kind: "sale",
    action: "confirm",
    key: randomUUID(),
    documentId,
    expectedRevision: 0,
    reason: "concurrent create",
  };
  const next = {
    customerId: f.ids.customer,
    expectedCustomerRevision: 1,
    occurredAt,
    visible: true,
    status: "confirmed",
    lines,
  };
  return applyTransition(
    { ...f, writerPool },
    f.actor,
    {
      ...request,
      payloadHash: transitionPayloadHash(request, next),
    },
    next,
  );
}

test("opposite input order confirms both SKU balances without deadlock or lost stock", async (t) => {
  const f = await createErpFixture(t);
  const lines = await seedTwoSkuLines(f);
  const events = [];
  const writers = createDbPool(
    { ...f.dbConfig, connectionLimit: 2 },
    { observer: (event) => events.push(event) },
  );
  t.after(() => writers.end());
  const arrivals = synchronizeStatements(writers, (sql) =>
    sql.startsWith("SELECT * FROM sales_items WHERE id IN"),
  );
  const results = await Promise.all(
    [lines, [...lines].reverse()].map((ordered) =>
      confirmSale(f, writers, randomUUID(), "2026-11-04T00:00:00Z", ordered),
    ),
  );
  assert.equal(arrivals(), 2);
  assert.deepEqual(results.map((result) => result.dataRevision).sort(), ["1", "2"]);
  assert.deepEqual(
    (await f.rows("SELECT on_hand FROM erp_stock_balances ORDER BY sales_item_id")).map(
      (row) => row.on_hand,
    ),
    ["2.0000", "2.0000"],
  );
  assert.equal(await f.scalar("SELECT COUNT(*) FROM stock_movements"), "4");
  assert.equal(events.filter((event) => event.kind === "retry").length, 0);
});

test("simultaneous creates of one UUID in different sequence periods return a revision conflict", async (t) => {
  const f = await createErpFixture(t);
  const lines = await seedTwoSkuLines(f);
  const writers = createDbPool({ ...f.dbConfig, connectionLimit: 2 });
  t.after(() => writers.end());
  const arrivals = synchronizeStatements(writers, (sql) =>
    sql.startsWith("UPDATE erp_sequences SET next_value"),
  );
  const documentId = randomUUID();
  const before = await f.counts();
  const results = await Promise.allSettled(
    ["2026-10-04T00:00:00Z", "2026-11-04T00:00:00Z"].map((date, i) =>
      confirmSale(f, writers, documentId, date, [lines[i]]),
    ),
  );
  assert.equal(arrivals(), 2);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  const failure = results.find((result) => result.status === "rejected").reason;
  assert.equal(failure.code, "REVISION_CONFLICT");
  assert.equal(failure.status, 409);
  const after = await f.counts();
  for (const table of [
    "sales_orders",
    "sales_order_versions",
    "stock_movements",
    "erp_operations",
    "audit_logs",
    "erp_sequences",
  ])
    assert.equal(after[table] - before[table], 1, table);
});
