import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { createErpFixture } from "./helpers/erp.mjs";
import { mapWorkbook } from "../dist/erp/import/mapping.js";
import { preflightWorkbook } from "../dist/erp/import/preflight.js";
import { identityCandidates } from "../dist/erp/import/identity.js";
import { stageWorkbook } from "../dist/erp/import/staging.js";
import { withErpWrite } from "../dist/erp/transaction.js";
import { rebuildErp } from "../dist/erp/rebuild.js";
import { applyTransition, transitionPayloadHash } from "../dist/erp/transitions.js";
import {
  reconcileBatch,
  verifyReconcileReceipt,
  verifyReconcileReceiptInTransaction,
} from "../dist/erp/import/reconcile.js";
const S = {
  customers: "Khách Hàng",
  skus: "SP",
  orders: "Lịch Sử Đơn Hàng",
  receipts: "Nhập Kho",
  stock: "Tồn Kho",
};
for (const section of ["customer", "product"])
  test(`reconciliation rejects cached ${section} amounts after a report gap without staged orders`, async (t) => {
    const f = await createErpFixture(t),
      i = sourceFixture();
    if (section === "customer")
      i.workbook.cells.find((c) => c.sheet === S.orders && c.address === "G27").value = "";
    i.workbook.cells.push({
      sheet: S.orders,
      address: section === "customer" ? "H27" : "J107",
      value: "123",
      type: "n",
      formula: null,
      rawPartHash: "a".repeat(64),
    });
    const b = await stageWorkbook(f, f.actor, i);
    const result = await reconcileBatch(f, f.actor, { batchId: b.batchId, manifest: i.manifest });
    assert.equal(result.ok, false);
    assert.ok(result.pending.some((item) => item.startsWith("REPORT_BASELINE_GAP:")));
  });
