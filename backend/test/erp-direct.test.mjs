import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createErpFixture } from "./helpers/erp.mjs";
import { rebuildErp } from "../dist/erp/rebuild.js";
import { applyTransition, transitionPayloadHash } from "../dist/erp/transitions.js";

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
  await f.pool.query("DELETE FROM erp_stock_balances");
  await run(
    {
      ...request,
      kind: "receipt",
      action: "receipt_confirm",
      key: randomUUID(),
      documentId: randomUUID(),
    },
    { ...next, lines: [{ ...next.lines[0], qty: "10" }] },
  );
  return { ...f, next, request, run };
}
const path = "/api/erp/records/direct";
test("direct delete without backup enforces guards and preserves stock on retry", async (t) => {
  const f = await fixture(t);
  await f.run();
  const rows = [{ kind: "orders", id: f.request.documentId, revision: 1 }];
  const ledger = await f.rows(
    "SELECT id,delta,stock_before,stock_after FROM stock_movements ORDER BY id",
  );
  const { admin, user, anonymous } = await f.http();
  await anonymous(path, { body: { rows }, status: 401 });
  await user(path, { body: { rows }, status: 403 });
  await admin(path, { body: { rows: [...rows, ...rows] }, status: 400 });
  const review = await admin(path, { body: { rows } });
  assert.ok(!review.hold, review.hold);
  assert.equal(review.details[0].status, 1);
  await f.pool.query("UPDATE erp_aggregate_control SET data_revision=data_revision+1");
  await admin(path, { body: { rows, token: review.token }, status: 409 });
  assert.equal(Number(await f.scalar("SELECT on_hand FROM erp_stock_balances")), 6);
  const refreshed = await admin(path, { body: { rows } });
  const body = { rows, token: refreshed.token };
  assert.ok((await admin(path, { body })).saved);
  assert.ok((await admin(path, { body })).replayed);
  for (const table of [
    "sales_orders",
    "sales_order_versions",
    "sales_line_versions",
    "erp_order_current",
  ])
    assert.equal(await f.scalar("SELECT COUNT(*) FROM " + table), "0");
  assert.equal(Number(await f.scalar("SELECT on_hand FROM erp_stock_balances")), 6);
  assert.equal(
    Number(await f.scalar("SELECT COALESCE(SUM(customer_subtotal),0) FROM erp_customer_month")),
    0,
  );
  assert.equal(Number(await f.scalar("SELECT COALESCE(SUM(qty),0) FROM erp_product_month")), 0);
  assert.equal(
    Number(await f.scalar("SELECT COALESCE(SUM(order_count),0) FROM erp_customer_month")),
    0,
  );
  assert.deepEqual(
    await f.rows("SELECT id,delta,stock_before,stock_after FROM stock_movements ORDER BY id"),
    ledger,
  );
  await checkRebuild(f);
  await f.run({ ...f.request, key: randomUUID(), documentId: randomUUID() });
  assert.equal(await f.scalar("SELECT code FROM sales_orders"), "PMH-2");
});
async function checkRebuild(f) {
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_backup_receipts"), "0");
  const login = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
  const actor = await f.auth.authenticate(login.accessToken);
  assert.equal(
    (await rebuildErp(f, actor, { chunkSize: 10, cancelled: () => false })).mismatches,
    0,
  );
}
for (const kind of ["items", "customers"])
  test("A preserves sale and revenue after " + kind + " deletion", async (t) => {
    const f = await fixture(t);
    await f.run();
    const id =
      kind === "items"
        ? await f.scalar("SELECT public_id FROM sales_items WHERE id=1")
        : f.ids.customer;
    const rows = [{ kind, id, revision: 1 }];
    const before = await f.scalar("SELECT customer_snapshot FROM sales_order_versions");
    const { admin } = await f.http();
    const review = await admin(path, { body: { rows } });
    assert.ok(!review.hold, review.hold);
    assert.ok(!review.details[0].block, review.details[0].block);
    assert.equal(review.details[0].orders, 1);
    assert.ok((await admin(path, { body: { rows, token: review.token } })).saved);
    assert.equal(
      await f.scalar(
        kind === "items"
          ? "SELECT COUNT(*) FROM sales_items WHERE public_id=?"
          : "SELECT COUNT(*) FROM customers WHERE id=?",
        [id],
      ),
      "0",
    );
    assert.equal(await f.scalar("SELECT customer_snapshot FROM sales_order_versions"), before);
    assert.equal(
      Number(await f.scalar("SELECT SUM(customer_subtotal) FROM erp_customer_month")),
      76,
    );
    assert.equal(Number(await f.scalar("SELECT SUM(qty) FROM erp_product_month")), 4);
    assert.equal(
      Number(await f.scalar("SELECT SUM(on_hand) FROM erp_stock_balances")),
      kind === "items" ? 0 : 6,
    );
    assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_orders"), "1");
    if (kind === "items") {
      const session = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
      const actor = await f.auth.authenticate(session.accessToken);
      await assert.rejects(
        f.run(
          { ...f.request, action: "void", expectedRevision: 1, key: randomUUID() },
          { ...f.next, customerId: null, lines: [], status: "void" },
          actor,
        ),
        { code: "STOCK_HISTORY_ONLY" },
      );
      assert.equal(Number(await f.scalar("SELECT SUM(on_hand) FROM erp_stock_balances")), 0);
    }
    await checkRebuild(f);
  });
