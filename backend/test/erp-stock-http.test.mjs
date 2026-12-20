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
test("stock-only HTTP: drafts, net duplicate posting, immutable snapshots, ledger, override replay and reversal", async (t) => {
  const { f, admin, user, anonymous, grant, line, itemId } = await setup(t);
  await anonymous(stock, { status: 401 });
  await user(stock, { status: 403 });
  await grant("view");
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
  assert.equal(await f.scalar("SELECT COUNT(*) FROM receipt_movement_allocations"), "2");
  const move = cmd("adjust", { day, itemId, delta: "-20" });
  await adjust(move, 403);
  await grant("adjust");
  const change = await adjust(move);
  assert.equal((await user(adjustments + "/" + change.id)).direction, -1);
  assert.equal((await user(adjustments)).rows[0].id, change.id);
  assert.equal((await user(receipts + "?status=confirmed")).rows[0].id, pin.id);
  assert.equal((await balance()).onHand, "0.5");
  const cancel = cmd("void", posted);
  await write(cancel, 403);
  await grant("void");
  assert.equal((await write(cancel, 409)).error.details.itemId, itemId);
  const allowed = { ...cancel, allowNegative: true };
  await write(allowed, 403);
  await grant("override");
  await write(cancel, 409);
  await write({ ...allowed, reason: " " }, 400);
  const gone = await write(allowed);
  await write(cmd("void", gone), 409);
  assert.equal((await balance()).onHand, "-20");
  await f.pool.query("DELETE FROM role_permissions WHERE permission_id='stock.override'");
  await write(allowed, 403);
  await adjust(cmd("reverse", change));
  assert.equal((await balance()).adjusted, "0");
  assert.equal((await balance()).onHand, "0");
  const ledger = (await user(stock + "-movements?itemId=" + itemId)).rows;
  assert.deepEqual(
    ledger.map((x) => x.after),
    ["0", "-20", "0.5", "20.5"],
  );
  assert.equal(ledger[0].before, "-20");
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
