import { cleanupJobs } from "../dist/erp/excel-jobs/cleanup.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createErpFixture } from "./helpers/erp.mjs";
import { xlsx } from "../dist/erp/reports/excel.js";
import { templates } from "../dist/erp/sheet-import/sheet.js";
import { migrateExcel } from "../dist/erp/excel-jobs/schema.js";
const base = "/api/erp/excel-jobs";
const sha = (b) => createHash("sha256").update(b).digest("hex");
async function fixture(t) {
  process.env.ERP_EXCEL_LIMITS = JSON.stringify({
    customers: 5000,
    items: 5000,
    prices: 5000,
    sales: 5000,
    stock: 5000,
  });
  const f = await createErpFixture(t);
  const c = await f.pool.getConnection();
  try {
    await migrateExcel(c);
  } finally {
    c.release();
  }
  const { admin, user } = await f.http();
  async function preview(kind, rows, target = null) {
    const { sheet, headers } =
      templates[kind] ??
      (kind === "prices"
        ? { sheet: "Bảng giá", headers: ["Mã SKU", "Mã khách", "Giá"] }
        : { sheet: "Nhập kho", headers: ["Mã SKU", "Số lượng"] });
    const bytes = xlsx({ [sheet]: [headers, ...rows] });
    const body = { key: randomUUID(), size: bytes.length, sha256: sha(bytes), kind, target };
    let job = await admin(base, { body });
    const url = base + "/" + job.id;
    await user(url, { status: 404 });
    for (const i of job.missingParts) {
      const rawBody = bytes.subarray(i * 524288, (i + 1) * 524288);
      await admin(url + "/parts/" + i + "?sha256=" + sha(rawBody), {
        method: "PUT",
        contentType: "application/octet-stream",
        rawBody,
      });
    }
    do {
      job = await admin(url + "/validate", { body: {} });
    } while (job.state === "validating");
    const confirm = { key: randomUUID(), previewVersion: job.previewVersion };
    return {
      url,
      job,
      commit: (status = 200) => admin(url + "/commit", { status, body: confirm }),
    };
  }
  return { admin, preview, f };
}
test("one receipt across two tabs, stable replay, revoked preview and late failure rollback", async (t) => {
  const { admin, preview, f } = await fixture(t);
  const first = await preview("customers", [["K1", "Lan", "Cá nhân", "Có"]]);
  assert.equal(first.job.state, "ready");
  const stale = await preview("customers", [["K2", "Hoa", "Cá nhân", "Có"]]);
  const [a, b] = await Promise.all([first.commit(), first.commit()]);
  assert.deepEqual(a, b);
  assert.equal(a.count, 1);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM excel_receipts"), "1");
  await stale.commit(409);
  assert.equal((await admin(stale.url)).state, "stale");
  // The reconciliation handler waits for the writing connection, even if the ERP response was lost.
  const writer = await f.pool.getConnection();
  try {
    await writer.beginTransaction();
    await writer.execute("SELECT id FROM excel_jobs WHERE id=? FOR UPDATE", [stale.job.id]);
    const pending = admin(stale.url);
    await writer.execute("UPDATE excel_jobs SET state='cancelled' WHERE id=?", [stale.job.id]);
    await writer.commit();
    assert.equal((await pending).state, "cancelled");
  } finally {
    await writer.rollback();
    writer.release();
  }
  const before = await f.scalar("SELECT COUNT(*) FROM customers");
  const later = await preview("customers", [
    ["K3", "C", "Cá nhân", "Có"],
    ["K4", "D", "Cá nhân", "Có"],
  ]);
  await f.pool.query(
    "CREATE TRIGGER excel_test_fail BEFORE INSERT ON excel_receipts FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='test failure'",
  );
  await later.commit(503);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM customers"), before);
  assert.equal((await admin(later.url)).state, "ready");
  await f.pool.query("DROP TRIGGER excel_test_fail");
  assert.equal((await later.commit()).count, 2);
  assert.deepEqual(
    (await f.rows("SELECT code FROM customers ORDER BY code")).map((r) => r.code),
    ["KH-1", "KH-2", "KH-3"],
  );
});
test("cross-batch duplicate blocks the whole upload and preserves Excel coordinates", async (t) => {
  const { admin, preview, f } = await fixture(t);
  const before = await f.scalar("SELECT COUNT(*) FROM sales_items");
  const rows = Array.from({ length: 501 }, (_, i) => [
    "SP" + i,
    "Sổ",
    "Cuốn",
    "1000",
    "00" + i,
    "Sổ tay",
  ]);
  rows[500][0] = rows[0][0];
  const { job, url } = await preview("items", rows);
  assert.equal(job.state, "invalid");
  assert.equal(job.previewVersion, null);
  const result = await admin(url + "/errors");
  assert.deepEqual([...new Set(result.rows.map((r) => r.row))], [2, 502]);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_items"), before);
  assert.ok((await admin(url + "/errors.xlsx", { binary: true })).length > 100);
});
test("imports a full catalogue, customer price, draft sale and posted receipt without duplicate effects", async (t) => {
  const { f, preview, admin } = await fixture(t);
  async function save(kind, rows, target) {
    const { job, commit, url } = await preview(kind, rows, target);
    if (job.state !== "ready")
      assert.fail(JSON.stringify((await admin(url + "/errors")).rows.slice(0, 2)));
    const result = await commit();
    assert.deepEqual(await commit(), result);
    return result;
  }
  await save("customers", [["K1", "Lan", "Cá nhân", "Có"]]);
  await save("items", [
    ["S1", "Sổ", "Cuốn", "12345", "0001", "Sổ tay"],
    ["S2", "Thiệp", "Tờ", "6789", "0002", "Thiệp"],
  ]);
  await save("prices", [
    ["S1", "K1", "11000"],
    ["S2", "K1", "X"],
  ]);
  const blocked = await preview("sales", [["A", "2026-12-31", "K1", "Có", "S2", "1", "6789", ""]]);
  assert.equal(blocked.job.state, "invalid");
  const sale = await save("sales", [["B", "2026-12-31", "K1", "Có", "S1", "2", "11000", ""]]);
  assert.equal(sale.ids.length, 1);
  const code = await f.scalar("SELECT code FROM sales_items WHERE barcode='0001'");
  const sum = () => f.scalar("SELECT COALESCE(SUM(on_hand),0) FROM erp_stock_balances");
  assert.equal(Number(await sum()), 0);
  const target = {
    action: "create",
    day: "2026-12-31",
    formId: randomUUID(),
    notes: "",
    reason: "Nhập kho",
    lines: [],
  };
  const repeated = await preview(
    "stock",
    [["S1", "1"], ...Array.from({ length: 499 }, (_, i) => ["missing" + i, "1"]), [code, "2"]],
    target,
  );
  assert.equal(repeated.job.state, "invalid");
  const errors = await admin(repeated.url + "/errors");
  assert.equal(errors.rows[0].row, 2);
  assert.equal(errors.rows[0].relatedRow, 502);
  const stock = await save("stock", [["S1", "7"]], {
    action: "create",
    day: "2026-12-31",
    formId: randomUUID(),
    notes: "",
    reason: "Nhập kho",
    lines: [],
  });
  assert.equal(stock.ids.length, 1);
  assert.equal(Number(await sum()), 7);
  assert.equal(Number(await f.scalar("SELECT COUNT(*) FROM excel_receipts")), 5);
  await f.pool.execute(
    "UPDATE excel_jobs SET expires_at=UTC_TIMESTAMP(3)-INTERVAL 1 DAY WHERE id=?",
    [stock.jobId],
  );
  const c = await f.pool.getConnection();
  try {
    await cleanupJobs(c);
  } finally {
    c.release();
  }
  const after = await admin(base + "/" + stock.jobId);
  assert.equal(after.target, null);
  assert.deepEqual(after.receipt, stock);
  const aliases = [
    ["S1", "K1", "123"],
    ...Array.from({ length: 499 }, (_, i) => ["missing" + i, "", "5"]),
    [code, "K1", "100"],
  ];
  const dup = await preview("prices", aliases);
  assert.equal(dup.job.state, "invalid");
  const first = await admin(dup.url + "/errors");
  assert.equal(first.rows[0].relatedRow, 502);
  assert.equal(first.rows[0].row, 2);
  assert.equal(Number(await sum()), 7);
  assert.equal(await f.scalar("SELECT source FROM stock_movements"), "receipt");
  const confirm = {
    key: randomUUID(),
    action: "confirm",
    id: sale.ids[0],
    revision: 1,
    reason: "Kiểm tra phiếu nhập Excel",
  };
  const orders = "/api/erp/sales-orders";
  assert.equal((await admin(orders, { body: confirm })).revision, 2);
  await admin(orders, { body: confirm });
  assert.equal(Number(await sum()), 5);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_customer_month WHERE order_count=1"), "1");
});

