import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { createErpFixture } from "./helpers/erp.mjs";
import { createDbPool } from "../dist/db/pool.js";
import { saveCustomer } from "../dist/erp/customers/write.js";
import { withRbacWrite } from "../dist/authorization/transaction.js";
import { withErpWrite, authorizeErpJob, assertErpJob } from "../dist/erp/transaction.js";

test("R0 cannot run ERP callbacks on schema8 or acquire write locks on schema9", async (t) => {
  for (const erp of [false, true]) {
    const f = await createErpFixture(t, { erp });
    const r0 = {
      ...f,
      contentCapability: { requiredMin: 8, compatibleMax: 9, migrateTarget: 8, erpWrites: false },
    };
    let ran = false;
    await assert.rejects(
      withErpWrite(r0, f.actor, "imports.map", async () => {
        ran = true;
      }),
      { code: "ERP_NOT_READY" },
    );
    assert.equal(ran, false);
    await assert.rejects(
      saveCustomer(
        r0,
        f.actor,
        {
          key: randomUUID(),
          intent: { action: "create", changes: { name: "R0", kind: "individual", vat: false } },
          token: "invalid",
        },
        f.config.jwtSecret,
      ),
      { code: "ERP_NOT_READY" },
    );
  }
  let acquired = false;
  await assert.rejects(
    withErpWrite(
      {
        pool: {
          getConnection: async () => {
            return {
              query: async () => {
                acquired = true;
                throw new Error("write lock acquisition");
              },
              release: () => {},
            };
          },
        },
        clock: { now: () => new Date() },
        contentCapability: { requiredMin: 8, compatibleMax: 9, migrateTarget: 8, erpWrites: false },
      },
      { principal: { id: randomUUID() } },
      "imports.map",
      async () => {},
    ),
    { code: "ERP_NOT_READY" },
  );
  assert.equal(acquired, false);
});

