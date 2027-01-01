import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createErpFixture } from "./helpers/erp.mjs";

const stock = "/api/erp/stock",
  receipts = stock + "-receipts",
  adjustments = stock + "-adjustments";
const cmd = (action, fields = {}) => ({ key: randomUUID(), reason: "Kiểm kê", action, ...fields });
const day = "2026-12-20";
async function setup(t) {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const { admin, user, anonymous } = await f.http();
  const itemId = await f.scalar("SELECT public_id FROM sales_items");
  const line = { itemId, qty: "0.5" };
  const grant = (p) =>
    f.pool.execute("INSERT INTO role_permissions VALUES('system-user',?)", ["stock." + p]);
  return { f, admin, user, anonymous, grant, line, itemId };
}
test("stock-only HTTP: drafts, net duplicate posting, immutable snapshots, ledger, nonnegative reversal and authorized replay", async (t) => {
  const { f, admin, user, anonymous, grant, line, itemId } = await setup(t);
  await anonymous(stock, { status: 401 });
  await user(stock, { status: 403 });
  await grant("view");
  await user(stock + "?export=1", { status: 403 });
  assert.deepEqual(await admin(stock + "?export=1"), await admin(stock));
  assert.equal((await user("/api/erp/availability")).ready, true);
  const before = await f.rows("SELECT id,stock,reserved FROM products");
  const write = (body, status = 200) => user(receipts, { body, status });
  const adjust = (body, status = 200) => user(adjustments, { body, status });
  await f.pool.query("UPDATE erp_stock_balances SET on_hand=0");
  await f.pool.execute("INSERT INTO erp_report_keys(public_id,raw_identity) VALUES(?,'excluded')", [
    randomUUID(),
  ]);
  assert.equal((await user(stock + "?q=excluded")).rows.length, 0);
  const [sku] = (await user(stock + "?q=fixture-sku")).rows;
  assert.deepEqual(sku.aliases, ["fixture-sku"]);
  assert.equal((await user(stock + "?q=FIXTURE-SKU")).rows[0].id, itemId);
  assert.equal(sku.id, itemId);
  const create = cmd("create", { day, lines: [line, line] });
  await write(create, 403);
  await grant("receive");
  for (const qty of [0, "1e3", "0", "-1", "1.00001", "1000000000.0001"])
    await write({ ...create, lines: [{ itemId, qty }] }, 400);
  await write({ ...create, lines: [{ ...line, nonPosting: true }] }, 400);
  const [pin, replay] = await Promise.all([write(create), write(create)]);
  assert.deepEqual(pin, replay);
  const detail = receipts + "/" + pin.id;
  const edit = cmd("edit", { ...pin, day, lines: [line, { itemId, qty: "20" }] });
  await write(edit, 403);
  await grant("update_receipt");
  const updated = await write(edit);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM stock_movements"), "0");
  const confirm = cmd("confirm", updated);
  await write(confirm, 403);
  await grant("confirm");
  const posted = await write(confirm);
  assert.deepEqual(await write(confirm), posted);
  await write({ ...confirm, key: randomUUID() }, 409);
  await write({ ...confirm, reason: "Khác" }, 409);
  await write(cmd("edit", { ...edit, ...posted, key: randomUUID() }), 409);
  await user(detail + "/versions", { status: 403 });
  await user(detail + "?revision=1", { status: 403 });
  await grant("history");
  assert.equal((await user(detail + "/versions")).rows.length, 3);
  assert.equal((await user(detail + "?revision=1")).lines[1].qty, "0.5");
  const balance = async () => (await user(stock)).rows[0];
  assert.equal((await balance()).onHand, "20.5");
  assert.equal((await balance()).received, "20.5");
  await f.pool.query(
    "UPDATE stock_movements SET posted_at='2026-12-19 17:00:00' WHERE sales_item_id IS NOT NULL",
  );
  const inPeriod = (await user(stock + "?from=2026-12-20&to=2026-12-20&state=active")).rows[0];
  assert.equal(inPeriod.opening, "0");
  assert.equal(inPeriod.closing, "20.5");
  const after = (await user(stock + "?from=2026-12-21")).rows[0];
  assert.equal(after.opening, "20.5");
  assert.equal(after.received, "0");
  assert.equal((await user(stock + "?state=inactive")).rows.length, 0);
  await user(stock + "?from=2026-12-22&to=2026-12-21", { status: 400 });
  assert.equal(await f.scalar("SELECT COUNT(*) FROM receipt_movement_allocations"), "2");
  const move = cmd("adjust", { day, itemId, delta: "-20" });
  await adjust(move, 403);
  await grant("adjust");
  const change = await adjust(move);
  assert.equal(
    (await user(adjustments + "?q=" + encodeURIComponent("KIỂM KÊ"))).rows[0].id,
    change.id,
  );
  assert.equal((await user(receipts + "?q=" + encodeURIComponent("kiỂm kê"))).rows[0].id, pin.id);
  assert.equal((await user(adjustments + "/" + change.id)).direction, -1);
  assert.equal((await user(adjustments)).rows[0].id, change.id);
  assert.equal((await user(receipts + "?status=confirmed")).rows[0].id, pin.id);
  assert.equal((await balance()).onHand, "0.5");
  const cancel = cmd("void", posted);
  await write(cancel, 403);
  await grant("void");
  assert.equal((await write(cancel, 409)).error.details.itemId, itemId);
  const override = {
    ...cancel,
    allowNegative: true,
    expectedNegatives: [{ itemId, before: "0.5", after: "-20" }],
  };
  await write(override, 403);
  await grant("override");
  await write(cancel, 409);
  await write({ ...override, reason: " " }, 400);
  assert.equal((await write(override, 409)).error.code, "STOCK_CONFLICT");
  const overdraw = cmd("adjust", { day, itemId, delta: "-1" });
  await adjust(overdraw, 409);
  await adjust(
    {
      ...overdraw,
      allowNegative: true,
      expectedNegatives: [{ itemId, before: "0.5", after: "-0.5" }],
    },
    409,
  );
  assert.equal((await balance()).onHand, "0.5");
  assert.equal((await user(detail)).status, "confirmed");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM stock_movements"), "2");
  await adjust(cmd("reverse", change));
  assert.equal((await balance()).onHand, "20.5");
  const gone = await write(cancel);
  assert.deepEqual(await write(cancel), gone);
  await write(cmd("void", gone), 409);
  await f.pool.query(
    "DELETE FROM role_permissions WHERE role_id='system-user' AND permission_id='stock.void'",
  );
  await write(cancel, 403);
  const lookup = stock + "/operations/" + cancel.key;
  await user(lookup, { status: 403 });
  await grant("void");
  assert.deepEqual(await user(lookup), { kind: "receipt", ...gone });
  await f.pool.execute(
    "UPDATE erp_operations SET result_expires_at='2001-01-01' WHERE client_key=?",
    [cancel.key],
  );
  assert.equal((await user(lookup, { status: 409 })).error.code, "OPERATION_RESULT_EXPIRED");
  assert.equal((await balance()).adjusted, "0");
  assert.equal((await balance()).onHand, "0");
  const ledger = (await user(stock + "-movements?itemId=" + itemId)).rows;
  assert.deepEqual(
    ledger.map((x) => x.after),
    ["0", "20.5", "0.5", "20.5"],
  );
  assert.equal(ledger[0].before, "20.5");
  assert.equal(ledger[0].reason, "Kiểm kê");
  assert.deepEqual(await f.rows("SELECT id,stock,reserved FROM products"), before);
  const draft = await write({ ...create, key: randomUUID() });
  await write(cmd("void", draft));
  assert.equal(await f.scalar("SELECT COUNT(*) FROM stock_movements"), "4");
  const many = cmd("create", { day, lines: Array(1000).fill(line) });
  assert.equal(
    await f.scalar("SELECT COUNT(*) FROM audit_logs WHERE action='erp.receipt_confirm'"),
    "1",
  );
  await admin(receipts, { body: many });
  await admin(receipts, { body: { ...many, lines: [...many.lines, line] }, status: 400 });
});
test("packaged R0 and disabled ERP reject reads and writes", async (t) => {
  const { f, line } = await setup(t);
  for (const options of [{ erp: false }, { marker: null }]) {
    const { admin } = await f.http(options);
    await admin(stock, { status: 503 });
    await admin(receipts, { status: 503, body: cmd("create", { day, lines: [line] }) });
  }
});
test("multi-item void cannot overdraw even with a matching override; actor-only lookup, imported identities and aliases", async (t) => {
  const { f, admin, user, grant, itemId } = await setup(t);
  await grant("view");
  const other = "12345678-0000-0000-0000-000000000001";
  await f.pool.query("UPDATE erp_stock_balances SET on_hand=0");
  await f.pool.execute(
    "INSERT INTO sales_items(public_id,name,name_search,default_price,active) VALUES(?,'B','b',1,1)",
    [other],
  );
  await f.pool.execute(
    "INSERT INTO erp_report_keys(public_id,raw_identity,sales_item_id) SELECT ?,CONCAT('native:',public_id),id FROM sales_items WHERE public_id=?",
    [randomUUID(), itemId],
  );
  assert.deepEqual((await admin(stock + "?q=fixture-sku")).rows[0].aliases, ["fixture-sku"]);
  assert.equal((await admin(stock + "?q=native")).rows.length, 0);
  const write = (body, status = 200) => admin(receipts, { body, status });
  const draft = await write(
    cmd("create", { day, lines: [itemId, other].map((itemId) => ({ itemId, qty: "1" })) }),
  );
  const confirm = cmd("confirm", draft);
  const posted = await write(confirm);
  const url = receipts + "/" + posted.id;
  const snapshot = await admin(url);
  await f.pool.execute("UPDATE users SET display_name='Tên mới' WHERE username='admin'");
  await f.pool.execute("UPDATE sales_items SET code='LIVE' WHERE public_id=?", [other]);
  const renamed = await admin(url + "?revision=2");
  assert.equal(renamed.actor, snapshot.actor);
  assert.equal(renamed.actorIsLive, false);
  assert.equal(renamed.lines[1].code, undefined);
  assert.equal((await admin(url + "?revision=1")).actorIsLive, true);
  const lookup = stock + "/operations/" + confirm.key;
  assert.deepEqual(await admin(lookup), { kind: "receipt", ...posted });
  await user(lookup, { status: 404 });
  await admin(stock + "/operations/" + other, { status: 400 });
  const reduce = (itemId) =>
    admin(adjustments, { body: cmd("adjust", { day, itemId, delta: "-1" }) });
  await reduce(itemId);
  const a = { itemId, before: "0", after: "-1" };
  const cancel = cmd("void", { ...posted, allowNegative: true, expectedNegatives: [a] });
  await write({ ...cancel, expectedNegatives: undefined }, 400);
  await write({ ...cancel, expectedNegatives: [a, a] }, 400);
  await write({ ...cancel, expectedNegatives: [{ ...a, before: "-1", after: "-2" }] }, 409);
  await write({ ...cancel, expectedNegatives: [a, { ...a, itemId: other }] }, 409);
  await reduce(other);
  assert.equal((await write(cancel, 409)).error.code, "STOCK_CONFLICT");
  assert.equal((await admin(receipts + "/" + posted.id)).status, "confirmed");
  assert.equal(
    (await admin(stock)).rows.every((r) => r.onHand === "0"),
    true,
  );
  const reviewed = { ...cancel, expectedNegatives: [a, { ...a, itemId: other }] };
  assert.equal((await write(reviewed, 409)).error.code, "STOCK_CONFLICT");
  assert.equal((await admin(url)).status, "confirmed");
  assert.deepEqual(
    (await admin(stock)).rows.map((r) => r.onHand),
    ["0", "0"],
  );
  assert.equal(await f.scalar("SELECT COUNT(*) FROM receipt_movement_allocations"), "2");
});