test("batch writes keep per-cell history, rollback late failures and leave drafts unposted", async (t) => {
  const { f, preview } = await fixture(t);
  const count = async (table) => Number(await f.scalar("SELECT COUNT(*) FROM " + table));
  const save = async (kind, rows) => {
    const attempt = await preview(kind, rows);
    assert.equal(attempt.job.state, "ready");
    const result = await attempt.commit();
    assert.deepEqual(await attempt.commit(), result);
    return result;
  };
  await save("customers", [["K1", "Lan", "Cá nhân", "Có"]]);
  await save("items", [
    ["S1", "Sổ", "Cuốn", "5000", "001", "Sổ tay"],
    ["S2", "Thiệp", "Tờ", "3000", "002", "Thiệp"],
  ]);
  await save("prices", [
    ["S1", "K1", "4500"],
    ["S2", "K1", "X"],
  ]);
  await save("prices", [
    ["S1", "K1", "X"],
    ["S2", "K1", "2600"],
  ]);
  assert.equal(
    await f.scalar(
      "SELECT COUNT(*) FROM customer_price_versions v JOIN erp_operations o ON o.id=v.operation_id WHERE o.actor_id=v.actor_id AND o.to_revision=v.generation",
    ),
    "4",
  );
  assert.equal(Number(await f.scalar("SELECT price FROM customer_prices")), 2600);
  const sale = (i) => ["P" + i, "2026-12-20", "K1", "Có", "S1", "2", "5000", ""];
  assert.equal((await preview("sales", [sale(1)])).job.state, "invalid");
  await save("prices", [
    ["S1", "K1", "0"],
    ["S2", "K1", "0"],
  ]);
  assert.equal(await count("customer_prices"), 0);
  assert.equal(await count("customer_price_versions"), 6);
  const draft = await preview(
    "sales",
    Array.from({ length: 101 }, (_, i) => sale(i)),
  );
  assert.equal(draft.job.state, "ready");
  const operationCount = await count("erp_operations");
  await f.pool.query(
    "CREATE TRIGGER fail_second_group BEFORE INSERT ON sales_order_versions FOR EACH ROW BEGIN IF NEW.reason='Nhập nháp Excel: P100' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='late failure'; END IF; END",
  );
  await draft.commit(503);
  assert.equal(await count("sales_orders"), 0);
  assert.equal(await count("erp_operations"), operationCount);
  await f.pool.query("DROP TRIGGER fail_second_group");
  const receipt = await draft.commit();
  assert.equal(receipt.ids.length, 101);
  assert.deepEqual(await draft.commit(), receipt);
  assert.equal(await count("stock_movements"), 0);
  assert.equal(await count("erp_customer_month"), 0);
  assert.equal(await count("erp_product_month"), 0);
  assert.equal(
    await f.scalar(
      "SELECT COUNT(DISTINCT o.data_revision) FROM erp_operations o JOIN sales_order_versions v ON v.id=o.to_order_version_id JOIN erp_order_current cur ON cur.current_version_id=v.id WHERE o.order_id=v.order_id AND v.status=0",
    ),
    "101",
  );
  assert.equal(await f.scalar("SELECT COUNT(*) FROM audit_logs WHERE action='erp.create'"), "101");
  assert.equal(
    await f.scalar("SELECT COUNT(*) FROM audit_logs WHERE action LIKE 'erp.pricing.%'"),
    "6",
  );
});

