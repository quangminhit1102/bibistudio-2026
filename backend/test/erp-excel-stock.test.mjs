import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createErpFixture } from "./helpers/erp.mjs";
import { withErpWrite } from "../dist/erp/transaction.js";
import { xlsx } from "../dist/erp/reports/excel.js";
import {
  readStock,
  checkStock,
  applyStockJob,
  stockPermissions,
} from "../dist/erp/excel-jobs/stock.js";

const read = (...rows) => readStock(xlsx({ Sheet1: [["Mã SKU", "Số lượng"], ...rows] }));
const form = () => ({
  action: "create",
  formId: randomUUID(),
  day: "2026-12-31",
  reason: "Nhập kho",
  notes: "Đủ hàng",
  lines: [],
});
async function fixture(t, size) {
  const f = await createErpFixture(t);
  const items = Array.from({ length: size }, (_, i) => [
    i + 1,
    randomUUID(),
    String(i).padStart(5, "0"),
    "Sổ",
    "so",
    1,
    1,
  ]);
  await f.pool.query(
    "INSERT INTO sales_items(id,public_id,code,name,name_search,default_price,active) VALUES ?",
    [items],
  );
  const commit = (grid, target, actor = f.actor) =>
    withErpWrite(
      f,
      actor,
      "stock.view",
      async (c) => applyStockJob(c, grid, await checkStock(c, grid, target), target, randomUUID()),
      { shared: true },
    );
  return { ...f, items, commit };
}

test("stock retains source coordinates, text SKU and detects manual duplicates", async (t) => {
  const f = await fixture(t, 2);
  const grid = await read(["00000", "1,5"], [], [1, 1], ["00001", 1], ["00001", 0]);
  const target = { ...form(), lines: [{ itemId: f.items[0][1], qty: "1" }] };
  const result = await checkStock(f.pool, grid, target);
  assert.deepEqual([...new Set(result.errors.map((e) => e.row))].sort(), [2, 4, 5, 6]);
  assert.ok(result.errors.some((e) => e.row === 5 && e.relatedRow === 6));
  assert.equal(grid.rows[0].values[0], "00000");
  await assert.rejects(f.commit(grid, target));
  assert.equal(await f.scalar("SELECT COUNT(*) FROM stock_receipts"), "0");
});

test("2350 stock lines post together and a failure on the final document rolls everything back", async (t) => {
  const f = await fixture(t, 2350);
  const grid = await read(...f.items.map((i) => [i[2], "1,5"]));
  const target = form();
  const before = await f.counts();
  await f.pool.query(
    "CREATE TRIGGER fail_last BEFORE INSERT ON receipt_line_versions FOR EACH ROW BEGIN IF NEW.sales_item_id=2350 THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='final stock line'; END IF; END",
  );
  await assert.rejects(f.commit(grid, target), /final stock line/);
  assert.deepEqual(await f.counts(), before);
  await f.pool.query("DROP TRIGGER fail_last");
  const ids = await f.commit(grid, target);
  assert.equal(ids.length, 3);
  const sizes = (
    await f.rows(
      "SELECT COUNT(*) n FROM receipt_line_versions GROUP BY version_id ORDER BY version_id",
    )
  ).map((r) => Number(r.n));
  assert.deepEqual(sizes, [1000, 1000, 350]);
  assert.equal(Number(await f.scalar("SELECT SUM(on_hand) FROM erp_stock_balances")), 3525);
});

test("split draft keeps first ID, requires create permission and rejects stale revision", async (t) => {
  const f = await fixture(t, 1001);
  const target = form();
  const { admin } = await f.http();
  const lines = [{ itemId: f.items[0][1], qty: "3" }];
  const pin = await admin("/api/erp/stock-receipts", {
    body: { action: "create", key: randomUUID(), day: target.day, reason: target.reason, lines },
  });
  const draft = {
    ...pin,
    action: "edit",
    day: target.day,
    reason: target.reason,
    notes: "Tiếp",
    lines,
  };
  const grid = await read(...f.items.slice(1).map((i) => [i[2], 1]));
  assert.ok(stockPermissions(draft, 1000).includes("stock.receive"));
  assert.ok(!stockPermissions(draft, 999).includes("stock.receive"));
  await f.pool.query(
    "INSERT INTO role_permissions VALUES ('system-user','stock.view'),('system-user','stock.update_receipt')",
  );
  const login = await f.auth.login({ username: "user01", password: f.secrets.userPassword });
  const actor = await f.auth.authenticate(login.accessToken);
  await assert.rejects(f.commit(grid, draft, actor), { status: 403 });
  const ids = await f.commit(grid, draft);
  assert.equal(ids[0], pin.id);
  assert.equal(ids.length, 2);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM stock_movements"), "0");
  assert.equal((await admin("/api/erp/stock-receipts/" + pin.id)).lines[0].qty, "3");
  await assert.rejects(f.commit(grid, draft), { status: 409 });
});
