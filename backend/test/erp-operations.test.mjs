import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { createErpFixture } from "./helpers/erp.mjs";
import { withErpWrite } from "../dist/erp/transaction.js";
import { findOperation, commitOperation, withErpOperation } from "../dist/erp/operations.js";
import { writeErpAudit } from "../dist/erp/audit.js";
import * as transactionProtocol from "../dist/erp/transaction.js";

async function fixture(t) {
  const f = await createErpFixture(t);
  await f.pool.query("DELETE FROM role_permissions WHERE role_id='system-user'");
  await f.pool.query("INSERT INTO role_permissions VALUES('system-user','sales.edit')");
  const login = await f.auth.login({ username: "user01", password: f.secrets.userPassword });
  return { ...f, actor: await f.auth.authenticate(login.accessToken) };
}
const input = () => ({
  key: randomUUID(),
  action: "sale.edit",
  targetId: randomUUID(),
  payloadHash: createHash("sha256").update("body").digest("hex"),
  fromRevision: 0,
  toRevision: 1,
});
const run = (f, op, work = async () => ({ total: "9007199254740993.08" })) =>
  withErpOperation(f, f.actor, "sales.edit", op, work);

test("revoked actor cannot replay committed ERP result and replay precedes stale revision checks", async (t) => {
  const f = await fixture(t);
  const op = input();
  const first = await run(f, op);
  assert.equal(first.replayed, false);
  const replay = await run(f, op, async () => {
    throw new Error("stale revision must not execute");
  });
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.result, first.result);
  await f.pool.execute("UPDATE refresh_token_sessions SET revoked_at=NOW(3) WHERE id=?", [
    f.actor.sid,
  ]);
  await assert.rejects(run(f, op), { status: 401 });
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_operations"), "1");
});

test("current permission removal blocks replay and commit even with a stale principal", async (t) => {
  const f = await fixture(t);
  const op = input();
  await run(f, op);
  await f.pool.query("DELETE FROM role_permissions WHERE role_id='system-user'");
  await assert.rejects(run(f, op), { status: 403 });
  await f.pool.query("INSERT INTO role_permissions VALUES('system-user','sales.edit')");
  const before = await f.counts();
  await assert.rejects(
    run(f, input(), async () => {
      await f.pool.query("DELETE FROM role_permissions WHERE role_id='system-user'");
      return "must not commit";
    }),
    { status: 403 },
  );
  assert.equal(
    await f.scalar("SELECT COUNT(*) FROM erp_operations"),
    String(before.erp_operations),
  );
  assert.equal(await f.scalar("SELECT COUNT(*) FROM audit_logs"), String(before.audit_logs));
});

test("same key must match hash action and target; actor keys remain isolated", async (t) => {
  const f = await fixture(t);
  const op = input();
  await run(f, op);
  for (const change of [
    { payloadHash: "b".repeat(64) },
    { action: "sale.confirm" },
    { targetId: randomUUID() },
    { targetType: 1 },
  ])
    await assert.rejects(run(f, { ...op, ...change }), {
      status: 409,
      code: "IDEMPOTENCY_CONFLICT",
    });
  const other = { ...f, actor: await createErpActor(f) };
  assert.equal((await run(other, op)).replayed, false);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_operations"), "2");
});
async function createErpActor(f) {
  const login = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
  return f.auth.authenticate(login.accessToken);
}

test("rollback commits neither operation nor audit nor business changes", async (t) => {
  const f = await fixture(t);
  const before = await f.counts();
  const op = input();
  await assert.rejects(
    withErpWrite(f, f.actor, "sales.edit", async (c) => {
      const operationId = await commitOperation(c, {
        ...op,
        actorId: f.actor.principal.id,
        result: { privateName: "private customer" },
      });
      await writeErpAudit(c, { ...op, actorId: f.actor.principal.id, operationId });
      await c.execute("UPDATE erp_aggregate_control SET data_revision=1 WHERE id=1");
      throw new Error("cancel");
    }),
    /cancel/,
  );
  assert.deepEqual(await f.counts(), before);
  assert.equal(await f.scalar("SELECT data_revision FROM erp_aggregate_control"), "0");
});

test("expired results and tombstones never rerun; JSON null remains replayable", async (t) => {
  const f = await fixture(t);
  for (const compact of [false, true]) {
    const op = input();
    await run(f, op);
    await f.pool.execute(
      compact
        ? "UPDATE erp_operations SET tombstone=1,result=NULL WHERE client_key=?"
        : "UPDATE erp_operations SET result_expires_at='2000-01-01' WHERE client_key=?",
      [op.key],
    );
    await assert.rejects(
      run(f, op, async () => {
        assert.fail("must not rerun");
      }),
      { status: 409, code: "OPERATION_RESULT_EXPIRED" },
    );
  }
  const op = input();
  await run(f, op, async () => null);
  assert.deepEqual(await run(f, op), { replayed: true, result: null });
});