test("omitted visible-order hidden flags reconcile with the canonical staged manifest", async (t) => {
  const f = await createErpFixture(t),
    i = sourceFixture();
  for (const row of i.manifest.rows)
    if (row.kind === "order" && row.hidden === false) delete row.hidden;
  const b = await stageWorkbook(f, f.actor, i);
  const r = await reconcileBatch(f, f.actor, { batchId: b.batchId, manifest: i.manifest });
  assert.equal(r.ok, true);
  assert.equal(
    (await verifyReconcileReceipt(f, f.actor, b.batchId, r.receiptHash)).receiptHash,
    r.receiptHash,
  );
});
test("reconciliation rejects mapped Website customers without overwriting their fields", async (t) => {
  const f = await createErpFixture(t),
    i = sourceFixture();
  const customer = i.mapped.customers[0];
  await f.pool.execute(
    "INSERT INTO customers(id,code,name,address,kind,code_provenance,vat_enabled,created_at,updated_at) VALUES(?,?,'Website name','Website address','individual','legacy_internal',0,NOW(3),NOW(3))",
    [customer.businessId, "website"],
  );
  const b = await stageWorkbook(f, f.actor, i);
  await assert.rejects(reconcileBatch(f, f.actor, { batchId: b.batchId, manifest: i.manifest }), {
    status: 409,
  });
  assert.equal(
    await f.scalar("SELECT name FROM customers WHERE id=?", [customer.businessId]),
    "Website name",
  );
});
function sourceFixture({
  reportYear = 2026,
  future = false,
  hidden = false,
  stockMismatch = false,
  badBaseline = false,
  overridePrice,
  unmatchedAlias = false,
  spacedAlias = false,
  collidingAliases = false,
  unusedPaddedAlias = false,
  invalidStockBarcode = false,
} = {}) {
  const cells = [],
    skus = new Map(),
    customers = new Map(),
    zero = new Set([25, 42, 43]);
  const approval = {
    mappingVersion: "approved-v1",
    approvedBy: "Minh/Q7",
    customerRows: {},
    businessRows: {},
    reportOnlyCodes: ["a11", "8938565196437"],
    skuAliases: {},
    exceptions: {},
  };
  const put = (sheet, row, column, value, type = "inlineStr", numberFormat) => {
    let letters = "";
    for (let c = column; c; c = Math.floor((c - 1) / 26))
      letters = String.fromCharCode(65 + ((c - 1) % 26)) + letters;
    cells.push({
      sheet,
      address: letters + row,
      type,
      value,
      ...(numberFormat ? { numberFormat } : {}),
      formula: null,
      rawPartHash: "a".repeat(64),
    });
  };
  for (let i = 1; i <= 23; i++) {
    const id = randomUUID(),
      name = "Customer" + String(i).padStart(2, "0");
    customers.set(i, { id, name });
    approval.customerRows[`${S.customers}!${i + 1}`] = id;
    ["1", "C" + i, name, "Address", "Không"].forEach((v, c) => put(S.customers, i + 1, c + 1, v));
  }
  for (let i = 1; i <= 67; i++) {
    const id = randomUUID();
    skus.set(i, id);
    approval.businessRows[`SP!${i + 1}`] = id;
    ["1", "SKU" + i, invalidStockBarcode && i === 25 ? "" : "K" + i, "cái", "1000"].forEach(
      (v, c) => put(S.skus, i + 1, c + 1, v, c === 4 ? "n" : "inlineStr"),
    );
  }
  const orders = [
    { row: 2, info: "", amount: "899123000" },
    { row: 12, info: "K1,100,17000|", amount: "1500000" },
    { row: 16, info: "K3,1,2700000|", amount: "6700000" },
    { row: 25, info: "a11,300,2200|", amount: "660000" },
    { row: 78, info: "8938565196437,200,12000|", amount: "2400000" },
  ];
  let row = 3,
    customer = 2;
  for (let sku = 4; sku <= 67; sku++) {
    if (zero.has(sku)) continue;
    while (orders.some((o) => o.row === row)) row++;
    orders.push({ row: row++, info: `K${sku},1,0|`, amount: "0", customer: (customer++ % 22) + 2 });
  }
  for (row = 2; orders.length < 151; row++)
    if (!orders.some((o) => o.row === row))
      orders.push({
        row,
        info: "K1,1,0|".repeat(row === 88 ? 32 : 1),
        amount: "0",
        customer: (row % 22) + 2,
      });
  let other = 0n;
  for (const o of orders)
    for (const token of o.info.split("|").filter(Boolean)) {
      const [k, q] = token.split(",");
      if (k === "K1") other += BigInt(q);
    }
  const aliases = [
    spacedAlias ? " AliasA " : "AliasA",
    collidingAliases ? "AliasA " : "AliasB",
    "AliasC",
    "AliasD",
  ];
  orders[0].info =
    `K1,${72150n - other},0|K2,1,899123000|` + aliases.map((k) => `${k},1,0|`).join("");
  for (const o of orders) {
    o.visible = !(hidden && o.row === 3);
    o.year = future && o.row === 2 ? 2027 : 2026;
    const name =
      unmatchedAlias && (o.customer ?? 1) === 1
        ? "Unmatched approved alias"
        : customers.get(o.customer ?? 1).name;
    if (unmatchedAlias && (o.customer ?? 1) === 1)
      approval.customerRows[`${S.orders}!${o.row}`] = customers.get(1).id;
    [`${o.year}-07-01T00:00:00`, name, o.amount, o.info, o.visible ? "1" : "0"].forEach((v, c) =>
      put(S.orders, o.row, c + 1, v, c === 0 ? "d" : c === 2 ? "n" : c === 4 ? "b" : "inlineStr"),
    );
    approval.businessRows[`${S.orders}!${o.row}`] = randomUUID();
    for (let i = 1; i < o.info.split("|").length; i++)
      approval.businessRows[`${S.orders}!${o.row}:4:${i}`] = randomUUID();
  }
  for (let sku = 1; sku <= 67; sku++) {
    const r = sku + 3,
      qty = zero.has(sku) ? "0" : sku === 1 ? "72154" : "1";
    ["1", "2026-08-24T08:00:00", "K" + sku, "SKU" + sku, "cái", qty].forEach((v, c) =>
      put(S.receipts, r, c + 1, v, c === 1 ? "d" : c === 5 ? "n" : "inlineStr"),
    );
    approval.businessRows[`${S.receipts}!${r}`] = randomUUID();
    approval.businessRows[`${S.receipts}!${r}:6`] = randomUUID();
    const sold = hidden && sku === 4 ? "0" : qty;
    if (invalidStockBarcode && sku === 25) put(S.stock, r, 2, ...invalidStockBarcode);
    else put(S.stock, r, 2, "K" + sku);
    put(S.stock, r, 3, "SKU" + sku);
    put(S.stock, r, 5, qty, "n");
    put(S.stock, r, 6, sold, "n");
    put(
      S.stock,
      r,
      7,
      stockMismatch && [4, 5].includes(sku)
        ? sku === 4
          ? "1"
          : "-1"
        : hidden && sku === 4
          ? "1"
          : "0",
      "n",
    );
  }
  const fp = (sheet, r, width, col = null, ordinal = null) => {
    const fields = Array.from({ length: width }, (_, i) => {
      const c = cells.find(
        (c) => c.sheet === sheet && c.address === String.fromCharCode(65 + i) + r,
      );
      return { value: c?.value ?? null, type: c?.type ?? null };
    });
    return createHash("sha256")
      .update(
        JSON.stringify([
          sheet === S.receipts ? "receipt_decision_v3" : "source_decision_v2",
          sheet,
          r,
          col,
          ordinal,
          fields,
          false,
          new Date(fields[sheet === S.orders ? 0 : 1].value + "+07:00").toISOString(),
          ...(sheet === S.receipts ? [fields[2].value] : []),
        ]),
      )
      .digest("hex");
  };
  for (const r of [12, 16, 25, 78])
    approval.exceptions[`${S.orders}!${r}`] = {
      fingerprint: fp(S.orders, r, 5),
      reference: "Minh/Q7",
    };
  for (let n = 3; n <= 6; n++)
    approval.skuAliases[`${S.orders}!2:4:${n}`] = {
      businessId: skus.get(1),
      fingerprint: fp(S.orders, 2, 5, 4, n),
    };
  for (const sku of zero) {
    const r = sku + 3;
    approval.exceptions[`${S.receipts}!${r}`] = {
      fingerprint: fp(S.receipts, r, 6),
      reference: "Minh/Q7",
    };
  }
  put(S.orders, 2, 7, `DOANH THU THEO KHÁCH HÀNG - ${reportYear}`);
  put(S.orders, 3, 7, "Khách hàng");
  for (let m = 1; m <= 12; m++) put(S.orders, 3, 7 + m, "T" + m);
  for (let c = 1; c <= 23; c++) {
    put(
      S.orders,
      c + 3,
      7,
      unmatchedAlias && c === 1 ? "Unmatched approved alias" : customers.get(c).name,
    );
    for (let m = 1; m <= 12; m++)
      put(
        S.orders,
        c + 3,
        7 + m,
        c === 1 && m === 7 && reportYear === 2026 ? (future ? "11260000" : "910383000") : "0",
        "n",
      );
  }
  put(S.orders, 27, 7, "Tổng cộng");
  put(S.orders, 35, 7, "Mã sản phẩm");
  const cache = [];
  for (let sku = 1; sku <= 67; sku++) {
    if (zero.has(sku)) continue;
    cache.push({
      key: "K" + sku,
      name: "SKU" + sku,
      qty: sku === 1 ? "72150" : hidden && sku === 4 ? "0" : "1",
      amount: sku === 1 ? "1700000" : sku === 2 ? "899123000" : sku === 3 ? "2700000" : "0",
    });
  }
  for (const key of aliases) cache.push({ key, name: "SKU1", qty: "1", amount: "0" });
  if (unusedPaddedAlias) cache.push({ key: "AliasA ", name: "SKU1", qty: "0", amount: "0" });
  cache.push(
    { key: "a11", name: "a11", qty: "300", amount: "660000" },
    { key: "8938565196437", name: "8938565196437", qty: "200", amount: "2400000" },
  );
  for (const [i, c] of cache.entries()) {
    let qty = c.qty,
      amount = c.amount;
    if (reportYear !== 2026) {
      qty = "0";
      amount = "0";
    } else if (future) {
      if (c.key === "K1") qty = String(BigInt(qty) - BigInt(orders[0].info.split(",")[1]));
      if (c.key === "K2" || c.key.startsWith("Alias")) {
        qty = "0";
        amount = "0";
      }
    }
    [c.key, c.name, qty, badBaseline && i === 0 ? String(BigInt(amount) + 1n) : amount].forEach(
      (v, col) => put(S.orders, i + 36, col + 7, v, col >= 2 ? "n" : "inlineStr"),
    );
  }
  if (overridePrice !== undefined) {
    put(S.skus, 1, 6, customers.get(1).name);
    put(S.skus, 2, 6, overridePrice, "n");
  }
  const workbook = {
      sha256: "b".repeat(64),
      cells,
      rawParts: new Map(),
      date1904: false,
      externalRelationships: [],
    },
    mapped = mapWorkbook(workbook, approval);
  assert.deepEqual(mapped.issues, []);
  const manifest = {
    datasetId: randomUUID(),
    sourceSha256: workbook.sha256,
    sourceVersion: "approved-v1",
    mappingVersion: approval.mappingVersion,
    importerVersion: "test-i1",
    approvalRef: "Minh/approved-manifest",
    rows: identityCandidates(mapped).map((r) => ({
      ...r,
      businessId: r.businessId ?? randomUUID(),
    })),
  };
  return { workbook, mapped, manifest, approval, preflight: preflightWorkbook(workbook) };
}
async function staged(t, options) {
  const f = await createErpFixture(t),
    input = sourceFixture(options),
    batch = await stageWorkbook(f, f.actor, input);
  return {
    f,
    input,
    batch,
    run: () => reconcileBatch(f, f.actor, { batchId: batch.batchId, manifest: input.manifest }),
  };
}
test("accepted Excel exceptions reconcile both money bases and ending stock only", async (t) => {
  const { f, run, batch } = await staged(t),
    before = await f.counts();
  let inserts = 0;
  const acquire = f.pool.getConnection.bind(f.pool);
  f.pool.getConnection = async () => {
    const c = await acquire(),
      execute = c.execute.bind(c);
    c.execute = (sql, ...args) => {
      if (String(sql).startsWith("INSERT INTO reconciliation_exceptions")) inserts++;
      return execute(sql, ...args);
    };
    return c;
  };
  const r = await run();
  assert.equal(inserts, 1);
  assert.equal(r.ok, true);
  assert.equal(r.customerSubtotal, "910383000");
  assert.equal(r.productSubtotal, "906583000");
  assert.equal(r.discrepancy, "3800000");
  assert.equal(r.reportOnlyQty, "500");
  assert.equal(r.reportOnlyAmount, "3060000");
  assert.equal(r.revenueQty, "72717");
  assert.equal(r.stockSoldQty, "72217");
  assert.equal(r.endingOnly, true);
  assert.deepEqual(r.stockMismatches, []);
  assert.deepEqual(r.pending, []);
  assert.equal(r.customerMonthCellsCompared, 276);
  assert.equal(r.productKeysCompared, 70);
  assert.equal(r.skuRowsCompared, 67);
  assert.equal(r.nativeSimulation.subtotal, "72217000");
  assert.equal(r.dataRevision, "0");
  assert.equal(
    (await verifyReconcileReceipt(f, f.actor, batch.batchId, r.receiptHash)).receiptHash,
    r.receiptHash,
  );
  assert.equal((await run()).receiptHash, r.receiptHash);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM reconciliation_runs"), "1");
  assert.equal(
    await f.scalar("SELECT COUNT(*) FROM reconciliation_exceptions WHERE resolution=1"),
    "7",
  );
  for (const table of [
    "sales_orders",
    "stock_receipts",
    "stock_movements",
    "erp_operations",
    "erp_stock_balances",
  ])
    assert.equal((await f.counts())[table], before[table]);
});
test("tampered cached product baseline fails without forcing customer and product totals equal", async (t) => {
  const { f, run, batch } = await staged(t, { badBaseline: true }),
    r = await run();
  assert.equal(r.ok, false);
  assert.equal(r.customerSubtotal, "910383000");
  assert.equal(r.productSubtotal, "906583000");
  assert.ok(r.pending.some((p) => p.startsWith("PRODUCT_BASELINE")));
  await assert.rejects(verifyReconcileReceipt(f, f.actor, batch.batchId, r.receiptHash), {
    status: 409,
  });
});
test("offsetting SKU errors cannot pass merely because total ending stock is zero", async (t) => {
  const { run } = await staged(t, { stockMismatch: true }),
    r = await run();
  assert.equal(r.ok, false);
  assert.equal(r.stockMismatches.length, 2);
});
test("hidden source orders are excluded in visible scope but retained in all scope", async (t) => {
  const { run } = await staged(t, { hidden: true }),
    r = await run();
  assert.equal(r.ok, true);
  assert.equal(r.scopes.visible.revenueQty, "72716");
  assert.equal(r.scopes.all.revenueQty, "72717");
  assert.equal(r.scopes.visible.stockSoldQty, "72216");
  assert.equal(r.scopes.all.stockSoldQty, "72217");
});
test("two-year report scope does not mix other-year money into the frozen report year", async (t) => {
  const { run } = await staged(t, { future: true }),
    r = await run();
  assert.equal(r.ok, true);
  assert.equal(r.customerSubtotal, "11260000");
  assert.equal(r.productSubtotal, "7460000");
  assert.equal(r.customerMonthCellsCompared, 276);
});
test("empty report year certifies zero money in both scopes without inventing dated stock history", async (t) => {
  const { run } = await staged(t, { reportYear: 2028 }),
    r = await run();
  assert.equal(r.ok, true);
  assert.equal(r.customerSubtotal, "0");
  assert.equal(r.productSubtotal, "0");
  assert.equal(r.scopes.all.customerSubtotal, "0");
  assert.equal(r.revenueQty, "0");
  assert.equal(r.endingOnly, true);
});
test("receipt verification rejects stale revision, changed manifest, evidence and scalar corruption", async (t) => {
  const { f, run, batch, input } = await staged(t),
    r = await run();
  await f.pool.execute("UPDATE erp_aggregate_control SET data_revision=1 WHERE id=1");
  await assert.rejects(verifyReconcileReceipt(f, f.actor, batch.batchId, r.receiptHash), {
    status: 409,
  });
  await f.pool.execute("UPDATE erp_aggregate_control SET data_revision=0 WHERE id=1");
  const changed = structuredClone(input.manifest);
  changed.approvalRef = "changed approval";
  await assert.rejects(reconcileBatch(f, f.actor, { batchId: batch.batchId, manifest: changed }), {
    status: 409,
  });
  await f.pool.execute(
    "UPDATE reconciliation_runs SET customer_subtotal=customer_subtotal+1 WHERE receipt_hash=?",
    [r.receiptHash],
  );
  await assert.rejects(verifyReconcileReceipt(f, f.actor, batch.batchId, r.receiptHash), {
    status: 409,
  });
  await f.pool.execute(
    "UPDATE reconciliation_runs SET customer_subtotal=customer_subtotal-1 WHERE receipt_hash=?",
    [r.receiptHash],
  );
  await f.pool.execute("UPDATE reconciliation_exceptions SET decision_version=2");
  await assert.rejects(verifyReconcileReceipt(f, f.actor, batch.batchId, r.receiptHash), {
    status: 409,
  });
  await f.pool.execute("UPDATE reconciliation_exceptions SET decision_version=1");
  await f.pool.execute(
    "UPDATE reconciliation_runs SET evidence=JSON_SET(evidence,'$.baselineVersion','forged') WHERE receipt_hash=?",
    [r.receiptHash],
  );
  await assert.rejects(verifyReconcileReceipt(f, f.actor, batch.batchId, r.receiptHash), {
    status: 409,
  });
});
test("source or baseline tampering after staging cannot mint a fresh reconciliation certificate", async (t) => {
  const { f, run, batch } = await staged(t),
    r = await run();
  await f.pool.execute(
    "UPDATE import_rows SET payload=JSON_SET(payload,'$.value','-1') WHERE sheet=? AND column_ref='J' AND row_no=36 AND kind=7",
    [S.orders],
  );
  await assert.rejects(run(), { status: 409 });
  await assert.rejects(verifyReconcileReceipt(f, f.actor, batch.batchId, r.receiptHash), {
    status: 409,
  });
});
test("private receipts require current actor ownership and reject unbranded publisher connections", async (t) => {
  const { f, run, batch } = await staged(t),
    r = await run();
  await assert.rejects(verifyReconcileReceiptInTransaction(f.pool, batch.batchId, r.receiptHash), {
    status: 403,
  });
  const verified = await withErpWrite(f, f.actor, "imports.commit", (c) =>
    verifyReconcileReceiptInTransaction(c, batch.batchId, r.receiptHash),
  );
  assert.equal(verified.receiptHash, r.receiptHash);
  await f.pool.execute("UPDATE import_batches SET owner_id=NULL");
  await assert.rejects(verifyReconcileReceipt(f, f.actor, batch.batchId, r.receiptHash), {
    status: 403,
  });
  await f.pool.execute("UPDATE import_batches SET owner_id=?", [f.actor.principal.id]);
  await f.pool.execute("UPDATE refresh_token_sessions SET revoked_at=? WHERE id=?", [
    f.clock.now(),
    f.actor.sid,
  ]);
  await assert.rejects(verifyReconcileReceipt(f, f.actor, batch.batchId, r.receiptHash), {
    status: 401,
  });
});

