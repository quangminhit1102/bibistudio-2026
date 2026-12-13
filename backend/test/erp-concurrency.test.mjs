import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createErpFixture } from "./helpers/erp.mjs";
import { applyTransition, transitionPayloadHash } from "../dist/erp/transitions.js";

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