test("non-RFC manifest receipt identities are readable and voidable, but are not retry keys", async (t) => {
  const { admin, f, line } = await setup(t);
  const id = "12345678-0000-0000-0000-000000000001";
  const draft = await admin(receipts, { body: cmd("create", { day, lines: [line] }) });
  await f.pool.execute("UPDATE stock_receipts SET public_id=? WHERE public_id=?", [id, draft.id]);
  const path = receipts + "/" + id;
  assert.equal((await admin(path)).id, id);
  const body = cmd("void", { id, revision: 1 });
  await admin(receipts, { body: { ...body, key: id }, status: 400 });
  await admin(receipts, { body });
  assert.equal((await admin(path)).status, "void");
});

test("stock tables validate sort keys and paginate matching rows", async (t) => {
  const { admin, itemId } = await setup(t);
  const list = await admin(stock + "?sort=onHand&direction=desc&limit=10");
  assert.equal(list.total, 1);
  assert.equal(list.rows[0].id, itemId);
  for (const route of [stock, receipts, adjustments]) {
    await admin(route + "?sort=code&limit=20");
    await admin(route + "?sort=invalid", { status: 400 });
  }
});

test("immediate receipt checks both grants, posts one revision and void restores stock", async (t) => {
  const { f, user, grant, line } = await setup(t);
  await grant("view");
  await grant("receive");
  const body = cmd("create", { confirmNow: true, day, lines: [line] });
  await user(receipts, { body, status: 403 });
  await grant("confirm");
  const pin = await user(receipts, { body });
  assert.deepEqual(await user(receipts, { body }), pin);
  assert.equal(pin.revision, 1);
  assert.equal((await user(receipts + "/" + pin.id)).status, "confirmed");
  assert.equal(await f.scalar("SELECT on_hand FROM erp_stock_balances"), "10.5000");
  await grant("void");
  await user(receipts, { body: cmd("void", pin) });
  assert.equal(await f.scalar("SELECT on_hand FROM erp_stock_balances"), "10.0000");
});

