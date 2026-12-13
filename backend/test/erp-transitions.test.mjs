import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createErpFixture } from "./helpers/erp.mjs";
import { applyTransition, transitionPayloadHash } from "../dist/erp/transitions.js";

async function fixture(t) {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const report = await f.scalar("SELECT id FROM erp_report_keys WHERE sales_item_id=1");
  const next = {
    customerId: f.ids.customer,
    occurredAt: "2026-11-04T00:00:00.000Z",
    visible: true,
    status: "confirmed",
    lines: [
      { salesItemId: "1", qty: "4", unitPrice: "19", stockPolicy: "mapped", reportKeyId: report },
    ],
  };
  const request = {
    kind: "sale",
    key: randomUUID(),
    action: "confirm",
    documentId: randomUUID(),
    expectedRevision: 0,
    reason: "test posting",
  };
  const run = async (r = request, n = next, actor = f.actor) =>
    applyTransition(f, actor, { ...r, payloadHash: transitionPayloadHash(r, n) }, n);
  return { ...f, next, request, run };
}

test("sale4 hide edit7 hidden unhide void posts exactly once", async (t) => {
  const f = await fixture(t);
  const deltas = [];
  let next = structuredClone(f.next);
  let result = await f.run();
  deltas.push(result.movements[0].qty);
  const first = result;
  assert.equal((await f.run()).operationId, first.operationId);
  assert.equal((await f.run()).replayed, true);
  for (const action of ["hide", "edit", "unhide", "void"]) {
    if (action === "hide") next.visible = false;
    if (action === "edit") next.lines[0].qty = "7";
    if (action === "unhide") next.visible = true;
    if (action === "void") next.status = "void";
    result = await f.run(
      { ...f.request, action, key: randomUUID(), expectedRevision: result.revision },
      next,
    );
    deltas.push(result.movements[0]?.qty ?? "0");
  }
  assert.deepEqual(deltas, ["-4", "4", "0", "-7", "7"]);
  assert.equal(
    await f.scalar("SELECT on_hand FROM erp_stock_balances WHERE sales_item_id=1"),
    "10.0000",
  );
  assert.equal(await f.scalar("SELECT COUNT(*) FROM stock_movements"), "4");
  const repeat = await f.run(
    { ...f.request, action: "void", key: randomUUID(), expectedRevision: result.revision },
    next,
  );
  assert.deepEqual(repeat.movements, []);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM stock_movements"), "4");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_order_versions"), "6");
  assert.equal(await f.scalar("SELECT qty FROM sales_line_versions ORDER BY id LIMIT 1"), "4.0000");
  assert.equal(
    await f.scalar("SELECT vat_amount FROM sales_order_versions ORDER BY id LIMIT 1"),
    "6.0800000000",
  );
  assert.equal(await f.scalar("SELECT COUNT(*) FROM audit_logs WHERE action LIKE 'erp.%'"), "6");
});

test("two lines share SKU and enforce net stock", async (t) => {
  const f = await fixture(t);
  const next = {
    ...f.next,
    lines: [
      { ...f.next.lines[0], qty: "6" },
      { ...f.next.lines[0], qty: "6" },
    ],
  };
  const auth = f.auth;
  const user = await f.scalar("SELECT id FROM users WHERE username='user01'");
  const role = randomUUID();
  await f.pool.execute("INSERT INTO roles(id,name,full_access) VALUES(?,'sale-only',0)", [role]);
  await f.pool.execute("INSERT INTO user_roles(user_id,role_id) VALUES(?,?)", [user, role]);
  await f.pool.execute(
    "INSERT INTO role_permissions(role_id,permission_id) SELECT ?,id FROM permissions WHERE code='sales.confirm'",
    [role],
  );
  const login = await auth.login({ username: "user01", password: f.secrets.userPassword });
  const actor = await auth.authenticate(login.accessToken);
  const before = await f.counts();
  await assert.rejects(
    f.run(f.request, { ...f.next, lines: [{ ...f.next.lines[0], unitPrice: "17" }] }, actor),
    { code: "PRICE_OVERRIDE_REQUIRED" },
  );
  await assert.rejects(f.run(f.request, { ...f.next, visible: false }, actor), { status: 403 });
  await assert.rejects(f.run(f.request, next, actor), { code: "STOCK_CONFLICT" });
  assert.deepEqual(await f.counts(), before);
  const override = await f.run(f.request, next);
  assert.deepEqual(override.movements, [{ salesItemId: "1", qty: "-12" }]);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM stock_movements"), "1");
  assert.equal(
    await f.scalar("SELECT SUM(allocated_delta) FROM sale_movement_allocations"),
    "-12.0000",
  );
});

