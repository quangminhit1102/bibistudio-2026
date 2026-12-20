import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createErpFixture } from "./helpers/erp.mjs";
import { withErpRead } from "../dist/erp/read/context.js";
import { searchSkus } from "../dist/erp/read/search.js";
import { listHistory, historyFilterHash } from "../dist/erp/read/history.js";
import { readMonthly } from "../dist/erp/read/reports.js";
import { captureExport, readExportChunk } from "../dist/erp/read/export.js";
import { withErpWrite } from "../dist/erp/transaction.js";
import { applyTransition, transitionPayloadHash } from "../dist/erp/transitions.js";
const range = { from: "2026-01-01", to: "2027-01-01" };
test("product months return public report-key IDs even without a stock SKU", async (t) => {
  const f = await createErpFixture(t),
    key = randomUUID(),
    internal = "18446744073709551614";
  await f.pool.execute(
    "INSERT INTO erp_report_keys(id,public_id,raw_identity) VALUES(?,?,'report only')",
    [internal, key],
  );
  await f.pool.execute(
    "INSERT INTO erp_product_month(generation_id,report_key_id,month_start,line_subtotal,qty,order_count,data_revision) VALUES(1,?,'2026-01-01','1234567890123456.12345678','25.1234',1,0)",
    [internal],
  );
  const rows = await withErpRead(f, f.actor, f.config.jwtSecret, (c) =>
    readMonthly(c, { basis: "product", ...range }),
  );
  assert.deepEqual(rows, [
    { key, month: "2026-01-01", amount: "1234567890123456.12345678", qty: "25.1234" },
  ]);
});
test("search is exact, normalized, literal and bounded; read grants are current", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  await f.pool.execute(
    "UPDATE sales_items SET barcode='Ab_12',name_search='so % literal' WHERE id=1",
  );
  const read = (fn) => withErpRead(f, f.actor, f.config.jwtSecret, fn);
  assert.equal((await read((c) => searchSkus(c, { barcode: "Ab_12", limit: 50 }))).length, 1);
  assert.deepEqual(await read((c) => searchSkus(c, { barcode: "ab_12", limit: 50 })), []);
  assert.deepEqual(await read((c) => searchSkus(c, { barcode: "Ab_12 ", limit: 50 })), []);
  assert.equal((await read((c) => searchSkus(c, { prefix: "SỔ %", limit: 50 }))).length, 1);
  assert.deepEqual(await read((c) => searchSkus(c, { prefix: "so _", limit: 50 })), []);
  for (const field of ["archived_at", "deleted_at"]) {
    await f.pool.execute(`UPDATE sales_items SET ${field}=? WHERE id=1`, [f.clock.now()]);
    assert.deepEqual(await read((c) => searchSkus(c, { prefix: "so", limit: 50 })), []);
    await f.pool.execute(`UPDATE sales_items SET ${field}=NULL WHERE id=1`);
  }
  for (const input of [
    { prefix: "s", limit: 50 },
    { prefix: "so", limit: 51 },
    { barcode: "x", prefix: "so", limit: 1 },
  ])
    await assert.rejects(
      read((c) => searchSkus(c, input)),
      { status: 400 },
    );
  assert.deepEqual(
    await read((c) => listHistory(c, { ...range, limit: 50, cursor: null })).then((r) => r.items),
    [],
  );
  assert.deepEqual(await read((c) => readMonthly(c, { basis: "customer", ...range })), []);
  for (const filter of [
    { ...range, from: "2026-02-30T00:00:00Z" },
    { ...range, from: "2026-01-01T24:00:00Z" },
    { ...range, status: 1, customerId: f.ids.customer },
    { ...range, offset: 1 },
  ])
    await assert.rejects(
      read((c) => listHistory(c, { ...filter, limit: 50, cursor: null })),
      { status: 400 },
    );
  await assert.rejects(
    read((c) => readMonthly(c, { basis: "product", from: "2026-01-01", to: "2031-02-01" })),
    { status: 400 },
  );
  const login = await f.auth.login({ username: "user01", password: f.secrets.userPassword }),
    limited = await f.auth.authenticate(login.accessToken);
  await assert.rejects(
    withErpRead(f, limited, f.config.jwtSecret, (c) => searchSkus(c, { prefix: "so", limit: 50 })),
    { status: 403 },
  );
  const c = await f.pool.getConnection();
  try {
    await assert.rejects(searchSkus(c, { prefix: "so", limit: 50 }), { status: 403 });
  } finally {
    c.release();
  }
  let called = false;
  await assert.rejects(
    withErpRead(
      {
        ...f,
        contentCapability: { requiredMin: 8, compatibleMax: 9, migrateTarget: 8, erpWrites: false },
      },
      f.actor,
      f.config.jwtSecret,
      async () => {
        called = true;
      },
    ),
    { status: 503 },
  );
  assert.equal(called, false);
  await f.pool.execute("UPDATE refresh_token_sessions SET revoked_at=? WHERE id=?", [
    f.clock.now(),
    f.actor.sid,
  ]);
  await assert.rejects(
    read((c) => searchSkus(c, { prefix: "so", limit: 50 })),
    { status: 401 },
  );
});
test("export chunks split a single immutable version at exactly 500 lines and reject foreign/tampered cursors", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const report = await f.scalar("SELECT id FROM erp_report_keys");
  const r = {
      kind: "sale",
      action: "confirm",
      documentId: randomUUID(),
      key: randomUUID(),
      expectedRevision: 0,
      reason: "export boundary fixture",
    },
    n = {
      customerId: f.ids.customer,
      expectedCustomerRevision: 1,
      occurredAt: "2026-11-04T00:00:00Z",
      visible: true,
      status: "confirmed",
      lines: Array.from({ length: 603 }, () => ({
        salesItemId: "1",
        qty: "1",
        unitPrice: "19",
        stockPolicy: "mapped",
        reportKeyId: report,
      })),
    };
  await applyTransition(f, f.actor, { ...r, payloadHash: transitionPayloadHash(r, n) }, n);
  const filter = { ...range },
    jobId = randomUUID();
  await f.pool.execute(
    "INSERT INTO erp_jobs(public_id,kind,owner_id,filter_snapshot)VALUES(?,1,?,?)",
    [jobId, f.actor.principal.id, JSON.stringify(filter)],
  );
  const capture = () =>
    withErpWrite(f, f.actor, "reports.view", (c) =>
      captureExport(c, { jobId, filterHash: historyFilterHash(filter) }),
    );
  assert.equal(await capture(), await capture());
  const read = (fn) => withErpRead(f, f.actor, f.config.jwtSecret, fn),
    first = await read((c) => readExportChunk(c, jobId, null));
  assert.equal(first.rows.length, 500);
  assert.equal(JSON.parse(first.rows[0].customerSnapshot).name, "ERP customer");
  assert.equal(
    first.rows[0].customerSubtotal,
    await f.scalar("SELECT customer_subtotal FROM sales_order_versions"),
  );
  assert.ok(first.nextCursor);
  const second = await read((c) => readExportChunk(c, jobId, first.nextCursor));
  assert.equal(second.rows.length, 103);
  assert.equal(second.nextCursor, null);
  assert.equal(new Set([...first.rows, ...second.rows].map((row) => row.lineId)).size, 603);
  await assert.rejects(
    read((c) => readExportChunk(c, jobId, first.nextCursor.slice(0, -3) + "bad")),
    { status: 400 },
  );
  const foreign = randomUUID();
  await f.pool.execute(
    "INSERT INTO erp_jobs(public_id,kind,owner_id,filter_snapshot)VALUES(?,1,?,?)",
    [foreign, f.actor.principal.id, JSON.stringify(filter)],
  );
  await withErpWrite(f, f.actor, "reports.view", (c) =>
    captureExport(c, { jobId: foreign, filterHash: historyFilterHash(filter) }),
  );
  await assert.rejects(
    read((c) => readExportChunk(c, foreign, first.nextCursor)),
    { status: 400 },
  );
  const empty = randomUUID(),
    emptyFilter = { from: "2027-01-01", to: "2028-01-01" };
  await f.pool.execute(
    "INSERT INTO erp_jobs(public_id,kind,owner_id,filter_snapshot)VALUES(?,1,?,?)",
    [empty, f.actor.principal.id, JSON.stringify(emptyFilter)],
  );
  await withErpWrite(f, f.actor, "reports.view", (c) =>
    captureExport(c, { jobId: empty, filterHash: historyFilterHash(emptyFilter) }),
  );
  assert.deepEqual(await read((c) => readExportChunk(c, empty, null)), {
    rows: [],
    nextCursor: null,
  });
});
test("history cursor binds filters and revision; export pins old membership and versions across edits/backdate", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  await f.pool.query("ALTER TABLE sales_orders AUTO_INCREMENT = 9007199254740992");
  const report = await f.scalar("SELECT id FROM erp_report_keys");
  const requests = [];
  for (let i = 0; i < 3; i++) {
    const r = {
      kind: "sale",
      action: "confirm",
      documentId: randomUUID(),
      key: randomUUID(),
      expectedRevision: 0,
      reason: "read fixture",
    };
    const n = {
      customerId: f.ids.customer,
      expectedCustomerRevision: 1,
      occurredAt: "2026-11-04T00:00:00Z",
      visible: true,
      status: "confirmed",
      lines: [
        { salesItemId: "1", qty: "1", unitPrice: "19", stockPolicy: "mapped", reportKeyId: report },
      ],
    };
    await applyTransition(f, f.actor, { ...r, payloadHash: transitionPayloadHash(r, n) }, n);
    requests.push({ r, n });
  }
  const read = (fn) => withErpRead(f, f.actor, f.config.jwtSecret, fn),
    input = { ...range, customerId: f.ids.customer, visible: true, limit: 1, cursor: null };
  const first = await read((c) => listHistory(c, input));
  assert.ok(first.nextCursor);
  let cursor = null,
    ids = [];
  do {
    const page = await read((c) => listHistory(c, { ...input, cursor }));
    ids.push(...page.items.map((i) => i.id));
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(new Set(ids).size, 3);
  assert.equal(ids.length, 3);
  assert.deepEqual(ids, requests.map(({ r }) => r.documentId).reverse());
  await assert.rejects(
    read((c) => listHistory(c, { ...input, cursor: first.nextCursor.slice(0, -3) + "bad" })),
    { status: 400 },
  );
  await assert.rejects(
    read((c) => listHistory(c, { ...input, visible: false, cursor: first.nextCursor })),
    { status: 400 },
  );
  const filter = { ...range },
    jobId = randomUUID();
  await f.pool.execute(
    "INSERT INTO erp_jobs(public_id,kind,owner_id,filter_snapshot)VALUES(?,1,?,?)",
    [jobId, f.actor.principal.id, JSON.stringify(filter)],
  );
  const hash = historyFilterHash(filter);
  await withErpWrite(f, f.actor, "reports.view", (c) =>
    captureExport(c, { jobId, filterHash: hash }),
  );
  const before = await read((c) => readExportChunk(c, jobId, null));
  assert.equal(before.rows.length, 3);
  const versions = before.rows.map((r) => r.versionId).sort();
  const { r, n } = requests[0],
    edited = { ...n, occurredAt: "2026-02-01T00:00:00Z" },
    edit = { ...r, action: "edit", key: randomUUID(), expectedRevision: 1 };
  await read(async (c) => {
    const snapshot = await listHistory(c, { ...input, limit: 50 });
    await applyTransition(
      f,
      f.actor,
      { ...edit, payloadHash: transitionPayloadHash(edit, edited) },
      edited,
    );
    assert.deepEqual(await listHistory(c, { ...input, limit: 50 }), snapshot);
  });
  await assert.rejects(
    read((c) => listHistory(c, { ...input, cursor: first.nextCursor })),
    { status: 409 },
  );
  const after = await read((c) => readExportChunk(c, jobId, null));
  assert.deepEqual(after.rows.map((r) => r.versionId).sort(), versions);
  assert.equal((await read((c) => readMonthly(c, { basis: "customer", ...range }))).length, 2);
  await assert.rejects(
    withErpWrite(f, f.actor, "reports.view", (c) =>
      captureExport(c, { jobId, filterHash: "0".repeat(64) }),
    ),
    { status: 409 },
  );
});