test("active read-model corruption invalidates a receipt even without a revision bump", async (t) => {
  const { f, run, batch } = await staged(t),
    r = await run();
  await f.seed("masters");
  await assert.rejects(verifyReconcileReceipt(f, f.actor, batch.batchId, r.receiptHash), {
    status: 409,
  });
  const mismatch = await run();
  assert.equal(mismatch.ok, false);
  assert.ok(mismatch.pending.some((p) => p.startsWith("LIVE_STOCK")));
});
test("clean shadow rebuild at the same pinned revision retains identical receipt results", async (t) => {
  const { f, run, batch } = await staged(t),
    r = await run();
  const rebuilt = await rebuildErp(f, f.actor, {
    chunkSize: 200,
    cancelled: () => false,
    activate: true,
  });
  assert.equal(rebuilt.mismatches, 0);
  assert.equal((await run()).receiptHash, r.receiptHash);
  assert.equal(
    (await verifyReconcileReceipt(f, f.actor, batch.batchId, r.receiptHash)).receiptHash,
    r.receiptHash,
  );
});
test("negative quantity input cannot be staged or certified as an accepted Excel exception", async (t) => {
  const f = await createErpFixture(t),
    input = sourceFixture();
  input.workbook.cells.find((c) => c.sheet === S.orders && c.address === "D3").value = "K4,-1,0|";
  await assert.rejects(stageWorkbook(f, f.actor, input), { status: 400 });
  assert.equal(await f.scalar("SELECT COUNT(*) FROM reconciliation_runs"), "0");
});
test("published state without its atomic publication boundary cannot be certified", async (t) => {
  const { f, run } = await staged(t);
  await f.pool.execute("UPDATE import_batches SET state=2");
  assert.equal((await run()).ok, false);
});