test("SKU replacement allocates both versions and preserves posting-time balances", async (t) => {
  const f = await fixture(t);
  await f.pool.execute(
    "INSERT INTO sales_items(id,public_id,name,name_search,default_price,active) VALUES(2,?,'Second','second',19,1)",
    [randomUUID()],
  );
  await f.pool.execute(
    "INSERT INTO erp_report_keys(public_id,raw_identity,sales_item_id) VALUES(?,'second',2)",
    [randomUUID()],
  );
  const report = await f.scalar("SELECT id FROM erp_report_keys WHERE sales_item_id=2");
  const first = await f.run();
  const next = {
    ...f.next,
    occurredAt: "2025-01-01T00:00:00Z",
    lines: [{ ...f.next.lines[0], salesItemId: "2", reportKeyId: report, qty: "3" }],
  };
  const edit = await f.run(
    { ...f.request, key: randomUUID(), action: "edit", expectedRevision: 1 },
    next,
  );
  assert.deepEqual(edit.movements, [
    { salesItemId: "1", qty: "4" },
    { salesItemId: "2", qty: "-3" },
  ]);
  assert.equal(first.dataRevision, "1");
  assert.equal(edit.dataRevision, "2");
  const [rows] = await f.pool.query(
    "SELECT delta,stock_before,stock_after,occurred_at,posted_at FROM stock_movements WHERE sales_item_id=1 ORDER BY created_at,id",
  );
  assert.equal(rows.length, 2);
  assert.equal(
    await f.scalar("SELECT on_hand FROM erp_stock_balances WHERE sales_item_id=1"),
    "10.0000",
  );
  assert.equal(
    await f.scalar("SELECT COUNT(*) FROM sale_movement_allocations WHERE version_role=0"),
    "1",
  );
  assert.equal(
    await f.scalar("SELECT COUNT(*) FROM stock_movements WHERE occurred_at<posted_at"),
    "2",
  );
});

test("receipt confirms and voids and signed adjustments use their typed allocations", async (t) => {
  const f = await fixture(t);
  const receipt = { ...f.request, kind: "receipt", action: "receipt_confirm" };
  let result = await f.run(receipt);
  assert.equal(result.movements[0].qty, "4");
  result = await f.run(
    { ...receipt, action: "receipt_void", expectedRevision: 1, key: randomUUID() },
    { ...f.next, status: "void" },
  );
  assert.equal(result.movements[0].qty, "-4");
  const adjust = {
    ...f.request,
    kind: "adjustment",
    action: "adjust",
    documentId: randomUUID(),
    key: randomUUID(),
  };
  const next = { ...f.next, customerId: null, lines: [{ salesItemId: "1", delta: "-1.125" }] };
  const adjustment = await f.run(adjust, next);
  assert.equal(adjustment.movements[0].qty, "-1.125");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM adjustment_movement_allocations"), "1");
  await assert.rejects(
    f.run(
      { ...adjust, expectedRevision: 1, key: randomUUID() },
      { ...next, lines: [...next.lines, { salesItemId: "1", delta: "1" }] },
    ),
    { status: 400 },
  );
  const voided = await f.run(
    { ...adjust, action: "void", expectedRevision: 1, key: randomUUID() },
    { ...next, status: "void" },
  );
  assert.equal(voided.movements[0].qty, "1.125");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM receipt_movement_allocations"), "2");
});

test("native empty zero and import exceptions fail closed with no side effects", async (t) => {
  const f = await fixture(t);
  const before = await f.counts();
  for (const next of [
    { ...f.next, lines: [null] },
    { ...f.next, occurredAt: "2026-02-30T00:00:00Z" },
    { ...f.next, lines: [] },
    { ...f.next, customerId: null },
    { ...f.next, lines: [{ ...f.next.lines[0], qty: "0" }] },
    { ...f.next, lines: [{ ...f.next.lines[0], unitPrice: "0" }] },
    {
      ...f.next,
      lines: [{ ...f.next.lines[0], salesItemId: null, stockPolicy: "approved_report_only" }],
    },
    { ...f.next, lines: [{ ...f.next.lines[0], qty: "1e2" }] },
  ])
    await assert.rejects(f.run(f.request, next), { status: 400 });
  await assert.rejects(
    f.run(
      { ...f.request, kind: "receipt", action: "receipt_confirm" },
      {
        ...f.next,
        lines: [{ ...f.next.lines[0], qty: "0", nonPosting: true, approvalRef: "invented" }],
      },
    ),
    { status: 400 },
  );
  assert.deepEqual(await f.counts(), before);
});

