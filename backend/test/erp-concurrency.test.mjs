import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createErpFixture } from "./helpers/erp.mjs";
import { applyTransition, transitionPayloadHash } from "../dist/erp/transitions.js";
import { createDbPool } from "../dist/db/pool.js";
import { withErpWrite } from "../dist/erp/transaction.js";

test("concurrent requests have one unique operation and stale edits have one winner", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const report = await f.scalar("SELECT id FROM erp_report_keys");
  const next = {
    customerId: f.ids.customer,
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

for (const scenario of ["permission revoked", "session expired"]) {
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
    const [[lock]] = await gate.query(
      "SELECT GET_LOCK(CONCAT('bibi-rbac:',LEFT(SHA2(DATABASE(),256),32)),1) acquired",
    );
    assert.equal(Number(lock.acquired), 1);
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
          if ((typeof sql === "string" ? sql : sql.sql).includes("SELECT GET_LOCK")) start();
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
      else f.clock.set(new Date(+f.clock.now() + 31 * 86400000));
    } finally {
      await gate.query("SELECT RELEASE_LOCK(CONCAT('bibi-rbac:',LEFT(SHA2(DATABASE(),256),32)))");
      gate.release();
    }
    await assert.rejects(pending, { status: scenario === "permission revoked" ? 403 : 401 });
    assert.equal(entered, false);
    const after = await f.counts();
    for (const key of ["sales_orders", "erp_operations", "audit_logs"])
      assert.equal(after[key], counts[key], key);
  });
}