test("Q2 positive override and sparse reset simulation never reprice the historical baseline", async (t) => {
  for (const [overridePrice, expected] of [
    ["0", "72217000"],
    ["5", "539190"],
  ])
    await t.test(overridePrice, async (t) => {
      const { run } = await staged(t, { overridePrice }),
        r = await run();
      assert.equal(r.ok, true);
      assert.equal(r.nativeSimulation.subtotal, expected);
      assert.equal(r.customerSubtotal, "910383000");
      assert.equal(r.productSubtotal, "906583000");
    });
});

test("fixture-only published master projection recertifies after rebuild and rejects a changed canonical default", async (t) => {
  const f = await createErpFixture(t),
    input = sourceFixture(),
    w = input.workbook;
  w.cells = w.cells.filter((c) => {
    const row = Number(c.address.match(/\d+/)[0]),
      col = c.address.replace(/\d+/, "");
    if (c.sheet === S.skus || c.sheet === S.customers) return row === 2;
    if (c.sheet === S.receipts) return false;
    if (c.sheet === S.stock) return row === 4;
    if (c.sheet === S.orders) return !(col <= "E" || (row >= 5 && row <= 26) || row >= 36);
    return true;
  });
  w.cells.push({
    sheet: S.receipts,
    address: "C3",
    type: "inlineStr",
    value: "Barcode",
    formula: null,
    rawPartHash: "a".repeat(64),
  });
  for (const c of w.cells)
    if (
      (c.sheet === S.stock && ["E4", "F4", "G4"].includes(c.address)) ||
      (c.sheet === S.orders &&
        Number(c.address.match(/\d+/)[0]) === 4 &&
        c.address.replace(/\d+/, "") !== "G")
    )
      c.value = "0";
  input.mapped = mapWorkbook(w, input.approval);
  assert.deepEqual(input.mapped.issues, []);
  input.manifest.rows = identityCandidates(input.mapped);
  input.preflight = preflightWorkbook(w);
  const batch = await stageWorkbook(f, f.actor, input),
    request = { batchId: batch.batchId, manifest: input.manifest },
    before = await reconcileBatch(f, f.actor, request),
    sku = input.mapped.skus[0],
    customer = input.mapped.customers[0];
  await f.pool.execute(
    "INSERT INTO customers(id,code,name,address,kind,vat_enabled,created_at,updated_at,code_provenance) VALUES(?,?,?,?,'individual',?,NOW(3),NOW(3),'excel_import')",
    [
      customer.businessId,
      customer.code,
      customer.name,
      customer.address.value,
      Number(customer.vatEnabled),
    ],
  );
  await f.pool.execute(
    "INSERT INTO sales_items(id,public_id,name,name_search,barcode,unit,default_price,active) VALUES(1,?,?,'sku1','K1','cái',1000,1)",
    [sku.businessId, sku.name],
  );
  await f.pool.execute("UPDATE legacy_mappings SET customer_id=? WHERE entity_type=0", [
    customer.businessId,
  ]);
  await f.pool.execute("UPDATE legacy_mappings SET sales_item_id=1 WHERE entity_type=1");
  await f.pool.execute(
    "INSERT INTO erp_master_versions(public_id,entity_type,entity_identity,customer_id,revision,after_snapshot,actor_id,reason) VALUES(?,0,?,?,1,?,?,'fixture-only')",
    [
      randomUUID(),
      customer.businessId,
      customer.businessId,
      JSON.stringify(
        (await f.rows("SELECT * FROM customers WHERE id=?", [customer.businessId]))[0],
      ),
      f.actor.principal.id,
    ],
  );
  await f.pool.execute(
    "INSERT INTO erp_operations(public_id,actor_id,actor_identity,client_key,action,target_type,target_identity,payload_hash,state,from_revision,to_revision,data_revision,reason) VALUES(?,?,?,?,'imports.publish',4,?,?,1,0,1,1,'fixture-only')",
    [
      randomUUID(),
      f.actor.principal.id,
      f.actor.principal.id,
      randomUUID(),
      batch.batchId,
      "a".repeat(64),
    ],
  );
  await f.pool.execute(
    "INSERT INTO erp_backup_receipts(public_id,receipt_hash,database_identity,schema_version,backup_sha256,assets_sha256,expires_at,evidence) VALUES(?,?,'fixture-only',9,?,?,DATE_ADD(NOW(3),INTERVAL 1 DAY),'{}')",
    [randomUUID(), "a".repeat(64), "a".repeat(64), "a".repeat(64)],
  );
  await f.pool.execute(
    "INSERT INTO erp_publications(public_id,batch_id,operation_id,reconciliation_run_id,backup_receipt_id,mapping_version,source_sha256,data_revision,actor_id,approval) SELECT ?,b.id,o.id,r.id,k.id,b.mapping_version,b.file_sha256,1,o.actor_id,JSON_OBJECT('reconcileReceiptHash',r.receipt_hash) FROM import_batches b CROSS JOIN erp_operations o CROSS JOIN reconciliation_runs r CROSS JOIN erp_backup_receipts k WHERE r.receipt_hash=?",
    [randomUUID(), before.receiptHash],
  );
  const publicationId = await f.scalar("SELECT id FROM erp_publications");
  await f.pool.execute(
    "INSERT INTO erp_publication_entities(publication_id,dataset_id,business_id,source_version,mapping_version,mapping_id) SELECT ?,dataset_id,business_id,source_version,mapping_version,id FROM legacy_mappings",
    [publicationId],
  );
  await f.pool.execute("UPDATE import_batches SET state=2");
  await f.pool.execute(
    "UPDATE erp_aggregate_control SET data_revision=1,publication_id=? WHERE id=1",
    [publicationId],
  );
  const r = await reconcileBatch(f, f.actor, request);
  assert.equal(r.ok, true);
  assert.equal(r.customerSubtotal, "0");
  for (const [field, value] of [
    ["source_sha256", "c".repeat(64)],
    ["expected_customer_subtotal", "123"],
    ["pending_count", 1],
  ]) {
    const old = (
      await f.rows(`SELECT ${field} value FROM reconciliation_runs WHERE receipt_hash=?`, [
        before.receiptHash,
      ])
    )[0].value;
    await f.pool.execute(`UPDATE reconciliation_runs SET ${field}=? WHERE receipt_hash=?`, [
      value,
      before.receiptHash,
    ]);
    await assert.rejects(verifyReconcileReceipt(f, f.actor, batch.batchId, r.receiptHash), {
      status: 409,
    });
    assert.equal((await reconcileBatch(f, f.actor, request)).ok, false);
    await f.pool.execute(`UPDATE reconciliation_runs SET ${field}=? WHERE receipt_hash=?`, [
      old,
      before.receiptHash,
    ]);
  }
  await rebuildErp(f, f.actor, { chunkSize: 200, cancelled: () => false, activate: true });
  assert.equal((await reconcileBatch(f, f.actor, request)).receiptHash, r.receiptHash);
  for (const [sql, params, restore, restoreParams] of [
    [
      "UPDATE erp_publications SET reconciliation_run_id=(SELECT id FROM reconciliation_runs WHERE receipt_hash=?)",
      [r.receiptHash],
      "UPDATE erp_publications SET reconciliation_run_id=(SELECT id FROM reconciliation_runs WHERE receipt_hash=?)",
      [before.receiptHash],
    ],
    [
      "UPDATE erp_aggregate_control SET publication_id=NULL",
      [],
      "UPDATE erp_aggregate_control SET publication_id=?",
      [publicationId],
    ],
    ["UPDATE import_batches SET state=1", [], "UPDATE import_batches SET state=2", []],
    [
      "UPDATE erp_publication_entities SET business_id=? WHERE business_id=?",
      [randomUUID(), sku.businessId],
      "UPDATE erp_publication_entities SET business_id=? WHERE mapping_id=(SELECT id FROM legacy_mappings WHERE business_id=?)",
      [sku.businessId, sku.businessId],
    ],
    [
      "UPDATE erp_publication_entities SET source_version='other'",
      [],
      "UPDATE erp_publication_entities SET source_version='approved-v1'",
      [],
    ],
  ]) {
    await f.pool.execute(sql, params);
    await assert.rejects(verifyReconcileReceipt(f, f.actor, batch.batchId, r.receiptHash), {
      status: 409,
    });
    await f.pool.execute(restore, restoreParams);
  }
  await f.pool.execute("UPDATE sales_items SET default_price=1001 WHERE id=1");
  await assert.rejects(verifyReconcileReceipt(f, f.actor, batch.batchId, r.receiptHash), {
    status: 409,
  });
});