test("stale revisions graph violations missing references and forged hashes roll back", async (t) => {
  const f = await fixture(t);
  await f.run();
  const before = await f.counts();
  await assert.rejects(f.run({ ...f.request, key: randomUUID() }), { status: 409 });
  await assert.rejects(
    f.run({ ...f.request, key: randomUUID(), action: "confirm", expectedRevision: 1 }),
    { status: 409 },
  );
  await assert.rejects(
    f.run(
      { ...f.request, key: randomUUID(), action: "edit", expectedRevision: 1 },
      { ...f.next, lines: [{ ...f.next.lines[0], salesItemId: "9999" }] },
    ),
    { status: 404 },
  );
  await assert.rejects(
    f.run(
      { ...f.request, key: randomUUID(), action: "edit", expectedRevision: 1 },
      { ...f.next, lines: [{ ...f.next.lines[0], reportKeyId: "9999" }] },
    ),
    { status: 404 },
  );
  await assert.rejects(
    applyTransition(f, f.actor, { ...f.request, payloadHash: "0".repeat(64) }, f.next),
    { status: 400 },
  );
  assert.deepEqual(await f.counts(), before);
});

test("customer switches preserve prices and old snapshots survive soft deletion", async (t) => {
  const f = await fixture(t);
  await f.run();
  const customer = randomUUID();
  await f.pool.execute(
    "INSERT INTO customers(id,code,name,kind,vat_enabled,created_at,updated_at) VALUES(?,'OTHER','Other','individual',0,NOW(3),NOW(3))",
    [customer],
  );
  const next = {
    ...f.next,
    customerId: customer,
    lines: [{ ...f.next.lines[0], unitPrice: "99" }],
  };
  await f.run({ ...f.request, action: "edit", expectedRevision: 1, key: randomUUID() }, next);
  assert.equal(
    await f.scalar("SELECT unit_price FROM sales_line_versions ORDER BY id DESC LIMIT 1"),
    "19.0000",
  );
  await f.pool.query("UPDATE sales_items SET deleted_at=NOW(3),name='Changed' WHERE id=1");
  await f.pool.query("UPDATE customers SET deleted_at=NOW(3) WHERE id=?", [customer]);
  await f.run(
    { ...f.request, action: "void", expectedRevision: 2, key: randomUUID() },
    { ...next, status: "void" },
  );
  assert.equal(
    await f.scalar("SELECT name_snapshot FROM sales_line_versions ORDER BY id DESC LIMIT 1"),
    "Sổ tay",
  );
  assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_order_versions"), "3");
});

test("code suffix expands and BIGINT document identities stay exact", async (t) => {
  const f = await fixture(t);
  await f.pool.query("ALTER TABLE sales_orders AUTO_INCREMENT=9007199254740993");
  await f.pool.query("INSERT INTO erp_sequences VALUES(0,'202611',10000)");
  await f.pool.query("UPDATE erp_aggregate_control SET data_revision=9007199254740993");
  const result = await f.run();
  assert.equal(result.dataRevision, "9007199254740994");
  assert.equal(await f.scalar("SELECT id FROM sales_orders"), "9007199254740993");
  assert.equal(await f.scalar("SELECT code FROM sales_orders"), "PGH-202611-10000");
  assert.equal(await f.scalar("SELECT order_id FROM stock_movements"), "9007199254740993");
});