test("RBAC lock success is exactly 1 or string 1 and ERP options remain transaction-only", async () => {
  for (const value of [1, "1"]) {
    const calls = [];
    const connection = {
      query: async (sql, values) => {
        calls.push([sql, values]);
        return [[{ acquired: value, released: value }]];
      },
      beginTransaction: async () => {
        calls.push(["BEGIN"]);
      },
      commit: async () => {
        calls.push(["COMMIT"]);
      },
      rollback: async () => {
        calls.push(["ROLLBACK"]);
      },
      release: () => {
        calls.push(["release"]);
      },
      destroy: () => assert.fail("must reuse unlocked connection"),
    };
    const pool = { getConnection: async () => connection };
    await withRbacWrite(pool, async () => {}, { isolation: "READ COMMITTED", lockWaitSeconds: 2 });
    assert.equal(calls[0][1][0], 2);
    assert.equal(calls[1][0], "SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
    assert.equal(calls[2][0], "BEGIN");
    assert.equal(calls.at(-1)[0], "release");
    assert.ok(calls.some(([sql]) => sql.includes("RELEASE_LOCK")));
    calls.length = 0;
    await withRbacWrite(pool, async () => {});
    assert.equal(calls[0][1][0], 10);
    assert.equal(calls[1][0], "BEGIN");
  }
});

test("uncertain unlock discards connection and preserves the primary error", async () => {
  for (const released of [0, null, "01", true, new Error("unlock failed")]) {
    let destroyed = false;
    const connection = {
      query: async (sql) => {
        if (sql.includes("RELEASE_LOCK") && released instanceof Error) throw released;
        return [[{ acquired: "1", released }]];
      },
      beginTransaction: async () => {},
      commit: async () => {},
      rollback: async () => {},
      release: () => assert.fail("uncertain connection must not reenter pool"),
      destroy: () => {
        destroyed = true;
      },
    };
    const primary = new Error("primary");
    await assert.rejects(
      withRbacWrite({ getConnection: async () => connection }, async () => {
        throw primary;
      }),
      (error) => error === primary,
    );
    assert.equal(destroyed, true);
  }
});

test("failed row-timeout restoration discards the session and preserves a primary error", async () => {
  for (const fails of [false, true]) {
    const primary = new Error("primary");
    let destroyed = false;
    const c = {
      query: async (sql, values) => {
        if (sql.includes("SELECT @@SESSION.innodb_lock_wait_timeout")) return [[{ seconds: "50" }]];
        if (sql.startsWith("SET SESSION") && values[0] === 50) throw new Error("restore failed");
        return [[{ acquired: "1", released: "1" }]];
      },
      beginTransaction: async () => {},
      commit: async () => {},
      rollback: async () => {},
      release: () => assert.fail("uncertain session cannot be reused"),
      destroy: () => {
        destroyed = true;
      },
    };
    const result = withRbacWrite(
      { getConnection: async () => c },
      async () => {
        if (fails) throw primary;
        return "committed";
      },
      { rowLockWaitSeconds: 2 },
    );
    if (fails) await assert.rejects(result, (error) => error === primary);
    else assert.equal(await result, "committed");
    assert.equal(destroyed, true);
  }
});

test("prior row-lock timeout zero is raised to two and restored to zero", async () => {
  for (const prior of [0, "0"]) {
    let seconds = prior;
    const c = {
      query: async (sql, values) => {
        if (sql.startsWith("SELECT @@SESSION.innodb_lock_wait_timeout")) return [[{ seconds }]];
        if (sql.startsWith("SET SESSION innodb_lock_wait_timeout")) seconds = values[0];
        return [[{ acquired: "1", released: "1" }]];
      },
      beginTransaction: async () => {},
      commit: async () => {},
      rollback: async () => {},
      release: () => {},
      destroy: () => assert.fail("restored session should be reused"),
    };
    await withRbacWrite(
      { getConnection: async () => c },
      async () => {
        assert.equal(seconds, 2);
      },
      { rowLockWaitSeconds: 2 },
    );
    assert.equal(seconds, 0);
  }
});

test(
  "MariaDB pooled row-lock timeout zero survives an ERP transaction",
  {
    skip:
      process.env.BIBI_TEST_DB_FLAVOR === "mysql" && "MySQL requires a positive row-lock timeout",
  },
  async (t) => {
    const f = await createErpFixture(t);
    const pool = createDbPool({ ...f.dbConfig, connectionLimit: 1 });
    t.after(() => pool.end());
    await pool.query("SET SESSION innodb_lock_wait_timeout=0");
    await withErpWrite({ ...f, pool }, f.actor, "sales.edit", async (c) => {
      const [[row]] = await c.query("SELECT @@SESSION.innodb_lock_wait_timeout seconds");
      assert.equal(String(row.seconds), "2");
    });
    const [[row]] = await pool.query("SELECT @@SESSION.innodb_lock_wait_timeout seconds");
    assert.equal(String(row.seconds), "0");
  },
);

test("ERP isolation setting never leaks into Website connection and exact values survive production pool", async (t) => {
  const f = await createErpFixture(t);
  const events = [];
  const pool = createDbPool(
    { ...f.dbConfig, connectionLimit: 1 },
    { observer: (event) => events.push(event) },
  );
  t.after(() => pool.end());
  const ctx = { ...f, pool };
  const isolation = async (c) => {
    const [rows] = await c.query(
      "SHOW VARIABLES WHERE Variable_name IN ('transaction_isolation','tx_isolation')",
    );
    return rows[0].Value;
  };
  const c = await pool.getConnection();
  const baseline = await isolation(c);
  c.release();
  // A consistent-read probe distinguishes transaction isolation on both engines.
  const secondRead = await withErpWrite(ctx, f.actor, "sales.edit", async (c) => {
    const [[timeout]] = await c.query("SELECT @@SESSION.innodb_lock_wait_timeout seconds");
    assert.equal(String(timeout.seconds), "2");
    await c.query("SELECT data_revision FROM erp_aggregate_control WHERE id=1");
    await f.pool.query("UPDATE erp_aggregate_control SET data_revision=data_revision+1 WHERE id=1");
    const [[row]] = await c.query("SELECT data_revision FROM erp_aggregate_control WHERE id=1");
    assert.equal(String(row.data_revision), "1");
    const [[exact]] = await c.query(
      "SELECT CAST('9007199254740993' AS UNSIGNED) id,CAST('123.4500' AS DECIMAL(18,4)) price",
    );
    assert.equal(exact.id, "9007199254740993");
    assert.equal(exact.price, "123.4500");
    return String(row.data_revision);
  });
  assert.equal(secondRead, "1");
  await withRbacWrite(pool, async (c) => assert.equal(await isolation(c), baseline));
  await assert.rejects(
    withErpWrite(ctx, f.actor, "sales.edit", async () => {
      throw new Error("rollback");
    }),
    /rollback/,
  );
  const after = await pool.getConnection();
  assert.equal(await isolation(after), baseline);
  after.release();
  assert.ok(events.some((e) => e.kind === "pool"));
  assert.ok(events.some((e) => e.kind === "query"));
  assert.ok(events.some((e) => e.kind === "lock"));
  assert.ok(events.some((e) => e.kind === "transaction" && e.outcome === "error"));
  for (const event of events) assert.ok(Number.isFinite(event.durationMs) && event.durationMs >= 0);
  assert.equal(JSON.stringify(events).includes("9007199254740993"), false);
});

test("row locks time out at the ERP bound and restore the pooled session", async (t) => {
  const f = await createErpFixture(t);
  const pool = createDbPool({ ...f.dbConfig, connectionLimit: 1 });
  t.after(() => pool.end());
  const [[before]] = await pool.query("SELECT @@SESSION.innodb_lock_wait_timeout seconds");
  const held = await f.pool.getConnection();
  await held.beginTransaction();
  await held.query("SELECT id FROM erp_aggregate_control WHERE id=1 FOR UPDATE");
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    await held.rollback();
    held.release();
  };
  const deadline = setTimeout(() => release().catch(() => {}), 2750);
  try {
    await assert.rejects(
      withRbacWrite(
        pool,
        (c) => c.query("UPDATE erp_aggregate_control SET data_revision=1 WHERE id=1"),
        {
          isolation: "READ COMMITTED",
          lockWaitSeconds: 2,
          rowLockWaitSeconds: 2,
        },
      ),
      { code: "ER_LOCK_WAIT_TIMEOUT" },
    );
  } finally {
    clearTimeout(deadline);
    await release();
  }
  const [[after]] = await pool.query("SELECT @@SESSION.innodb_lock_wait_timeout seconds");
  assert.equal(String(after.seconds), String(before.seconds));
  assert.equal(await f.scalar("SELECT data_revision FROM erp_aggregate_control"), "0");
});