test("zero-revenue customers still require their complete monthly comparison domain", async (t) => {
  const f = await createErpFixture(t),
    input = sourceFixture();
  input.workbook.cells = input.workbook.cells.filter(
    (c) => !(c.sheet === S.orders && c.address === "G26"),
  );
  const batch = await stageWorkbook(f, f.actor, input),
    r = await reconcileBatch(f, f.actor, { batchId: batch.batchId, manifest: input.manifest });
  assert.equal(r.ok, false);
  assert.ok(r.pending.some((p) => p.startsWith("CUSTOMER_BASELINE_MISSING:")));
});
test("zero footprint rows do not change a pinned receipt after clean generation activation", async (t) => {
  const { f, run } = await staged(t);
  await f.seed("masters");
  await f.pool.execute("UPDATE erp_stock_balances SET on_hand=0");
  const r = await run();
  assert.equal(r.ok, true);
  await rebuildErp(f, f.actor, { chunkSize: 200, cancelled: () => false, activate: true });
  assert.equal((await run()).receiptHash, r.receiptHash);
});

test("existing native ledger and monthly projections are checked independently without merging their money into Excel totals", async (t) => {
  const { f, run, batch } = await staged(t);
  await f.seed("masters");
  await f.pool.execute("DELETE FROM erp_stock_balances");
  const key = await f.scalar("SELECT id FROM erp_report_keys"),
    next = {
      customerId: f.ids.customer,
      expectedCustomerRevision: 1,
      occurredAt: "2026-11-04T00:00:00Z",
      visible: true,
      status: "confirmed",
      lines: [
        { salesItemId: "1", qty: "2", unitPrice: "19", stockPolicy: "mapped", reportKeyId: key },
      ],
    };
  for (const kind of ["receipt", "sale"]) {
    const request = {
        kind,
        action: kind === "sale" ? "confirm" : "receipt_confirm",
        key: randomUUID(),
        documentId: randomUUID(),
        expectedRevision: 0,
        reason: "native fixture",
      },
      n = kind === "receipt" ? next : { ...next, lines: [{ ...next.lines[0], qty: "1" }] };
    await applyTransition(
      f,
      f.actor,
      { ...request, payloadHash: transitionPayloadHash(request, n) },
      n,
    );
  }
  const r = await run();
  assert.equal(r.ok, true);
  assert.equal(r.dataRevision, "2");
  assert.equal(r.customerSubtotal, "910383000");
  const pointer = (await f.rows("SELECT * FROM erp_receipt_current"))[0];
  await f.pool.execute("DELETE FROM erp_receipt_current");
  await assert.rejects(verifyReconcileReceipt(f, f.actor, batch.batchId, r.receiptHash), {
    status: 409,
  });
  await f.pool.execute(
    "INSERT INTO erp_receipt_current(receipt_id,current_version_id,status,occurred_at,revision,data_revision)VALUES(?,?,?,?,?,?)",
    [
      pointer.receipt_id,
      pointer.current_version_id,
      pointer.status,
      pointer.occurred_at,
      pointer.revision,
      pointer.data_revision,
    ],
  );
  for (const field of ["vat_amount", "grand_total"]) {
    await f.pool.execute(`UPDATE sales_order_versions SET ${field}=${field}+1`);
    await assert.rejects(verifyReconcileReceipt(f, f.actor, batch.batchId, r.receiptHash), {
      status: 409,
    });
    await f.pool.execute(`UPDATE sales_order_versions SET ${field}=${field}-1`);
  }
  await rebuildErp(f, f.actor, { chunkSize: 200, cancelled: () => false, activate: true });
  assert.equal((await run()).receiptHash, r.receiptHash);
  await f.pool.execute(
    "UPDATE erp_customer_month SET customer_subtotal=customer_subtotal+1 WHERE generation_id=(SELECT active_generation_id FROM erp_aggregate_control WHERE id=1)",
  );
  await assert.rejects(verifyReconcileReceipt(f, f.actor, batch.batchId, r.receiptHash), {
    status: 409,
  });
});