async function approve(f, doc, id) {
  const dataset = randomUUID();
  const business = await f.scalar(
    `SELECT business_identity FROM ${doc === "receipt_id" ? "stock_receipts" : "sales_orders"} WHERE id=?`,
    [id],
  );
  const batch = randomUUID(),
    row = randomUUID();
  await f.pool.execute(
    "INSERT INTO import_batches(file_version_id,dataset_id,file_sha256,source_version,importer_version,mapping_version,manifest_sha256,owner_id,preflight,approval,published_at) VALUES(?,?,'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','1','1','1','bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',?,'{}','{}',?)",
    [batch, dataset, f.actor.principal.id, f.clock.now()],
  );
  await f.pool.execute(
    "INSERT INTO import_rows(public_id,batch_id,sheet,row_no,kind,fingerprint,raw_part_hash,payload) SELECT ?,id,'source',1,0,REPEAT('a',64),REPEAT('b',64),'{}' FROM import_batches WHERE file_version_id=?",
    [row, batch],
  );
  await f.pool.execute(
    `INSERT INTO legacy_mappings(public_id,dataset_id,business_id,source_version,mapping_version,source_row_id,entity_type,raw_identity,fingerprint,${doc},approved_by,approved_at,reason,evidence) SELECT ?,?,?, '1','1',id,0,'approved',REPEAT('a',64),?,?,?,'reviewed','{}' FROM import_rows WHERE public_id=?`,
    [randomUUID(), dataset, business, id, f.actor.principal.id, f.clock.now(), row],
  );
}

test("receipt zero evidence is nonposting and requires approved persisted lineage", async (t) => {
  const f = await fixture(t),
    documentId = randomUUID();
  await f.pool.execute(
    "INSERT INTO stock_receipts(public_id,business_identity,code,source,created_by) VALUES(?,?,'IMPORTED-ZERO',1,?)",
    [documentId, documentId, f.actor.principal.id],
  );
  const id = await f.scalar("SELECT id FROM stock_receipts");
  await f.pool.execute(
    "INSERT INTO receipt_versions(public_id,receipt_id,revision,status,occurred_at,non_posting,approval_ref,field_provenance,reason) VALUES(?,?,1,0,?,1,'approved-zero','{}','evidence')",
    [randomUUID(), id, f.clock.now()],
  );
  const v = await f.scalar("SELECT id FROM receipt_versions");
  await f.pool.execute(
    "INSERT INTO receipt_line_versions(public_id,version_id,receipt_id,line_no,sales_item_id,qty,non_posting,approval_ref,name_snapshot,field_provenance) VALUES(?,?,?,1,1,0,1,'approved-zero','Zero evidence','{}')",
    [randomUUID(), v, id],
  );
  await f.pool.execute("UPDATE stock_receipts SET current_version_id=?,revision=1 WHERE id=?", [
    v,
    id,
  ]);
  const r = {
    ...f.request,
    kind: "receipt",
    action: "receipt_confirm",
    documentId,
    expectedRevision: 1,
  };
  const next = { ...f.next, lines: [{ ...f.next.lines[0], qty: "0" }] };
  await assert.rejects(f.run(r, next), { code: "IMPORT_LINEAGE_REQUIRED" });
  await approve(f, "receipt_id", id);
  const result = await f.run(r, next);
  assert.deepEqual(result.movements, []);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM stock_movements"), "0");
  assert.equal(
    await f.scalar("SELECT qty FROM receipt_line_versions ORDER BY id DESC LIMIT 1"),
    "0.0000",
  );
});

test("typed allocation FKs reject the wrong document line and version", async (t) => {
  const f = await fixture(t);
  await f.run();
  await f.run({ ...f.request, key: randomUUID(), documentId: randomUUID() });
  const [rows] = await f.pool.query("SELECT * FROM sale_movement_allocations ORDER BY movement_id");
  const a = rows[0],
    b = rows[1];
  for (const [column, value] of [
    ["order_id", b.order_id],
    ["sales_line_version_id", b.sales_line_version_id],
    ["version_id", b.version_id],
    ["version_role", 0],
    ["sales_item_id", "9999"],
  ]) {
    await assert.rejects(
      f.pool.execute(`UPDATE sale_movement_allocations SET ${column}=? WHERE movement_id=?`, [
        value,
        a.movement_id,
      ]),
      { code: "ER_NO_REFERENCED_ROW_2" },
    );
  }
  assert.equal(await f.scalar("SELECT COUNT(*) FROM sale_movement_allocations"), "2");
});

test("audit failure rolls back versions movements balances operations and revision", async (t) => {
  const f = await fixture(t);
  const before = await f.counts();
  await f.pool.query(
    "CREATE TRIGGER reject_transition_audit BEFORE INSERT ON audit_logs FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='injected audit failure'",
  );
  await assert.rejects(f.run(), /injected audit failure/);
  assert.deepEqual(await f.counts(), before);
  assert.equal(
    await f.scalar("SELECT on_hand FROM erp_stock_balances WHERE sales_item_id=1"),
    "10.0000",
  );
  assert.equal(await f.scalar("SELECT data_revision FROM erp_aggregate_control"), "0");
});