test("raw connections forged actors expired capabilities and invalid input fail closed", async (t) => {
  const f = await fixture(t);
  const op = input();
  const c = await f.pool.getConnection();
  try {
    await assert.rejects(findOperation(c, f.actor.principal.id, op.key, op.payloadHash, op), {
      status: 403,
    });
  } finally {
    c.release();
  }
  let expired;
  await withErpWrite(f, f.actor, "sales.edit", async (c) => {
    expired = c;
    assert.equal(await findOperation(c, f.actor.principal.id, op.key, op.payloadHash, op), null);
    await assert.rejects(commitOperation(c, { ...op, actorId: randomUUID(), result: null }), {
      status: 403,
    });
  });
  await assert.rejects(findOperation(expired, f.actor.principal.id, op.key, op.payloadHash, op), {
    status: 403,
  });
  for (const change of [
    { key: "" },
    { payloadHash: "" },
    { targetId: "" },
    { action: "" },
    { fromRevision: -1 },
  ])
    await assert.rejects(run(f, { ...op, ...change }), { status: 400 });
});

test("duplicate concurrent commands have one business effect and identifier-only audit", async (t) => {
  const f = await fixture(t);
  const op = input();
  const work = async (c) => {
    await c.execute("UPDATE erp_aggregate_control SET data_revision=data_revision+1 WHERE id=1");
    return { privateCustomer: "private customer", total: "0.08" };
  };
  const results = await Promise.all([run(f, op, work), run(f, op, work)]);
  assert.deepEqual(results.map((r) => r.replayed).sort(), [false, true]);
  assert.equal(await f.scalar("SELECT data_revision FROM erp_aggregate_control"), "1");
  const rows = await f.rows("SELECT metadata FROM audit_logs WHERE action='erp.sale.edit'");
  assert.equal(rows.length, 1);
  const metadata =
    typeof rows[0].metadata === "string" ? JSON.parse(rows[0].metadata) : rows[0].metadata;
  assert.deepEqual(Object.keys(metadata).sort(), ["fromRevision", "operationId", "toRevision"]);
  assert.equal(JSON.stringify(metadata).includes("private customer"), false);
});

test("retry uses the original operation key and rolls back its first business attempt", async (t) => {
  const f = await fixture(t);
  const op = input();
  const original = { ...op };
  let attempts = 0;
  const result = await run(f, op, async (c) => {
    attempts++;
    await c.query("UPDATE erp_aggregate_control SET data_revision=data_revision+1 WHERE id=1");
    if (attempts === 1) {
      op.key = randomUUID();
      await c.query("SIGNAL SQLSTATE '40001' SET MYSQL_ERRNO=1213, MESSAGE_TEXT='retry fixture'");
    }
    return { total: "0.08" };
  });
  assert.equal(attempts, 2);
  assert.equal(result.replayed, false);
  assert.equal((await run(f, original)).replayed, true);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_operations"), "1");
  assert.equal(await f.scalar("SELECT data_revision FROM erp_aggregate_control"), "1");
});

test("an operation cannot commit without its originating audit", async (t) => {
  const f = await fixture(t);
  const before = await f.counts();
  await assert.rejects(
    withErpWrite(f, f.actor, "sales.edit", async (c) => {
      await c.query("UPDATE erp_aggregate_control SET data_revision=1 WHERE id=1");
      await commitOperation(c, { ...input(), actorId: f.actor.principal.id, result: null });
    }),
    { code: "OPERATION_AUDIT_REQUIRED" },
  );
  assert.deepEqual(await f.counts(), before);
  assert.equal(await f.scalar("SELECT data_revision FROM erp_aggregate_control"), "0");
});

test("callers cannot complete an audit without inserting it through the audit writer", async (t) => {
  const f = await fixture(t);
  const before = await f.counts();
  await assert.rejects(
    withErpWrite(f, f.actor, "sales.edit", async (c) => {
      const op = input();
      const operationId = await commitOperation(c, {
        ...op,
        actorId: f.actor.principal.id,
        result: null,
      });
      transactionProtocol.beginErpAudit?.(c, {
        ...op,
        actorId: f.actor.principal.id,
        operationId,
      })?.();
    }),
    { code: "OPERATION_AUDIT_REQUIRED" },
  );
  assert.deepEqual(await f.counts(), before);
  assert.equal(transactionProtocol.beginErpAudit, undefined);
});