test("busy named locks emit acquisition errors rather than successful lock observations", async (t) => {
  const f = await createErpFixture(t);
  const events = [];
  const pool = createDbPool(f.dbConfig, { observer: (event) => events.push(event) });
  t.after(() => pool.end());
  const held = await f.pool.getConnection();
  try {
    await held.query("SELECT GET_LOCK(CONCAT('bibi-rbac:',LEFT(SHA2(DATABASE(),256),32)),0)");
    await assert.rejects(
      withRbacWrite(pool, async () => {}, { lockWaitSeconds: 2 }),
      { code: "WRITE_BUSY" },
    );
  } finally {
    await held.query("SELECT RELEASE_LOCK(CONCAT('bibi-rbac:',LEFT(SHA2(DATABASE(),256),32)))");
    held.release();
  }
  assert.deepEqual(
    events.filter((e) => e.kind === "lock").map((e) => [e.lockPhase, e.outcome]),
    [["acquire", "error"]],
  );
  events.length = 0;
  await withRbacWrite(pool, async () => {});
  assert.deepEqual(
    events.filter((e) => e.kind === "lock").map((e) => [e.lockPhase, e.outcome]),
    [
      ["acquire", "ok"],
      ["release", "ok"],
    ],
  );
});

test("deadlock and row-lock timeout retry at most twice with measured backoff;409 never retries", async (t) => {
  const f = await createErpFixture(t);
  const events = [];
  const pool = createDbPool(f.dbConfig, { observer: (e) => events.push(e) });
  t.after(() => pool.end());
  for (const errno of [1213, 1205]) {
    let attempts = 0;
    await assert.rejects(
      withErpWrite({ ...f, pool }, f.actor, "sales.edit", async (c) => {
        attempts++;
        await c.query("UPDATE erp_aggregate_control SET data_revision=99 WHERE id=1");
        await c.query(
          `SIGNAL SQLSTATE '40001' SET MYSQL_ERRNO=${errno}, MESSAGE_TEXT='retry fixture'`,
        );
      }),
    );
    assert.equal(attempts, 3);
    assert.equal(await f.scalar("SELECT data_revision FROM erp_aggregate_control"), "0");
  }
  let attempts = 0;
  await assert.rejects(
    withErpWrite(f, f.actor, "sales.edit", async () => {
      attempts++;
      throw Object.assign(new Error("revision"), { status: 409, code: "ER_LOCK_DEADLOCK" });
    }),
    { status: 409 },
  );
  assert.equal(attempts, 1);
  assert.equal(events.filter((e) => e.kind === "retry").length, 4);
});

test("job ACL is enforced before privileged phases and capabilities expire with their transaction", async (t) => {
  const f = await createErpFixture(t);
  const jobId = randomUUID();
  await f.pool.execute("INSERT INTO erp_jobs(public_id,kind,owner_id) VALUES(?,0,?)", [
    jobId,
    f.actor.principal.id,
  ]);
  let cap;
  await withErpWrite(f, f.actor, "imports.map", async (c) => {
    cap = await authorizeErpJob(c, jobId);
    assertErpJob(c, cap);
    assert.throws(() => assertErpJob(c, { jobId }), { status: 403 });
    await assert.rejects(authorizeErpJob(c, randomUUID()), { status: 404 });
  });
  await withErpWrite(f, f.actor, "imports.map", async (c) => {
    assert.throws(() => assertErpJob(c, cap), { status: 403 });
  });
  await f.pool.query("UPDATE erp_jobs SET owner_id=NULL");
  await assert.rejects(
    withErpWrite(f, f.actor, "imports.map", (c) => authorizeErpJob(c, jobId)),
    { status: 403 },
  );
});

test("production BIGINT pool supports legacy migrations and seed locks", async (t) => {
  const f = await createErpFixture(t);
  const pool = createDbPool(f.dbConfig);
  t.after(() => pool.end());
  const { migrate } = await import("../dist/db/migrate.js");
  const { seedIdentity } = await import("../dist/db/seed.js");
  await migrate(pool, resolve("backend/migrations"));
  await seedIdentity(pool, f.secrets);
  for (const [file, fn, directory] of [
    ["profile/schema", "migrateProfiles", "profile-migrations"],
    ["visitors/schema", "migrateVisitorHistory", "visitor-migrations"],
    ["visitors/context-schema", "migrateVisitorContext", "visitor-context-migrations"],
    ["visitors/controls-schema", "migrateVisitorControls", "visitor-controls-migrations"],
    ["access-logs/schema", "migrateAccessLogs", "access-log-migrations"],
  ]) {
    const module = await import(`../dist/${file}.js`);
    await module[fn](pool, resolve("backend", directory));
  }
});