test("draft confirm preserves legacy product reservations and zero-net edits do not post", async (t) => {
  const f = await fixture(t);
  const products = await f.rows("SELECT id,stock,reserved FROM products ORDER BY id");
  await f.run({ ...f.request, action: "edit" }, { ...f.next, status: "draft" });
  assert.equal(await f.scalar("SELECT COUNT(*) FROM stock_movements"), "0");
  await f.run({ ...f.request, key: randomUUID(), expectedRevision: 1 });
  await f.run({ ...f.request, action: "edit", key: randomUUID(), expectedRevision: 2 });
  assert.equal(await f.scalar("SELECT COUNT(*) FROM stock_movements"), "1");
  assert.deepEqual(await f.rows("SELECT id,stock,reserved FROM products ORDER BY id"), products);
});

test("approved report-only unmatched customer snapshots never create stock effects", async (t) => {
  const f = await fixture(t);
  const next = { ...f.next, visible: false };
  await f.run(f.request, next);
  await f.pool.query(
    "UPDATE sales_orders SET source=1,business_identity=public_id,customer_id=NULL",
  );
  await f.pool.query(
    'UPDATE sales_order_versions SET customer_id=NULL,customer_snapshot=\'{"name":"Unmatched Excel"}\',approval_ref=\'reviewed\',field_provenance=\'{"source":"excel"}\'',
  );
  await f.pool.execute(
    "INSERT INTO erp_report_keys(public_id,raw_identity) VALUES(?,'report-only-approved')",
    [randomUUID()],
  );
  const key = await f.scalar(
    "SELECT id FROM erp_report_keys WHERE raw_identity='report-only-approved'",
  );
  await f.pool.execute(
    "UPDATE sales_line_versions SET sales_item_id=NULL,stock_policy=2,report_key_id=?",
    [key],
  );
  const id = await f.scalar("SELECT id FROM sales_orders");
  const r = { ...f.request, action: "unhide", key: randomUUID(), expectedRevision: 1 };
  await assert.rejects(f.run(r, f.next), { code: "IMPORT_LINEAGE_REQUIRED" });
  await approve(f, "order_id", id);
  const result = await f.run(r, f.next);
  assert.deepEqual(result.movements, []);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM stock_movements"), "0");
  assert.equal(
    await f.scalar("SELECT COUNT(*) FROM sales_order_versions WHERE customer_id IS NULL"),
    "2",
  );
});

test("receipt void applies the same aggregate negative-stock guard and visibility edits require their action", async (t) => {
  const f = await fixture(t);
  const receipt = {
    ...f.request,
    key: randomUUID(),
    documentId: randomUUID(),
    kind: "receipt",
    action: "receipt_confirm",
  };
  await f.run(receipt);
  await f.run(f.request, { ...f.next, lines: [{ ...f.next.lines[0], qty: "12" }] });
  const user = await f.scalar("SELECT id FROM users WHERE username='user01'");
  const role = randomUUID();
  await f.pool.execute("INSERT INTO roles(id,name) VALUES(?,'void only')", [role]);
  await f.pool.execute("INSERT INTO user_roles VALUES(?,?)", [user, role]);
  await f.pool.execute("INSERT INTO role_permissions VALUES(?,'stock.void')", [role]);
  const login = await f.auth.login({ username: "user01", password: f.secrets.userPassword });
  const actor = await f.auth.authenticate(login.accessToken);
  const before = await f.counts();
  await assert.rejects(
    f.run(
      { ...receipt, action: "receipt_void", key: randomUUID(), expectedRevision: 1 },
      { ...f.next, status: "void" },
      actor,
    ),
    { code: "STOCK_CONFLICT" },
  );
  await assert.rejects(
    f.run(
      { ...f.request, action: "edit", key: randomUUID(), expectedRevision: 1 },
      { ...f.next, visible: false },
    ),
    { status: 409 },
  );
  assert.deepEqual(await f.counts(), before);
  assert.equal(
    await f.scalar("SELECT on_hand FROM erp_stock_balances WHERE sales_item_id=1"),
    "2.0000",
  );
});