test("callers cannot re-register an already audited operation in a later transaction", async (t) => {
  const f = await fixture(t);
  const op = input();
  let operationId;
  await withErpWrite(f, f.actor, "sales.edit", async (c) => {
    operationId = await commitOperation(c, { ...op, actorId: f.actor.principal.id, result: null });
    await writeErpAudit(c, { ...op, actorId: f.actor.principal.id, operationId });
  });
  const before = await f.counts();
  await assert.rejects(
    withErpWrite(f, f.actor, "sales.edit", async (c) => {
      const audit = { ...op, actorId: f.actor.principal.id, operationId };
      transactionProtocol.registerErpOperation?.(c, audit);
      await writeErpAudit(c, audit);
    }),
    { code: "OPERATION_AUDIT_CONFLICT" },
  );
  assert.deepEqual(await f.counts(), before);
  assert.equal(transactionProtocol.registerErpOperation, undefined);
});

test("exactly one audit belongs to the operation's originating transaction", async (t) => {
  const f = await fixture(t);
  const op = input();
  let operationId;
  await withErpWrite(f, f.actor, "sales.edit", async (c) => {
    operationId = await commitOperation(c, { ...op, actorId: f.actor.principal.id, result: null });
    const audit = { ...op, actorId: f.actor.principal.id, operationId };
    await assert.rejects(writeErpAudit(c, { ...audit, toRevision: 2 }), {
      code: "OPERATION_AUDIT_CONFLICT",
    });
    await writeErpAudit(c, audit);
    await assert.rejects(writeErpAudit(c, audit), { code: "OPERATION_AUDIT_CONFLICT" });
  });
  await assert.rejects(
    withErpWrite(f, f.actor, "sales.edit", (c) =>
      writeErpAudit(c, { ...op, actorId: f.actor.principal.id, operationId }),
    ),
    { code: "OPERATION_AUDIT_CONFLICT" },
  );
  assert.equal(await f.scalar("SELECT COUNT(*) FROM audit_logs WHERE action='erp.sale.edit'"), "1");
});

test("replay lookup requires complete identity even with a matching key and hash", async (t) => {
  const f = await fixture(t);
  const op = input();
  await run(f, op);
  await withErpWrite(f, f.actor, "sales.edit", async (c) => {
    await assert.rejects(findOperation(c, f.actor.principal.id, op.key, op.payloadHash), {
      code: "INVALID_OPERATION",
    });
    for (const change of [
      { action: "sale.confirm" },
      { targetId: randomUUID() },
      { targetType: 1 },
    ])
      await assert.rejects(
        findOperation(c, f.actor.principal.id, op.key, op.payloadHash, { ...op, ...change }),
        { code: "IDEMPOTENCY_CONFLICT" },
      );
  });
});

test("only lossless JSON results commit and valid results replay identically", async (t) => {
  const f = await fixture(t);
  const before = await f.counts();
  for (const result of [
    new Date(),
    NaN,
    Infinity,
    undefined,
    { value: undefined },
    [undefined],
    -0,
    1n,
    new Map(),
    { nested: [NaN] },
  ])
    await assert.rejects(
      run(f, input(), async (c) => {
        await c.query("UPDATE erp_aggregate_control SET data_revision=1 WHERE id=1");
        return result;
      }),
      { code: "INVALID_OPERATION" },
    );
  assert.deepEqual(await f.counts(), before);
  assert.equal(await f.scalar("SELECT data_revision FROM erp_aggregate_control"), "0");
  for (const result of [null, {}, [], "", false, 0, { nested: [true, "9007199254740993", null] }]) {
    const op = input();
    assert.deepEqual((await run(f, op, async () => result)).result, result);
    assert.deepEqual((await run(f, op)).result, result);
  }
});

test("concurrent audit calls cannot double-write and swallowed audit failures still roll back", async (t) => {
  const f = await fixture(t);
  await withErpWrite(f, f.actor, "sales.edit", async (c) => {
    const op = input();
    const operationId = await commitOperation(c, {
      ...op,
      actorId: f.actor.principal.id,
      result: null,
    });
    const audit = { ...op, actorId: f.actor.principal.id, operationId };
    const results = await Promise.allSettled([writeErpAudit(c, audit), writeErpAudit(c, audit)]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(
      results.find((result) => result.status === "rejected").reason.code,
      "OPERATION_AUDIT_CONFLICT",
    );
  });
  const before = await f.counts();
  await assert.rejects(
    withErpWrite(f, f.actor, "sales.edit", async (c) => {
      const op = input();
      const operationId = await commitOperation(c, {
        ...op,
        actorId: f.actor.principal.id,
        result: null,
      });
      const execute = c.execute;
      c.execute = async (sql, values) => {
        if (sql.startsWith("INSERT INTO audit_logs")) throw new Error("audit persistence failed");
        return execute.call(c, sql, values);
      };
      try {
        await assert.rejects(
          writeErpAudit(c, { ...op, actorId: f.actor.principal.id, operationId }),
          /audit persistence failed/,
        );
      } finally {
        c.execute = execute;
      }
    }),
    { code: "OPERATION_AUDIT_REQUIRED" },
  );
  assert.deepEqual(await f.counts(), before);
});