test("two short sales and bulk deletion preserve zero physical balance and rebuild", async (t) => {
  const f = await fixture(t);
  const ids = [randomUUID(), randomUUID()];
  for (const id of ids)
    await f.run(
      { ...f.request, key: randomUUID(), documentId: id },
      { ...f.next, lines: [{ ...f.next.lines[0], qty: "12" }] },
    );
  assert.equal(Number(await f.scalar("SELECT on_hand FROM erp_stock_balances")), 0);
  assert.equal(Number(await f.scalar("SELECT SUM(qty) FROM erp_product_month")), 24);
  assert.equal(
    Number(await f.scalar("SELECT SUM(customer_subtotal) FROM erp_customer_month")),
    456,
  );
  assert.equal(
    Number(await f.scalar("SELECT COUNT(*) FROM stock_movements WHERE order_id IS NOT NULL")),
    1,
  );
  const api = (await f.http()).admin;
  const rows = ids.map((id) => ({ kind: "orders", id, revision: 1 }));
  const { token, details } = await api(path, { body: { rows } });
  assert.equal(Number(details[0].subtotal), 228);
  assert.ok((await api(path, { body: { rows, token } })).saved);
  assert.equal(Number(await f.scalar("SELECT on_hand FROM erp_stock_balances")), 0);
  assert.equal(
    Number(await f.scalar("SELECT COALESCE(SUM(order_count),0) FROM erp_customer_month")),
    0,
  );
  assert.equal(
    Number(await f.scalar("SELECT COALESCE(SUM(customer_subtotal),0) FROM erp_customer_month")),
    0,
  );
  await checkRebuild(f);
});

test("explicit legacy cleanup removes only deleted zero-balance records and preserves the ledger", async (t) => {
  const f = await fixture(t);
  const { admin, user } = await f.http();
  const id = await f.scalar("SELECT public_id FROM sales_items WHERE id=1");
  const rows = [{ kind: "items", id, revision: 1, deletedOnly: true }];
  await user(path, { body: { rows }, status: 403 });
  await admin(path, { body: { rows }, status: 409 });
  await f.pool.query("UPDATE sales_items SET active=0,deleted_at=NOW(3)");
  await admin(path, { body: { rows: [{ kind: "items", id, revision: 1 }] }, status: 409 });
  const blocked = await admin(path, { body: { rows } });
  assert.ok(blocked.details[0].block);
  await admin(path, { body: { rows, token: blocked.token }, status: 409 });
  await f.pool.query("UPDATE sales_items SET active=1,deleted_at=NULL");
  await f.run(f.request, { ...f.next, lines: [{ ...f.next.lines[0], qty: "10" }] });
  await f.pool.query("UPDATE sales_items SET active=0,deleted_at=NOW(3)");
  const original = await f.rows("SELECT id,delta FROM stock_movements ORDER BY id");
  const review = await admin(path, { body: { rows } });
  assert.equal(review.details[0].block, "");
  await f.pool.query("UPDATE sales_items SET deleted_at=NULL");
  await admin(path, { body: { rows, token: review.token }, status: 409 });
  await f.pool.query("UPDATE sales_items SET deleted_at=NOW(3)");
  const { token } = await admin(path, { body: { rows } });
  assert.ok((await admin(path, { body: { rows, token } })).saved);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_items WHERE public_id=?", [id]), "0");
  assert.deepEqual(await f.rows("SELECT id,delta FROM stock_movements ORDER BY id"), original);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_orders"), "1");
  await checkRebuild(f);
});

test("cleanup handles untouched items and customers without mixing live or protected records", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const { admin } = await f.http();
  const ids = [randomUUID(), randomUUID()];
  for (const [i, id] of ids.entries())
    await f.pool.execute(
      "INSERT INTO sales_items(public_id,code,name,name_search,default_price,active,deleted_at) VALUES(?,?,?,?,1,0,NOW(3))",
      [id, "DEMO-SP0" + (i + 1), "Sample", "sample"],
    );
  const rows = ids.map((id) => ({ kind: "items", id, revision: 1, deletedOnly: true }));
  const post = (rows, token, status = 200) => admin(path, { body: { rows, token }, status });
  await post([], undefined, 400);
  await post([rows[0], { ...rows[1], deletedOnly: undefined }], undefined, 400);
  await post([{ ...rows[0], kind: "orders" }], undefined, 400);
  await f.pool.execute("UPDATE sales_items SET legacy_identity='history:test' WHERE public_id=?", [
    ids[1],
  ]);
  await post(rows, undefined, 409);
  await f.pool.execute("UPDATE sales_items SET legacy_identity=NULL WHERE public_id=?", [ids[1]]);
  const preview = await post(rows);
  assert.ok((await post(rows, preview.token)).saved);
  assert.ok((await post(rows, preview.token)).replayed);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_items"), "1");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM stock_movements"), "0");
  await f.pool.query("UPDATE customers SET active=0,deleted_at=NOW(3)");
  const customers = [{ kind: "customers", id: f.ids.customer, revision: 1, deletedOnly: true }];
  assert.ok((await post(customers, (await post(customers)).token)).saved);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM customers WHERE id=?", [f.ids.customer]), "0");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_backup_receipts"), "0");
});