test("manifest identities cannot disagree with the recomputed mapping identities", async (t) => {
  const f = await createErpFixture(t),
    input = sourceFixture();
  input.manifest.rows.find((r) => r.kind === "customer").businessId = randomUUID();
  await assert.rejects(stageWorkbook(f, f.actor, input), { status: 400 });
  assert.equal(await f.scalar("SELECT COUNT(*) FROM reconciliation_runs"), "0");
});

test("fresh certificates require a manifest and matching importer/source/preflight versions", async (t) => {
  const { f, batch, input, run } = await staged(t);
  await assert.rejects(reconcileBatch(f, f.actor, { batchId: batch.batchId }), { status: 409 });
  for (const field of ["importer_version", "source_version", "dataset_id"]) {
    const old = await f.scalar(`SELECT ${field} FROM import_batches`);
    await f.pool.execute(`UPDATE import_batches SET ${field}=?`, [
      field === "dataset_id" ? randomUUID() : "changed",
    ]);
    await assert.rejects(run(), { status: 409 });
    await f.pool.execute(`UPDATE import_batches SET ${field}=?`, [old]);
  }
  await f.pool.execute(
    "UPDATE import_batches SET preflight=JSON_SET(preflight,'$.sourceSha256',?)",
    ["c".repeat(64)],
  );
  await assert.rejects(run(), { status: 409 });
  assert.equal(input.manifest.importerVersion, "test-i1");
});
test("lineage approval and exact source bindings are checked on creation and verification, including reused mappings", async (t) => {
  const { f, batch, input, run } = await staged(t),
    r = await run();
  const mapping = (await f.rows("SELECT * FROM legacy_mappings ORDER BY id LIMIT 1"))[0],
    raw = await f.scalar("SELECT id FROM import_rows WHERE kind=7 LIMIT 1");
  for (const [field, value] of [
    ["approved_by", null],
    ["approved_at", null],
    ["reason", ""],
    ["evidence", "{}"],
    ["source_row_id", raw],
  ]) {
    await f.pool.execute(`UPDATE legacy_mappings SET ${field}=? WHERE id=?`, [value, mapping.id]);
    await assert.rejects(verifyReconcileReceipt(f, f.actor, batch.batchId, r.receiptHash), {
      status: 409,
    });
    await assert.rejects(run(), { status: 409 });
    const old = mapping[field];
    await f.pool.execute(`UPDATE legacy_mappings SET ${field}=? WHERE id=?`, [
      typeof old === "object" && old !== null ? JSON.stringify(old) : old,
      mapping.id,
    ]);
  }
  const next = structuredClone(input);
  next.workbook.sha256 =
    next.preflight.sourceSha256 =
    next.manifest.sourceSha256 =
    next.mapped.provenance.sourceSha256 =
      "c".repeat(64);
  const b = await stageWorkbook(f, f.actor, next),
    fresh = await reconcileBatch(f, f.actor, { batchId: b.batchId, manifest: next.manifest });
  assert.equal(fresh.ok, true);
  await f.pool.execute("UPDATE legacy_mappings SET source_row_id=? WHERE id=?", [raw, mapping.id]);
  await assert.rejects(verifyReconcileReceipt(f, f.actor, b.batchId, fresh.receiptHash), {
    status: 409,
  });
});
test("absent or uncached numeric baseline evidence is never silently zero", async (t) => {
  const f = await createErpFixture(t),
    i = sourceFixture();
  i.workbook.cells = i.workbook.cells.filter((c) => !(c.sheet === S.orders && c.address === "H4"));
  const b = await stageWorkbook(f, f.actor, i);
  await assert.rejects(reconcileBatch(f, f.actor, { batchId: b.batchId, manifest: i.manifest }), {
    status: 409,
  });
});
test("a cleared linked job cannot remove frozen receipt authorization", async (t) => {
  const f = await createErpFixture(t),
    i = sourceFixture(),
    job = randomUUID();
  await f.pool.execute("INSERT INTO erp_jobs(public_id,kind,owner_id)VALUES(?,0,?)", [
    job,
    f.actor.principal.id,
  ]);
  i.jobId = job;
  const b = await stageWorkbook(f, f.actor, i),
    r = await reconcileBatch(f, f.actor, { batchId: b.batchId, manifest: i.manifest });
  await f.pool.execute("UPDATE import_batches SET job_id=NULL");
  await assert.rejects(verifyReconcileReceipt(f, f.actor, b.batchId, r.receiptHash), {
    status: 409,
  });
});
test("staged customer month totals follow mapped identity rather than raw names", async (t) => {
  const f = await createErpFixture(t),
    i = sourceFixture();
  i.approval.customerRows[`${S.orders}!2`] = i.mapped.customers[1].businessId;
  i.mapped = mapWorkbook(i.workbook, i.approval);
  assert.deepEqual(i.mapped.issues, []);
  i.manifest.rows = identityCandidates(i.mapped).map((r) => ({
    ...r,
    businessId: r.businessId ?? randomUUID(),
  }));
  const b = await stageWorkbook(f, f.actor, i),
    r = await reconcileBatch(f, f.actor, { batchId: b.batchId, manifest: i.manifest });
  assert.equal(
    r.comparisons.customerMonths.find((c) => c.key === "Customer01:07").actual,
    "910383000",
  );
  assert.equal(r.ok, false);
  assert.equal(
    r.pending.some((p) => p.startsWith("CUSTOMER_IDENTITY:")),
    true,
  );
});
test("approved aliases preserve exact raw product keys including spaces", async (t) => {
  const { run } = await staged(t, { spacedAlias: true }),
    r = await run();
  assert.equal(r.ok, true);
  assert.ok(r.comparisons.products.some((c) => c.key === " AliasA :qty" && c.actual === "1"));
});
test("reconciliation rejects raw product aliases that collide under the report-key index", async (t) => {
  const { run } = await staged(t, { collidingAliases: true }),
    r = await run();
  assert.equal(r.ok, false);
  assert.ok(r.pending.some((item) => item.startsWith("REPORT_KEY_COLLISION:")));
});
test("a zero-total cache-only alias does not reserve a report key", async (t) => {
  const { run } = await staged(t, { unusedPaddedAlias: true }),
    r = await run();
  assert.deepEqual(r.pending, []);
  assert.equal(r.ok, true);
  assert.ok(r.comparisons.products.some((c) => c.key === "AliasA :qty" && c.actual === "0"));
});
test("reconciliation rejects a staged report key colliding with an existing padded identity", async (t) => {
  const { f, run } = await staged(t);
  await f.pool.execute("INSERT INTO erp_report_keys(public_id,raw_identity)VALUES(?,?)", [
    randomUUID(),
    "AliasA ",
  ]);
  const r = await run();
  assert.equal(r.ok, false);
  assert.ok(r.pending.includes("REPORT_KEY_COLLISION:AliasA"));
});
for (const invalidStockBarcode of [
  ["#REF!", "e"],
  ["123.5", "n", "00000"],
]) {
  test(`invalid stock barcode ${invalidStockBarcode[0]} cannot match a SKU with no barcode`, async (t) => {
    const { run } = await staged(t, { invalidStockBarcode }),
      r = await run();
    assert.equal(r.ok, false);
    assert.ok(r.pending.includes("STOCK_IDENTITY:28"));
  });
}
test("formatted numeric stock barcodes match their displayed SP barcodes", async (t) => {
  const f = await createErpFixture(t),
    i = sourceFixture();
  for (const [sheet, address] of [
    [S.skus, "C26"],
    [S.stock, "B28"],
  ])
    Object.assign(
      i.workbook.cells.find((c) => c.sheet === sheet && c.address === address),
      { value: "123", type: "n", numberFormat: "00000" },
    );
  i.mapped = mapWorkbook(i.workbook, i.approval);
  assert.deepEqual(i.mapped.issues, []);
  i.manifest.rows = identityCandidates(i.mapped).map((r) => ({
    ...r,
    businessId: r.businessId ?? randomUUID(),
  }));
  i.preflight = preflightWorkbook(i.workbook);
  const b = await stageWorkbook(f, f.actor, i),
    r = await reconcileBatch(f, f.actor, { batchId: b.batchId, manifest: i.manifest });
  assert.equal(r.ok, true, JSON.stringify(r.pending));
  assert.equal(r.skuRowsCompared, 67);
});
test("stock N/A barcode sentinel resolves uniquely against an actually absent SP barcode", async (t) => {
  const f = await createErpFixture(t),
    i = sourceFixture();
  i.workbook.cells.find((c) => c.sheet === S.skus && c.address === "C26").value = "";
  i.workbook.cells.find((c) => c.sheet === S.stock && c.address === "B28").value = "N/A";
  i.mapped = mapWorkbook(i.workbook, i.approval);
  assert.deepEqual(i.mapped.issues, []);
  i.manifest.rows = identityCandidates(i.mapped).map((r) => ({
    ...r,
    businessId: r.businessId ?? randomUUID(),
  }));
  i.preflight = preflightWorkbook(i.workbook);
  const b = await stageWorkbook(f, f.actor, i),
    r = await reconcileBatch(f, f.actor, { batchId: b.batchId, manifest: i.manifest });
  assert.equal(r.ok, true);
  assert.equal(r.skuRowsCompared, 67);
});
test("approved unmatched names keep their raw report buckets with independently bound UUID totals", async (t) => {
  const { run } = await staged(t, { unmatchedAlias: true }),
    r = await run();
  assert.equal(r.ok, false);
  assert.ok(r.pending.some((item) => item.startsWith("CUSTOMER_VAT_REQUIRED:")));
  assert.equal(r.customerMonthCellsCompared, 276);
  assert.equal(
    r.comparisons.customerMonths.find((c) => c.key === "Unmatched approved alias:07").actual,
    "910383000",
  );
});
test("report-only exceptions cannot acquire canonical SKU or report-key targets", async (t) => {
  const { f, run, batch } = await staged(t);
  await f.pool.execute(
    "INSERT INTO sales_items(public_id,name,name_search,default_price) VALUES(?,'native','native',1)",
    [randomUUID()],
  );
  await f.pool.execute(
    "INSERT INTO erp_report_keys(public_id,raw_identity,sales_item_id)VALUES(?,'native',1)",
    [randomUUID()],
  );
  const r = await run();
  assert.equal(r.ok, true);
  for (const field of ["sales_item_id", "report_key_id"]) {
    await f.pool.execute(`UPDATE reconciliation_exceptions SET ${field}=1 WHERE kind=1`);
    await assert.rejects(verifyReconcileReceipt(f, f.actor, batch.batchId, r.receiptHash), {
      status: 409,
    });
    await f.pool.execute(`UPDATE reconciliation_exceptions SET ${field}=NULL WHERE kind=1`);
  }
});
test("a nonblank replacement approval reason cannot recertify fresh or reused lineage", async (t) => {
  const { f, input, batch, run } = await staged(t);
  await run();
  const next = structuredClone(input);
  next.workbook.sha256 =
    next.preflight.sourceSha256 =
    next.manifest.sourceSha256 =
    next.mapped.provenance.sourceSha256 =
      "c".repeat(64);
  const b = await stageWorkbook(f, f.actor, next);
  await f.pool.execute("UPDATE legacy_mappings SET reason='another nonblank approval'");
  for (const request of [
    { batchId: batch.batchId, manifest: input.manifest },
    { batchId: b.batchId, manifest: next.manifest },
  ])
    await assert.rejects(reconcileBatch(f, f.actor, request), { status: 409 });
});
test("preflight must be strictly clean and count the actual staged SKU domain", async (t) => {
  const { f, input, run, batch } = await staged(t),
    r = await run();
  for (const change of [{ skuCount: 0 }, { issues: [{ code: "unresolved" }] }, { ok: "yes" }]) {
    await f.pool.execute("UPDATE import_batches SET preflight=?", [
      JSON.stringify({ ...input.preflight, ...change }),
    ]);
    await assert.rejects(run(), { status: 409 });
    await assert.rejects(verifyReconcileReceipt(f, f.actor, batch.batchId, r.receiptHash), {
      status: 409,
    });
  }
  await f.pool.execute("UPDATE import_batches SET preflight=?", [JSON.stringify(input.preflight)]);
  assert.equal((await run()).receiptHash, r.receiptHash);
});
test("child-only headers reconcile 1000 ordered lines and reject a changed child digest", async (t) => {
  const f = await createErpFixture(t),
    i = sourceFixture(),
    set = (sheet, address, value) => {
      i.workbook.cells.find((c) => c.sheet === sheet && c.address === address).value = value;
    };
  set(S.orders, "D88", "K1,1,0|".repeat(1000));
  for (const [sheet, address] of [
    [S.receipts, "F4"],
    [S.stock, "E4"],
    [S.stock, "F4"],
    [S.orders, "I36"],
  ]) {
    const cell = i.workbook.cells.find((c) => c.sheet === sheet && c.address === address);
    cell.value = String(BigInt(cell.value) + 968n);
  }
  for (let n = 1; n <= 1000; n++) i.approval.businessRows[`${S.orders}!88:4:${n}`] ??= randomUUID();
  i.mapped = mapWorkbook(i.workbook, i.approval);
  assert.deepEqual(i.mapped.issues, []);
  i.manifest.rows = identityCandidates(i.mapped).map((r) => ({
    ...r,
    businessId: r.businessId ?? randomUUID(),
  }));
  const b = await stageWorkbook(f, f.actor, i),
    request = { batchId: b.batchId, manifest: i.manifest },
    r = await reconcileBatch(f, f.actor, request);
  assert.equal(r.ok, true);
  assert.equal(r.customerSubtotal, "910383000");
  assert.equal(r.productSubtotal, "906583000");
  assert.equal(
    await f.scalar(
      "SELECT COUNT(*) FROM import_rows WHERE kind IN(3,4) AND JSON_EXTRACT(payload,'$.lines') IS NOT NULL",
    ),
    "0",
  );
  await f.pool.execute(
    "UPDATE import_rows SET payload=JSON_SET(payload,'$.lineDigests[0]',?) WHERE kind=3 AND row_no=88",
    ["0".repeat(64)],
  );
  await assert.rejects(verifyReconcileReceipt(f, f.actor, b.batchId, r.receiptHash), {
    status: 409,
  });
  await assert.rejects(reconcileBatch(f, f.actor, request), { status: 409 });
});