test("stock omits deleted SKUs before counting, searching and exporting, but keeps inactive items", async (t) => {
  const { f, admin, itemId } = await setup(t);
  await f.pool.query("UPDATE sales_items SET active=0");
  assert.equal((await admin(stock + "?state=inactive")).rows[0].id, itemId);
  assert.equal((await admin(stock)).rows[0].active, false);
  await f.pool.query("UPDATE erp_stock_balances SET on_hand=0");
  await f.pool.query("UPDATE sales_items SET deleted_at=NOW(3)");
  for (const code of ["DEMO-SP01", "DEMO-SP02"])
    await f.pool.execute(
      "INSERT INTO sales_items(public_id,code,name,name_search,default_price,active,deleted_at) VALUES(?,?,?,?,1,0,NOW(3))",
      [randomUUID(), code, code, code],
    );
  for (const query of ["", "state=inactive", "state=active", "q=DEMO", "q=fixture-sku", "export=1"])
    assert.deepEqual(await admin(stock + "?limit=25&" + query), {
      rows: [],
      more: false,
      total: 0,
    });
  await f.pool.query("UPDATE sales_items SET deleted_at=NULL,active=1 WHERE id=1");
  const visible = await admin(stock + "?limit=25");
  assert.equal(visible.total, 1);
  assert.equal(visible.rows[0].id, itemId);
  assert.equal(visible.rows[0].onHand, "0");
});
test("deleting receipt and adjustment history preserves stock and blocks stale writes", async (t) => {
  const { admin, user, itemId, line } = await setup(t);
  for (const [path, kind, body, action] of [
    [receipts, "receipts", cmd("create", { day, lines: [line], confirmNow: true }), "void"],
    [adjustments, "adjustments", cmd("adjust", { day, itemId, delta: "2" }), "reverse"],
  ]) {
    const pin = await admin(path, { body });
    const before = await admin(stock);
    const rows = [{ kind, id: pin.id, revision: pin.revision }];
    const remove = "/api/erp/records/direct";
    await user(remove, { body: { rows }, status: 403 });
    const { token } = await admin(remove, { body: { rows } });
    await admin(remove, { body: { rows, token } });
    assert.ok((await admin(remove, { body: { rows, token } })).replayed);
    assert.equal((await admin(path)).rows.length, 0);
    await admin(path + "/" + pin.id, { status: 404 });
    await admin(path, { body: cmd(action, pin), status: 409 });
    assert.deepEqual((await admin(stock)).rows, before.rows);
  }
});
