import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createErpFixture } from "./helpers/erp.mjs";
import { applyTransition, transitionPayloadHash } from "../dist/erp/transitions.js";
import { applyRevenueChange } from "../dist/erp/revenue.js";
import { commitOperation, withErpWrite } from "../dist/erp/transaction.js";

async function fixture(t) {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const key = await f.scalar("SELECT id FROM erp_report_keys");
  const next = {
    customerId: f.ids.customer,
    expectedCustomerRevision: 1,
    occurredAt: "2026-12-31T16:59:59Z",
    visible: true,
    status: "confirmed",
    lines: [
      { salesItemId: "1", qty: "2", unitPrice: "19", stockPolicy: "mapped", reportKeyId: key },
      { salesItemId: "1", qty: "2", unitPrice: "19", stockPolicy: "mapped", reportKeyId: key },
    ],
  };
  const request = {
    kind: "sale",
    action: "confirm",
    key: randomUUID(),
    documentId: randomUUID(),
    expectedRevision: 0,
    reason: "read models",
  };
  const run = (r = request, n = next) =>
    applyTransition(f, f.actor, { ...r, payloadHash: transitionPayloadHash(r, n) }, n);
  return { ...f, next, request, run };
}

test("monthly buckets move once across date customer and visibility changes", async (t) => {
  const f = await fixture(t);
  await f.run();
  await f.run();
  assert.equal(await f.scalar("SELECT customer_subtotal FROM erp_customer_month"), "76.00000000");
  assert.equal(await f.scalar("SELECT order_count FROM erp_product_month"), "1");
  const customer = randomUUID();
  await f.pool.execute(
    "INSERT INTO customers(id,code,name,kind,code_provenance,vat_enabled,created_at,updated_at) VALUES(?,?,'Second','individual','erp_native',0,NOW(3),NOW(3))",
    [customer, customer],
  );
  let n = { ...f.next, customerId: customer, occurredAt: "2026-12-31T17:00:00Z" };
  let r = { ...f.request, action: "edit", key: randomUUID(), expectedRevision: 1 };
  await f.run(r, n);
  assert.equal(
    await f.scalar("SELECT customer_subtotal FROM erp_customer_month WHERE customer_id=?", [
      f.ids.customer,
    ]),
    "0.00000000",
  );
  assert.equal(
    await f.scalar("SELECT customer_subtotal FROM erp_customer_month WHERE customer_id=?", [
      customer,
    ]),
    "76.00000000",
  );
  assert.equal(
    await f.scalar("SELECT CAST(month_start AS CHAR) FROM erp_customer_month WHERE customer_id=?", [
      customer,
    ]),
    "2027-01-01",
  );
  assert.equal(
    await f.scalar("SELECT line_subtotal FROM erp_product_month WHERE month_start='2027-01-01'"),
    "76.00000000",
  );
  n = { ...n, visible: false };
  await f.run({ ...r, action: "hide", key: randomUUID(), expectedRevision: 2 }, n);
  const before = await f.rows("SELECT * FROM erp_product_month ORDER BY month_start");
  n = { ...n, lines: n.lines.map((l) => ({ ...l, qty: "3" })) };
  await f.run({ ...r, key: randomUUID(), expectedRevision: 3 }, n);
  assert.deepEqual(await f.rows("SELECT * FROM erp_product_month ORDER BY month_start"), before);
  assert.equal(await f.scalar("SELECT revision FROM erp_order_current"), "4");
  assert.equal(
    await f.scalar("SELECT customer_subtotal FROM erp_customer_month WHERE customer_id=?", [
      customer,
    ]),
    "0.00000000",
  );
  await f.run(
    { ...r, action: "unhide", key: randomUUID(), expectedRevision: 4 },
    { ...n, visible: true },
  );
  assert.equal(
    await f.scalar("SELECT line_subtotal FROM erp_product_month WHERE month_start='2027-01-01'"),
    "114.00000000",
  );
});

test("receipt states and revenue/current failures are committed or rolled back together", async (t) => {
  const f = await fixture(t);
  const r = { ...f.request, kind: "receipt", action: "receipt_confirm" };
  await f.run(r);
  await f.run(
    { ...r, key: randomUUID(), action: "receipt_void", expectedRevision: 1 },
    { ...f.next, status: "void" },
  );
  assert.equal(await f.scalar("SELECT status FROM erp_receipt_current"), "2");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_customer_month"), "0");
  const before = await f.counts();
  await f.pool.query(
    "CREATE TRIGGER fail_month BEFORE INSERT ON erp_product_month FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='month failure'",
  );
  await assert.rejects(
    f.run({ ...f.request, key: randomUUID(), documentId: randomUUID() }),
    /month failure/,
  );
  assert.deepEqual(await f.counts(), before);
  assert.equal(await f.scalar("SELECT on_hand FROM erp_stock_balances"), "10.0000");
  const c = await f.pool.getConnection();
  try {
    await assert.rejects(
      applyRevenueChange(c, { operationId: randomUUID(), oldVersionId: null, newVersionId: "1" }),
      { status: 403 },
    );
  } finally {
    c.release();
  }
});