test("billing import validates before commit and replays without duplicating customers", async (t) => {
  const { f, preview } = await fixture(t);
  const row = [
    "K1",
    "Lan",
    "Cá nhân",
    "Có",
    "",
    "shop@example.com",
    "Cửa hàng",
    "",
    "",
    "Công ty Mây",
    "Trụ sở",
    "0012345678",
  ];
  const bad = await preview("customers", [
    [...row, "valid@example.com; bad"],
    ["K2", "Nam", "Cá nhân", "Không"],
  ]);
  assert.ok(bad.job.errorCount > 0);
  assert.equal(Number(await f.scalar("SELECT COUNT(*) FROM customers")), 0);
  const valid = await preview("customers", [
    [...row, "a@example.com; b@example.com, A@example.com"],
  ]);
  assert.equal(valid.job.state, "ready");
  const receipt = await valid.commit();
  assert.deepEqual(await valid.commit(), receipt);
  assert.equal(Number(await f.scalar("SELECT COUNT(*) FROM customers")), 1);
  const [[record]] = await f.pool.query("SELECT extra FROM customers WHERE name='Lan'");
  assert.deepEqual(typeof record.extra === "string" ? JSON.parse(record.extra) : record.extra, {
    companyName: "Công ty Mây",
    billingAddress: "Trụ sở",
    taxCode: "0012345678",
    invoiceEmails: "a@example.com, b@example.com",
  });
});

