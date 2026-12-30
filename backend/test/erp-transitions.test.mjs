import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createErpFixture } from "./helpers/erp.mjs";
import { applyTransition, transitionPayloadHash } from "../dist/erp/transitions.js";
import { withErpWrite, commitOperation } from "../dist/erp/transaction.js";
import { applyStockDelta } from "../dist/erp/stock.js";
import { withErpRead } from "../dist/erp/read/context.js";
import { listHistory } from "../dist/erp/read/history.js";

async function fixture(t) {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const report = await f.scalar("SELECT id FROM erp_report_keys WHERE sales_item_id=1");
  const next = {
    customerId: f.ids.customer,
    expectedCustomerRevision: 1,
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

test("sales select only active undeleted ERP customers", async (t) => {
  const f = await fixture(t);
  for (const [source, active, deleted] of [
    ["legacy_internal", 1, false],
    ["erp_native", 0, false],
    ["excel_import", 1, true],
  ]) {
    await f.pool.execute(
      "UPDATE customers SET code_provenance=?,active=?,deleted_at=IF(?,NOW(3),NULL)",
      [source, active, deleted],
    );
    await assert.rejects(f.run(), { status: 404 });
  }
  await f.pool.query("UPDATE customers SET deleted_at=NULL");
  await f.run();
  await f.pool.query("UPDATE customers SET active=0");
  const history = await withErpRead(f, f.actor, f.config.jwtSecret, (c) =>
    listHistory(c, {
      customerId: f.ids.customer,
      from: "2026-11-01",
      to: "2026-12-01",
      limit: 50,
      cursor: null,
    }),
  );
  assert.deepEqual(
    history.items.map((row) => row.id),
    [f.request.documentId],
  );
});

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

test("duplicate sale lines issue only available stock and edits return only the issued quantity", async (t) => {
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
  const approved = { ...next, allowNegative: true };
  const override = await f.run(f.request, approved);
  assert.deepEqual(override.movements, [{ salesItemId: "1", qty: "-10" }]);
  assert.deepEqual((await f.run(f.request, approved)).movements, override.movements);
  assert.equal(await f.scalar("SELECT on_hand FROM erp_stock_balances"), "0.0000");
  assert.equal(await f.scalar("SELECT SUM(qty) FROM sales_line_versions"), "12.0000");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM stock_movements"), "1");
  assert.equal(
    await f.scalar("SELECT SUM(allocated_delta) FROM sale_movement_allocations"),
    "-10.0000",
  );
  const edited = await f.run(
    { ...f.request, key: randomUUID(), action: "edit", expectedRevision: 1 },
    f.next,
  );
  assert.deepEqual(edited.movements, [{ salesItemId: "1", qty: "6" }]);
  const voided = await f.run(
    { ...f.request, key: randomUUID(), action: "void", expectedRevision: 2 },
    { ...f.next, status: "void" },
  );
  assert.deepEqual(voided.movements, [{ salesItemId: "1", qty: "4" }]);
  assert.equal(await f.scalar("SELECT on_hand FROM erp_stock_balances"), "10.0000");
  assert.equal(
    await f.scalar("SELECT SUM(allocated_delta) FROM sale_movement_allocations"),
    "0.0000",
  );
});

test("a sale confirmed at zero stock cannot return stock on void", async (t) => {
  const f = await fixture(t);
  await f.pool.query("UPDATE erp_stock_balances SET on_hand=0");
  const posted = await f.run(f.request, { ...f.next, allowNegative: true });
  assert.deepEqual(posted.movements, []);
  assert.equal(await f.scalar("SELECT SUM(qty) FROM erp_product_month"), "4.0000");
  const voided = await f.run(
    { ...f.request, key: randomUUID(), action: "void", expectedRevision: 1 },
    { ...f.next, status: "void" },
  );
  assert.deepEqual(voided.movements, []);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM stock_movements"), "0");
  assert.equal(await f.scalar("SELECT on_hand FROM erp_stock_balances"), "0.0000");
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
  await f.pool.execute(
    "INSERT INTO erp_stock_balances(generation_id,sales_item_id,on_hand,data_revision) VALUES(1,2,3,0)",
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
    "INSERT INTO customers(id,code,name,kind,code_provenance,vat_enabled,created_at,updated_at) VALUES(?,'OTHER','Other','individual','erp_native',0,NOW(3),NOW(3))",
    [customer],
  );
  const next = {
    ...f.next,
    customerId: customer,
    lines: [
      {
        ...f.next.lines[0],
        unitPrice: "99",
        sourceLineId: await f.scalar(
          "SELECT public_id FROM sales_line_versions ORDER BY id DESC LIMIT 1",
        ),
      },
    ],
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

test("customer switch keeps survivor price by source line UUID, never duplicate-SKU position", async (t) => {
  const f = await fixture(t),
    customer = randomUUID();
  await f.pool.execute(
    "INSERT INTO customers(id,code,name,kind,code_provenance,vat_enabled,created_at,updated_at) VALUES(?,'SWITCH','Switch','individual','erp_native',0,NOW(3),NOW(3))",
    [customer],
  );
  const next = {
    ...f.next,
    lines: [
      { ...f.next.lines[0], qty: "1", unitPrice: "10" },
      { ...f.next.lines[0], qty: "1", unitPrice: "12" },
    ],
  };
  await f.run(f.request, next);
  const old = await f.rows(
    "SELECT public_id,unit_price,quote_snapshot FROM sales_line_versions ORDER BY line_no",
  );
  await f.run(
    { ...f.request, key: randomUUID(), action: "edit", expectedRevision: 1 },
    {
      ...next,
      customerId: customer,
      lines: [{ ...next.lines[1], sourceLineId: old[1].public_id }],
    },
  );
  assert.equal(
    await f.scalar("SELECT unit_price FROM sales_line_versions ORDER BY id DESC LIMIT 1"),
    "12.0000",
  );
  assert.equal(
    await f.scalar("SELECT customer_subtotal FROM sales_order_versions ORDER BY id DESC LIMIT 1"),
    "12.00000000",
  );
  assert.equal(
    await f.scalar("SELECT line_total FROM sales_line_versions ORDER BY id DESC LIMIT 1"),
    "12.00000000",
  );
  assert.equal(
    await f.scalar("SELECT SUM(customer_subtotal) FROM erp_customer_month"),
    "12.00000000",
  );
});
test("without a source line reference a customer switch never inherits positional price or snapshot", async (t) => {
  const f = await fixture(t),
    customer = randomUUID();
  await f.run(f.request, { ...f.next, lines: [{ ...f.next.lines[0], unitPrice: "10" }] });
  await f.pool.execute(
    "INSERT INTO customers(id,code,name,kind,code_provenance,vat_enabled,created_at,updated_at) VALUES(?,'NEW-QUOTE','New','individual','erp_native',0,NOW(3),NOW(3))",
    [customer],
  );
  await f.run(
    { ...f.request, key: randomUUID(), action: "edit", expectedRevision: 1 },
    { ...f.next, customerId: customer },
  );
  assert.equal(
    await f.scalar("SELECT unit_price FROM sales_line_versions ORDER BY id DESC LIMIT 1"),
    "19.0000",
  );
  assert.equal(
    await f.scalar("SELECT price_customer_id FROM sales_line_versions ORDER BY id DESC LIMIT 1"),
    customer,
  );
});

test("sale code uses the public GUID and BIGINT document identities stay exact", async (t) => {
  const f = await fixture(t);
  await f.pool.query("ALTER TABLE sales_orders AUTO_INCREMENT=9007199254740993");
  await f.pool.query("INSERT INTO erp_sequences VALUES(0,'202611',10000)");
  await f.pool.query("UPDATE erp_aggregate_control SET data_revision=9007199254740993");
  const result = await f.run();
  assert.equal(result.dataRevision, "9007199254740994");
  assert.equal(await f.scalar("SELECT id FROM sales_orders"), "9007199254740993");
  assert.equal(
    await f.scalar("SELECT code FROM sales_orders"),
    "PMH-" + f.request.documentId.slice(0, 8).toUpperCase(),
  );
  assert.equal(await f.scalar("SELECT order_id FROM stock_movements"), "9007199254740993");
});

test("case-only customer UUID edits do not suppress a deliberate retained-line price change", async (t) => {
  const f = await fixture(t);
  await f.run();
  const sourceLineId = await f.scalar(
    "SELECT public_id FROM sales_line_versions ORDER BY id DESC LIMIT 1",
  );
  await f.run(
    { ...f.request, key: randomUUID(), action: "edit", expectedRevision: 1 },
    {
      ...f.next,
      customerId: f.next.customerId.toUpperCase(),
      lines: [{ ...f.next.lines[0], sourceLineId, unitPrice: "21" }],
    },
  );
  assert.equal(
    await f.scalar("SELECT unit_price FROM sales_line_versions ORDER BY id DESC LIMIT 1"),
    "21.0000",
  );
});
test("a missing ledger-backed balance blocks a positive receipt instead of resetting history to zero", async (t) => {
  const f = await fixture(t);
  await f.run(f.request, { ...f.next, lines: [{ ...f.next.lines[0], qty: "1" }] });
  assert.equal(
    await f.scalar("SELECT on_hand FROM erp_stock_balances WHERE sales_item_id=1"),
    "9.0000",
  );
  await f.pool.execute("DELETE FROM erp_stock_balances WHERE sales_item_id=1");
  const before = await f.counts(),
    request = {
      ...f.request,
      kind: "receipt",
      action: "receipt_confirm",
      documentId: randomUUID(),
      key: randomUUID(),
    },
    next = { ...f.next, customerId: null, lines: [{ ...f.next.lines[0], qty: "10" }] };
  await assert.rejects(f.run(request, next), { code: "STOCK_REBUILD_REQUIRED" });
  assert.deepEqual(await f.counts(), before);
});
test("R0 profile cannot post receipts even when schema9 is installed", async (t) => {
  const f = await fixture(t),
    ctx = {
      ...f,
      contentCapability: { requiredMin: 8, compatibleMax: 9, migrateTarget: 8, erpWrites: false },
    },
    request = { ...f.request, kind: "receipt", action: "receipt_confirm" },
    next = { ...f.next, customerId: null };
  const before = await f.counts();
  await assert.rejects(
    applyTransition(
      ctx,
      f.actor,
      { ...request, payloadHash: transitionPayloadHash(request, next) },
      next,
    ),
    { code: "ERP_NOT_READY" },
  );
  assert.deepEqual(await f.counts(), before);
});

async function approve(f, doc, id) {
  const versionTable = doc === "receipt_id" ? "receipt_versions" : "sales_order_versions";
  const headerTable = doc === "receipt_id" ? "stock_receipts" : "sales_orders";
  const sourceVersionId = await f.scalar(
    `SELECT public_id FROM ${versionTable} WHERE id=(SELECT current_version_id FROM ${headerTable} WHERE id=?)`,
    [id],
  );
  const mappingId = randomUUID();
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
    `INSERT INTO legacy_mappings(public_id,dataset_id,business_id,source_version,mapping_version,source_row_id,entity_type,raw_identity,fingerprint,${doc},approved_by,approved_at,reason,evidence) SELECT ?,?,?, '1','1',id,0,'approved',REPEAT('a',64),?,?,?,'reviewed',? FROM import_rows WHERE public_id=?`,
    [
      mappingId,
      dataset,
      business,
      id,
      f.actor.principal.id,
      f.clock.now(),
      JSON.stringify({ sourceVersionId }),
      row,
    ],
  );
  await f.pool.execute(
    `UPDATE ${versionTable} SET approval_ref=?,field_provenance=JSON_SET(field_provenance,'$.approvedSourceVersionId',?) WHERE public_id=?`,
    [mappingId, sourceVersionId, sourceVersionId],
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
  await f.pool.execute("INSERT INTO role_permissions VALUES(?,'stock.view')", [role]);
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

async function actorWith(f, grants) {
  const user = await f.scalar("SELECT id FROM users WHERE username='user01'");
  const role = randomUUID();
  await f.pool.execute("INSERT INTO roles(id,name) VALUES(?,'review grants')", [role]);
  await f.pool.execute("INSERT INTO user_roles VALUES(?,?)", [user, role]);
  for (const grant of grants)
    await f.pool.execute("INSERT INTO role_permissions VALUES(?,?)", [role, grant]);
  const login = await f.auth.login({ username: "user01", password: f.secrets.userPassword });
  return { actor: await f.auth.authenticate(login.accessToken), role };
}

test("explicit draft quote selection validates price, grant and replay payload", async (t) => {
  const f = await fixture(t);
  const draft = { ...f.next, status: "draft" };
  await f.run({ ...f.request, action: "edit" }, draft);
  const sourceLineId = await f.scalar("SELECT public_id FROM sales_line_versions");
  await f.pool.query("UPDATE sales_items SET default_price=17,default_revision=2");
  const edit = { ...f.request, action: "edit", key: randomUUID(), expectedRevision: 1 };
  const line = { ...draft.lines[0], sourceLineId, unitPrice: "17" };
  const select = { ...line, priceIntent: "use_quote" };
  const doc = { ...draft, lines: [select] };
  const { actor } = await actorWith(f, ["sales.edit"]);
  await assert.rejects(
    f.run(edit, { ...draft, lines: [{ ...select, priceIntent: "unknown" }] }, actor),
    { status: 400 },
  );
  await assert.rejects(f.run(edit, { ...draft, lines: [{ ...select, unitPrice: "18" }] }, actor), {
    status: 409,
    code: "PRICE_CONFLICT",
  });
  await f.run(edit, doc, actor);
  assert.equal(
    await f.scalar("SELECT unit_price FROM sales_line_versions ORDER BY id DESC LIMIT 1"),
    "17.0000",
  );
  assert.equal((await f.run(edit, doc, actor)).replayed, true);
  await assert.rejects(f.run(edit, { ...draft, lines: [line] }, actor), {
    status: 409,
    code: "IDEMPOTENCY_CONFLICT",
  });
});

test("same-customer draft edits enforce price override and persist the requested price", async (t) => {
  const f = await fixture(t);
  const draft = { ...f.next, status: "draft" };
  await f.run({ ...f.request, action: "edit" }, draft);
  const sourceLineId = await f.scalar("SELECT public_id FROM sales_line_versions");
  const edit = { ...f.request, action: "edit", key: randomUUID(), expectedRevision: 1 };
  const changed = { ...draft, lines: [{ ...draft.lines[0], sourceLineId, unitPrice: "18" }] };
  const { actor } = await actorWith(f, ["sales.edit"]);
  await assert.rejects(f.run(edit, changed, actor), {
    status: 403,
    code: "PRICE_OVERRIDE_REQUIRED",
  });
  await f.run(edit, changed);
  assert.deepEqual(
    (await f.rows("SELECT unit_price,price_source FROM sales_line_versions ORDER BY id")).map(
      (row) => [row.unit_price, Number(row.price_source)],
    ),
    [
      ["19.0000", 0],
      ["18.0000", 3],
    ],
  );
});

for (const extra of ["sales.hide", "stock.override"]) {
  test(`replay rechecks the operation's ${extra} grant`, async (t) => {
    const f = await fixture(t);
    const { actor, role } = await actorWith(f, ["sales.confirm", extra]);
    const n =
      extra === "sales.hide"
        ? { ...f.next, visible: false }
        : { ...f.next, allowNegative: true, lines: [{ ...f.next.lines[0], qty: "12" }] };
    await f.run(f.request, n, actor);
    await f.pool.execute("DELETE FROM role_permissions WHERE role_id=? AND permission_id=?", [
      role,
      extra,
    ]);
    await assert.rejects(f.run(f.request, n, actor), { status: 403 });
  });
  test(`commit rechecks the operation's ${extra} grant`, async (t) => {
    const f = await fixture(t);
    const { actor, role } = await actorWith(f, ["sales.confirm", extra]);
    const acquire = f.pool.getConnection.bind(f.pool);
    let removed = false;
    f.pool.getConnection = async () => {
      const c = await acquire();
      const execute = c.execute.bind(c);
      c.execute = async (sql, ...args) => {
        const result = await execute(sql, ...args);
        if (!removed && typeof sql === "string" && sql.startsWith("INSERT INTO audit_logs")) {
          removed = true;
          await execute("DELETE FROM role_permissions WHERE role_id=? AND permission_id=?", [
            role,
            extra,
          ]);
        }
        return result;
      };
      return c;
    };
    const n =
      extra === "sales.hide"
        ? { ...f.next, visible: false }
        : { ...f.next, allowNegative: true, lines: [{ ...f.next.lines[0], qty: "12" }] };
    await assert.rejects(f.run(f.request, n, actor), { status: 403 });
    assert.equal(removed, true);
    assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_operations"), "0");
  });
}

test("confirmed adjustment cannot return to draft through adjust", async (t) => {
  const f = await fixture(t);
  const r = { ...f.request, kind: "adjustment", action: "adjust" };
  const n = { ...f.next, lines: [{ salesItemId: "1", delta: "3" }] };
  await f.run(r, n);
  await assert.rejects(
    f.run({ ...r, key: randomUUID(), expectedRevision: 1 }, { ...n, status: "draft" }),
    { status: 409 },
  );
  assert.equal(await f.scalar("SELECT on_hand FROM erp_stock_balances"), "13.0000");
});

test("discrepancy and header-only nonposting exceptions require the specific approved source version", async (t) => {
  const f = await fixture(t);
  await f.run(f.request, { ...f.next, visible: false });
  await f.pool.query("UPDATE sales_orders SET source=1,business_identity=public_id");
  await f.pool.query(
    "UPDATE sales_order_versions SET customer_subtotal=77,discrepancy=1,calc_mode=1,legacy_resolution='approved',approval_ref='reviewed'",
  );
  const r = { ...f.request, key: randomUUID(), action: "unhide", expectedRevision: 1 };
  await assert.rejects(f.run(r), { code: "IMPORT_LINEAGE_REQUIRED" });
  await approve(f, "order_id", await f.scalar("SELECT id FROM sales_orders"));
  await f.pool.query(
    "UPDATE sales_order_versions SET field_provenance=JSON_SET(field_provenance,'$.approvedSourceVersionId','another-source-version')",
  );
  await assert.rejects(f.run(r), { code: "IMPORT_LINEAGE_REQUIRED" });
  const receipt = {
    ...f.request,
    key: randomUUID(),
    documentId: randomUUID(),
    kind: "receipt",
    action: "receipt_confirm",
  };
  await f.run(receipt);
  await f.pool.query("UPDATE stock_receipts SET source=1,business_identity=public_id");
  await f.pool.query("UPDATE receipt_versions SET non_posting=1,approval_ref='unmapped'");
  await assert.rejects(
    f.run(
      { ...receipt, key: randomUUID(), expectedRevision: 1, action: "receipt_void" },
      { ...f.next, status: "void" },
    ),
    { code: "IMPORT_LINEAGE_REQUIRED" },
  );
});

test("stock posting checks destination operation, exact revisions and document public identity", async (t) => {
  const f = await fixture(t);
  await f.run();
  await f.run(
    { ...f.request, key: randomUUID(), action: "edit", expectedRevision: 1 },
    { ...f.next, lines: [{ ...f.next.lines[0], qty: "5" }] },
  );
  const versions = await f.rows("SELECT id,order_id FROM sales_order_versions ORDER BY revision");
  for (const flaw of ["operation", "revision", "identity"]) {
    await assert.rejects(
      withErpWrite(f, f.actor, "sales.edit", async (c) => {
        const operationId = await commitOperation(c, {
          actorId: f.actor.principal.id,
          key: randomUUID(),
          payloadHash: "a".repeat(64),
          action: "edit",
          targetId: flaw === "identity" ? randomUUID() : f.request.documentId,
          targetType: 0,
          fromRevision: 1,
          toRevision: flaw === "revision" ? 3 : 2,
          result: null,
        });
        await c.execute(
          "UPDATE erp_operations SET order_id=?,from_order_version_id=?,to_order_version_id=?,data_revision=3 WHERE public_id=?",
          [versions[0].order_id, versions[0].id, versions[1].id, operationId],
        );
        if (flaw !== "operation")
          await c.execute(
            "UPDATE sales_order_versions SET operation_id=(SELECT id FROM erp_operations WHERE public_id=?) WHERE id=?",
            [operationId, versions[1].id],
          );
        await assert.rejects(applyStockDelta(c, operationId, [{ salesItemId: "1", qty: "-1" }]), {
          code: "STOCK_ALLOCATION_CONFLICT",
        });
        throw new Error("test rollback");
      }),
      /test rollback/,
    );
  }
});

test("state-only snapshots keep unsafe JSON numbers numeric and lossless", async (t) => {
  const f = await fixture(t);
  await f.run();
  const json = '{"unsafe":9007199254740993,"nested":{"ok":true},"s":"9007199254740993"}';
  await f.pool.execute(
    "UPDATE sales_order_versions SET field_provenance=?,customer_snapshot=?,company_header=?",
    [json, json, json],
  );
  await f.pool.execute("UPDATE sales_line_versions SET field_provenance=?,quote_snapshot=?", [
    json,
    json,
  ]);
  const before = await f.rows(
    "SELECT CAST(field_provenance AS CHAR) p,CAST(customer_snapshot AS CHAR) c,CAST(company_header AS CHAR) h FROM sales_order_versions",
  );
  const lines = await f.rows(
    "SELECT CAST(field_provenance AS CHAR) p,CAST(quote_snapshot AS CHAR) q FROM sales_line_versions",
  );
  await f.run(
    { ...f.request, key: randomUUID(), action: "hide", expectedRevision: 1 },
    { ...f.next, visible: false },
  );
  assert.deepEqual(
    await f.rows(
      "SELECT CAST(field_provenance AS CHAR) p,CAST(customer_snapshot AS CHAR) c,CAST(company_header AS CHAR) h FROM sales_order_versions ORDER BY revision DESC LIMIT 1",
    ),
    before,
  );
  assert.deepEqual(
    await f.rows(
      "SELECT CAST(field_provenance AS CHAR) p,CAST(quote_snapshot AS CHAR) q FROM sales_line_versions ORDER BY id DESC LIMIT 1",
    ),
    lines,
  );
});

test("approved dual and zero evidence: line print, VAT-only metadata, explicit conversion", async (t) => {
  const f = await fixture(t);
  await f.run({ ...f.request, action: "edit" }, { ...f.next, status: "draft" });
  await f.pool.query("UPDATE sales_orders SET source=1,business_identity=public_id");
  await f.pool.query(
    "UPDATE sales_order_versions SET status=1,visible=0,customer_subtotal=77,legacy_stored_subtotal=77,discrepancy=1,calc_mode=1,legacy_resolution='approved',approval_ref='reviewed'",
  );
  await f.pool.execute(
    "INSERT INTO sales_line_versions(public_id,order_version_id,order_id,line_no,sales_item_id,report_key_id,stock_policy,qty,unit_price,line_total,name_snapshot,field_provenance,price_source) SELECT ?,order_version_id,order_id,2,sales_item_id,report_key_id,0,2,0,0,'Legacy','{}',2 FROM sales_line_versions LIMIT 1",
    [randomUUID()],
  );
  await approve(f, "order_id", await f.scalar("SELECT id FROM sales_orders"));
  const inferred = { inferred: true };
  await f.pool.execute(
    "UPDATE sales_order_versions SET field_provenance=JSON_SET(field_provenance,'$.companyHeader',JSON_EXTRACT(?,'$'),'$.template',JSON_EXTRACT(?,'$'),'$.vatEnabled',JSON_EXTRACT(?,'$'),'$.address',JSON_EXTRACT(?,'$'))",
    Array(4).fill(JSON.stringify(inferred)),
  );
  await f.pool.execute(
    "UPDATE sales_line_versions SET field_provenance=?,barcode_snapshot='SKU',raw_key='SKU' WHERE line_no=1",
    [JSON.stringify({ name: inferred, unit: inferred })],
  );
  const { admin } = await f.http(),
    path = "/api/erp/sales-orders",
    id = f.request.documentId;
  const get = () => admin(path + "/" + id);
  const historical = await get();
  assert.equal(historical.total, "82.08");
  assert.equal(historical.customerSubtotal, "77");
  const form = (v) => ({
    customerId: f.ids.customer,
    customerRevision: 1,
    day: "2026-11-05",
    vat: false,
    address: "Địa chỉ",
    notes: "Ghi chú",
    lines: v.lines.map((l) => ({ itemId: l.itemId, source: l.id, qty: l.qty })),
  });
  const edit = {
    key: randomUUID(),
    id,
    revision: 1,
    action: "edit",
    reason: "Sửa địa chỉ",
    form: form(historical),
  };
  for (const action of ["edit", "clone"]) {
    const converted = {
      ...edit,
      action,
      form: { ...edit.form, vat: true, lines: [{ ...edit.form.lines[0], qty: "3" }] },
    };
    const retained = await admin(path + "/preview", { body: converted });
    assert.deepEqual(retained.inferred, ["VAT", "Đơn vị", "Mẫu in"]);
    assert.deepEqual(retained.lines[0].inferred, ["Tên", "Đơn vị tính", "Mã"]);
    const repriced = await admin(path + "/preview", {
      body: {
        ...converted,
        form: {
          ...converted.form,
          lines: [
            {
              itemId: historical.lines[0].itemId,
              qty: "3",
              price: "30",
              copiedFrom: historical.lines[0].id,
              barcode: "Mới",
            },
          ],
        },
      },
    });
    assert.deepEqual(repriced.lines[0].inferred, ["Tên", "Đơn vị tính"]);
    assert.equal(repriced.lines[0].price, "30");
  }
  const other = randomUUID();
  await f.pool.execute(
    "INSERT INTO customers(id,code,name,address,kind,code_provenance,vat_enabled,created_at,updated_at) VALUES(?,'OTHER','Khách B',?,'individual','erp_native',1,NOW(3),NOW(3))",
    [other, historical.address],
  );
  const switched = {
    ...edit,
    form: {
      ...edit.form,
      customerId: other,
      vat: true,
      address: historical.address,
      lines: edit.form.lines.slice(0, 1),
    },
  };
  const switchPreview = await admin(path + "/preview", { body: switched });
  assert.deepEqual(switchPreview.inferred, ["Đơn vị", "Mẫu in"]);
  assert.equal(switchPreview.name, "Khách B");
  const barcodeEdit = structuredClone(edit);
  barcodeEdit.form.lines[0].barcode = "Mới";
  assert.deepEqual((await admin(path + "/preview", { body: barcodeEdit })).lines[0].inferred, [
    "Tên",
    "Đơn vị tính",
  ]);
  await admin(path, { body: edit });
  const modified = await get();
  assert.equal(modified.total, "76");
  assert.equal(modified.customerSubtotal, "77");
  const financial = { ...edit, revision: 2, key: randomUUID(), form: form(modified) };
  await admin(path, { body: { ...financial, action: "clone" }, status: 422 });
  financial.form.lines[0].qty = "3";
  await admin(path, { body: financial, status: 409 });
  await admin(path, { body: { ...financial, acceptBasis: true }, status: 422 });
  financial.form.lines.pop();
  const preview = await admin(path + "/preview", { body: financial });
  assert.equal(preview.changeBasis, true);
  const checkLabels = (s) => {
    assert.deepEqual(s.inferred, ["Đơn vị", "Mẫu in"]);
    assert.deepEqual(s.lines[0].inferred, ["Tên", "Đơn vị tính", "Mã"]);
  };
  checkLabels(preview);
  await admin(path, { body: { ...financial, acceptBasis: true } });
  const native = await get();
  checkLabels(native);
  checkLabels(await admin(path + "/" + id + "/print?revision=3"));
  const corrected = form(native);
  corrected.lines[0].unit = "Bộ";
  const next = await admin(path + "/preview", {
    body: { ...financial, revision: 3, form: corrected },
  });
  assert.deepEqual(next.lines[0].inferred, ["Tên", "Mã"]);
  assert.equal(native.total, "57");
  assert.equal(native.customerSubtotal, "57");
  assert.equal((await admin(path + "/" + id + "/print?revision=1")).total, "82.08");
});