test("product report-only contributes revenue not stock and historical C and D stay independent", async (t) => {
  const f = await fixture(t);
  await f.run(f.request, { ...f.next, visible: false });
  await f.pool.query("UPDATE sales_orders SET source=1,business_identity=public_id");
  await f.pool.query(
    "UPDATE sales_order_versions SET customer_subtotal=6700000,line_subtotal=2700000,discrepancy=4000000,vat_amount=536000,grand_total=7236000,calc_mode=1,legacy_resolution='approved',approval_ref='approved'",
  );
  await f.pool.execute(
    "INSERT INTO erp_report_keys(public_id,raw_identity) VALUES(?,'report-only')",
    [randomUUID()],
  );
  const key = await f.scalar("SELECT id FROM erp_report_keys WHERE raw_identity='report-only'");
  await f.pool.execute(
    "UPDATE sales_line_versions SET report_key_id=?,sales_item_id=NULL,stock_policy=2,unit_price=675000,line_total=1350000,price_source=2,quote_snapshot=NULL",
    [key],
  );
  const dataset = randomUUID(),
    batch = randomUUID(),
    row = randomUUID();
  await f.pool.execute(
    "INSERT INTO import_batches(file_version_id,dataset_id,file_sha256,source_version,importer_version,mapping_version,manifest_sha256,owner_id,preflight,approval,published_at) VALUES(?,?,REPEAT('a',64),'1','1','1',REPEAT('b',64),?,'{}','{}',NOW(3))",
    [batch, dataset, f.actor.principal.id],
  );
  await f.pool.execute(
    "INSERT INTO import_rows(public_id,batch_id,sheet,row_no,kind,fingerprint,raw_part_hash,payload) SELECT ?,id,'sales',1,0,REPEAT('a',64),REPEAT('b',64),'{}' FROM import_batches WHERE file_version_id=?",
    [row, batch],
  );
  await f.pool.execute(
    "INSERT INTO legacy_mappings(public_id,dataset_id,business_id,source_version,mapping_version,source_row_id,entity_type,raw_identity,fingerprint,order_id,approved_by,approved_at,reason,evidence) SELECT ?,?,?,'1','1',r.id,0,'approved',REPEAT('a',64),o.id,?,NOW(3),'reviewed','{}' FROM import_rows r JOIN sales_orders o ON o.public_id=? WHERE r.public_id=?",
    [randomUUID(), dataset, f.request.documentId, f.actor.principal.id, f.request.documentId, row],
  );
  const source = await f.scalar("SELECT public_id FROM sales_order_versions");
  const mapping = await f.scalar("SELECT public_id FROM legacy_mappings");
  await f.pool.execute("UPDATE legacy_mappings SET evidence=?", [
    JSON.stringify({ sourceVersionId: source }),
  ]);
  await f.pool.execute(
    "UPDATE sales_order_versions SET approval_ref=?,field_provenance=JSON_SET(field_provenance,'$.approvedSourceVersionId',?)",
    [mapping, source],
  );
  await f.run({ ...f.request, key: randomUUID(), action: "unhide", expectedRevision: 1 });
  assert.equal(
    await f.scalar("SELECT customer_subtotal FROM erp_customer_month"),
    "6700000.00000000",
  );
  assert.equal(await f.scalar("SELECT line_subtotal FROM erp_product_month"), "2700000.00000000");
  assert.equal(await f.scalar("SELECT order_count FROM erp_product_month"), "1");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM stock_movements"), "0");
});

test("revenue helper rejects a destination created by a different operation", async (t) => {
  const f = await fixture(t);
  await f.run();
  const version = await f.scalar("SELECT id FROM sales_order_versions");
  const order = await f.scalar("SELECT id FROM sales_orders");
  await assert.rejects(
    withErpWrite(f, f.actor, "sales.confirm", async (c) => {
      const operationId = await commitOperation(c, {
        actorId: f.actor.principal.id,
        key: randomUUID(),
        payloadHash: "a".repeat(64),
        action: "confirm",
        targetId: f.request.documentId,
        targetType: 0,
        fromRevision: 0,
        toRevision: 1,
        result: null,
      });
      await c.execute(
        "UPDATE erp_operations SET order_id=?,to_order_version_id=?,data_revision=2 WHERE public_id=?",
        [order, version, operationId],
      );
      await assert.rejects(
        applyRevenueChange(c, { operationId, oldVersionId: null, newVersionId: version }),
        { code: "AGGREGATE_CONFLICT" },
      );
      throw new Error("test rollback");
    }),
    /test rollback/,
  );
});