test("PMH groups own matching numbers across chunks and both import paths", async (t) => {
  const { admin, preview, f } = await fixture(t);
  await (await preview("customers", [["KH-1", "Lan", "Cá nhân", "Có"]])).commit();
  await (await preview("items", [["SP-1", "Sổ", "Cuốn", "1000", "0001", "Sổ"]])).commit();
  const sale = (group, qty) => [group, "2026-12-30", "KH-1", "Có", "SP-1", String(qty), "1000", ""];
  const rows = Array.from({ length: 102 }, (_, i) => sale("PMH-" + (102 - i), 102 - i));
  const batch = await preview("sales", rows);
  assert.equal(batch.job.state, "ready");
  const receipt = await batch.commit();
  assert.deepEqual(await batch.commit(), receipt);
  const read = () =>
    f.rows(`SELECT o.code, JSON_UNQUOTE(JSON_EXTRACT(v.field_provenance,'$.sheetGroup')) reference, l.qty
    FROM sales_orders o JOIN sales_order_versions v ON v.id=o.current_version_id
    JOIN sales_line_versions l ON v.id=l.order_version_id ORDER BY o.id`);
  const imported = await read();
  assert.equal(imported.length, 102);
  for (const r of imported) {
    assert.equal(r.code, r.reference);
    assert.equal(r.code, "PMH-" + Number(r.qty));
  }
  const { sheet, headers } = templates.sales;
  const path = "/api/erp/sheet-import/sales/";
  async function legacy(lines) {
    const file = xlsx({ [sheet]: [headers, ...lines] }).toString("base64");
    const { errors, token } = await admin(path + "preview", { body: { file } });
    return { errors, commit: () => admin(path + "commit", { body: { file, token } }) };
  }
  const next = await legacy([sale("external", 103), sale("PMH-105", 105), sale("PMH-104", 104)]);
  assert.deepEqual(next.errors, []);
  await next.commit();
  assert.ok((await next.commit()).replayed);
  const after = await read();
  assert.equal(after.length, 105);
  for (const r of after.slice(102)) assert.equal(r.code, "PMH-" + Number(r.qty));
  const collision = [sale("PMH-103", 1)];
  assert.ok((await legacy(collision)).errors.length);
  assert.equal((await preview("sales", collision)).job.state, "invalid");
  assert.deepEqual(await read(), after);
  assert.equal(
    Number(
      await f.scalar(
        "SELECT next_value FROM erp_sequences WHERE document_type=0 AND period='000000'",
      ),
    ),
    106,
  );
});
