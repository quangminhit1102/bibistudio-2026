import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createErpFixture } from "./helpers/erp.mjs";
import { createDatabaseFixture } from "./helpers/database.mjs";
import { bridge } from "./helpers/native-backup.mjs";
import { runNativeTool } from "../dist/db/backup.js";
import { createContentBackup } from "../dist/content/backup-proof.js";
import { mapWorkbook } from "../dist/erp/import/mapping.js";
import { preflightWorkbook } from "../dist/erp/import/preflight.js";
import { identityCandidates } from "../dist/erp/import/identity.js";
import { stageWorkbook } from "../dist/erp/import/staging.js";
import { reconcileBatch, verifyReconcileReceipt } from "../dist/erp/import/reconcile.js";
import { publishBatch } from "../dist/erp/import/publish.js";
import { changePrice } from "../dist/erp/workspace.js";
import { saveItem } from "../dist/erp/items/write.js";
import { resolvePrices } from "../dist/erp/pricing.js";
import { source } from "./helpers/erp-import-source.mjs";
test("whole-workbook reimport only publishes additions and blocks edits or missing rows", async (t) => {
  const f = await createErpFixture(t);
  const a = source({ extraOrders: 10 });
  const sheet = "Lịch Sử Đơn Hàng";
  const put = (i, sheet, address, value, type = "inlineStr") => {
    const cell = i.workbook.cells.find((c) => c.sheet === sheet && c.address === address);
    if (cell) cell.value = value;
    else
      i.workbook.cells.push({
        sheet,
        address,
        value,
        type,
        formula: null,
        rawPartHash: "a".repeat(64),
      });
  };
  const prepare = (i, letter, version, previous = a) => {
    i.workbook.sha256 = letter.repeat(64);
    i.preflight = preflightWorkbook(i.workbook);
    i.mapped = mapWorkbook(i.workbook, i.approval);
    const prior = new Map(
      previous.manifest.rows.map((r) => [JSON.stringify([r.kind, r.source]), r.businessId]),
    );
    Object.assign(i.manifest, {
      sourceSha256: i.workbook.sha256,
      sourceVersion: version,
      rows: identityCandidates(i.mapped).map((r) => ({
        ...r,
        businessId: r.businessId ?? prior.get(JSON.stringify([r.kind, r.source])) ?? randomUUID(),
      })),
    });
  };
  for (const [col, value] of Object.entries({
    A: "2026-07-01T00:00:00",
    B: "Customer",
    C: "2",
    D: "00123,1,2|",
    E: "0",
  }))
    put(a, sheet, col + "24", value, { A: "d", C: "n", E: "b" }[col]);
  a.approval.businessRows[sheet + "!24"] = randomUUID();
  a.approval.businessRows[sheet + "!24:4:1"] = randomUUID();
  prepare(a, "b", "v1");
  const b = structuredClone(a);
  for (const [col, value] of Object.entries({
    A: "2",
    B: "C2",
    C: "New customer",
    D: "New address",
    E: "Không",
  }))
    put(b, "Khách Hàng", col + "3", value);
  b.approval.customerRows["Khách Hàng!3"] = randomUUID();
  for (const [col, value] of Object.entries({ A: "3", B: "New SKU", C: "NEW", D: "cái", E: "2" }))
    put(b, "SP", col + "4", value, col === "E" ? "n" : "inlineStr");
  b.approval.businessRows["SP!4"] = randomUUID();
  for (const [col, value] of Object.entries({
    A: "2026-07-04T00:00:00",
    B: "New customer",
    C: "2",
    D: "NEW,1,2|",
    E: "1",
  }))
    put(b, sheet, col + "26", value, { A: "d", C: "n", E: "b" }[col]);
  b.approval.businessRows[sheet + "!26"] = randomUUID();
  b.approval.businessRows[sheet + "!26:4:1"] = randomUUID();
  put(b, sheet, "G5", "New customer");
  put(b, sheet, "G6", "Tổng cộng");
  for (const col of "HIJKLMNOPQRS") put(b, sheet, col + "5", col === "N" ? "2" : "0", "n");
  for (const [col, value] of Object.entries({ G: "NEW", H: "New SKU", I: "1", J: "2" }))
    put(b, sheet, col + "39", value, "IJ".includes(col) ? "n" : "inlineStr");
  for (const [col, value] of Object.entries({ B: "NEW", C: "New SKU", E: "3", F: "1", G: "2" }))
    put(b, "Tồn Kho", col + "6", value, "EFG".includes(col) ? "n" : "inlineStr");
  for (const [col, value] of Object.entries({
    A: "2",
    B: "2026-07-01T00:00:00",
    C: "NEW",
    D: "New SKU",
    E: "cái",
    F: "3",
  }))
    put(b, "Nhập Kho", col + "5", value, { B: "d", F: "n" }[col]);
  b.approval.businessRows["Nhập Kho!5"] = randomUUID();
  b.approval.businessRows["Nhập Kho!5:6"] = randomUUID();
  prepare(b, "c", "v2");
  const root = resolve(".superpowers/sdd/2026-12-13-erp-p1");
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, "reimport-backup-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const assets = join(dir, "assets");
  await mkdir(assets, { mode: 0o700 });
  const publish = async (i) => {
    const batch = await stageWorkbook(f, f.actor, i);
    const reconciliation = await reconcileBatch(f, f.actor, {
      batchId: batch.batchId,
      manifest: i.manifest,
    });
    assert.equal(reconciliation.ok, true, JSON.stringify(reconciliation.pending));
    const verifier = await createDatabaseFixture(t);
    const backup = await createContentBackup({
      pool: f.pool,
      database: f.dbConfig,
      verifyDatabase: verifier.config.database,
      directory: join(dir, i.manifest.sourceVersion),
      assetDirectory: assets,
      releaseId: "d".repeat(40) + "-14",
      flavor: process.env.BIBI_TEST_DB_FLAVOR || "mariadb",
      runTool: (kind, args, io) => bridge(kind, args, io, runNativeTool),
    });
    await backup.persist();
    f.clock.set(new Date());
    f.actor = await f.auth.authenticate(
      (await f.auth.login({ username: "admin", password: f.secrets.masterPassword })).accessToken,
    );
    const input = {
      batchId: batch.batchId,
      expectedMappingVersion: i.manifest.mappingVersion,
      operationKey: randomUUID(),
      backupReceiptHash: backup.receiptHash,
      reconcileReceiptHash: reconciliation.receiptHash,
    };
    await publishBatch(f, f.actor, input);
    return { batch, input };
  };
  const first = await publish(a);
  await t.test(
    "reports distinguish the published receipt from live aliases and revisions",
    async () => {
      const { admin } = await f.http();
      const [batch] = (await admin("/api/erp/reconciliation")).rows;
      assert.equal(batch.hash, first.input.reconcileReceiptHash);
      const detail = await admin("/api/erp/reconciliation/verify", {
        body: { batchId: batch.batchId, hash: batch.hash },
      });
      assert.equal(detail.live, false);
      const report = await admin("/api/erp/reports?from=2026-01-01&to=2026-12-31");
      assert.equal(detail.published, report.revision);
      assert.equal(report.onlyQty, "500");
      assert.equal(report.onlyAmount, "3060000");
      assert.equal(report.c, detail.result.customerSubtotal);
      assert.equal(report.d, detail.result.productSubtotal);
      assert.equal(report.qty, detail.result.revenueQty);
      assert.equal(report.products.length, detail.result.productKeysCompared);
      assert.ok(report.orders.every((o) => o.origin === "Excel"));
    },
  );
  assert.ok(Number(await f.scalar("SELECT COUNT(*) FROM sale_movement_allocations")) >= 10);
  const orderIds = await f.rows("SELECT public_id FROM sales_orders ORDER BY id");
  const before = await f.counts();
  assert.equal((await stageWorkbook(f, f.actor, a)).batchId, first.batch.batchId);
  assert.equal((await publishBatch(f, f.actor, first.input)).replayed, true);
  assert.deepEqual(await f.counts(), before);
  const [pair] = await f.rows(
    "SELECT s.public_id itemId,p.customer_id customerId FROM customer_prices p JOIN sales_items s ON s.id=p.sales_item_id WHERE s.active=1",
  );
  const [sku] = await f.rows("SELECT name,unit,barcode FROM sales_items WHERE public_id=?", [
    pair.itemId,
  ]);
  const readCode = () => f.scalar("SELECT code FROM sales_items WHERE public_id=?", [pair.itemId]);
  const originalCode = await readCode();
  const editSku = (changes) =>
    saveItem(f, f.actor, {
      action: "update",
      id: pair.itemId,
      expectedRevision: 1,
      key: randomUUID(),
      ...sku,
      itemType: "Sổ tay",
      ...changes,
    });
  await assert.rejects(editSku({ code: "NEW-CODE" }), { code: "INVALID_INPUT" });
  await assert.rejects(editSku({ name: "Other SKU" }), { code: "ITEM_WORKBOOK_LOCKED" });
  await editSku({});
  assert.equal(await readCode(), originalCode);
  for (const customerId of [pair.customerId, null]) {
    await changePrice(f, f.actor, {
      key: randomUUID(),
      itemId: pair.itemId,
      customerId,
      price: customerId ? "56" : "45",
      defaultRevision: 1,
      generation: customerId ? 1 : 0,
      reason: "Reviewed change",
    });
  }
  const current = () =>
    reconcileBatch(f, f.actor, { batchId: first.batch.batchId, manifest: a.manifest });
  assert.equal((await current()).ok, true);
  await f.pool.query("UPDATE erp_aggregate_control SET data_revision=data_revision+1 WHERE id=1");
  assert.ok((await current()).pending.includes("PUBLICATION_REVISION"));
  await f.pool.query("UPDATE erp_aggregate_control SET data_revision=data_revision-1 WHERE id=1");
  const second = await publish(b);
  assert.equal(
    await f.scalar("SELECT default_price FROM sales_items WHERE public_id=?", [pair.itemId]),
    "45.0000",
  );
  assert.equal(
    await f.scalar(
      "SELECT price FROM customer_prices WHERE customer_id=? AND sales_item_id=(SELECT id FROM sales_items WHERE public_id=?)",
      [pair.customerId, pair.itemId],
    ),
    "56.0000",
  );
  const after = await f.counts();
  for (const name of [
    "customers",
    "sales_items",
    "sales_orders",
    "stock_receipts",
    "sales_order_versions",
  ])
    assert.equal(after[name], before[name] + 1, name);
  assert.deepEqual(
    (await f.rows("SELECT public_id FROM sales_orders ORDER BY id")).slice(0, orderIds.length),
    orderIds,
  );
  const certified = await reconcileBatch(f, f.actor, {
    batchId: second.batch.batchId,
    manifest: b.manifest,
  });
  assert.equal(certified.ok, true, JSON.stringify(certified.pending));
  assert.equal(Number(certified.customerSubtotal), 3060068);
  const review = () =>
    reconcileBatch(f, f.actor, { batchId: second.batch.batchId, manifest: b.manifest });
  await f.pool.execute("UPDATE sales_items SET default_price=999 WHERE public_id=?", [pair.itemId]);
  assert.equal((await review()).ok, false);
  await f.pool.execute("UPDATE sales_items SET default_price=45 WHERE public_id=?", [pair.itemId]);
  await f.pool.execute(
    "UPDATE customer_price_versions SET reason='unverified' WHERE customer_id=? AND generation=2",
    [pair.customerId],
  );
  assert.equal((await review()).ok, false);
  await f.pool.execute(
    "UPDATE customer_price_versions SET reason='Reviewed change' WHERE customer_id=? AND generation=2",
    [pair.customerId],
  );
  assert.equal((await review()).ok, true);
  let repost = await f.counts();
  assert.equal((await stageWorkbook(f, f.actor, b)).batchId, second.batch.batchId);
  assert.equal(
    (await publishBatch(f, f.actor, { ...second.input, operationKey: randomUUID() })).replayed,
    true,
  );
  assert.deepEqual(await f.counts(), repost);
  await t.test("failed mapping version cannot be reused with a different SHA", async () => {
    const bad = structuredClone(b);
    for (const [col, value] of Object.entries({
      A: "2026-07-04T00:00:00",
      B: "Customer",
      C: "2",
      D: "00123,1,2|",
      E: "0",
    }))
      put(bad, sheet, col + "99", value, { A: "d", C: "n", E: "b" }[col]);
    for (const key of ["", ":4:1"]) bad.approval.businessRows[sheet + "!99" + key] = randomUUID();
    put(bad, sheet, "N4", "3000000");
    prepare(bad, "a", "bad-v3", b);
    const batch = await stageWorkbook(f, f.actor, bad);
    assert.equal(
      (await reconcileBatch(f, f.actor, { batchId: batch.batchId, manifest: bad.manifest })).ok,
      false,
    );
    const corrected = structuredClone(bad);
    put(corrected, sheet, "N4", "3060066");
    corrected.manifest.approvalRef = "Corrected approval";
    corrected.workbook.sha256 = corrected.manifest.sourceSha256 = "d".repeat(64);
    corrected.preflight = preflightWorkbook(corrected.workbook);
    corrected.mapped = mapWorkbook(corrected.workbook, corrected.approval);
    await assert.rejects(stageWorkbook(f, f.actor, corrected), { code: "IMPORT_BATCH_CONFLICT" });
    corrected.manifest.sourceVersion = "corrected-v3";
    const fresh = await stageWorkbook(f, f.actor, corrected);
    assert.equal(
      (await reconcileBatch(f, f.actor, { batchId: fresh.batchId, manifest: corrected.manifest }))
        .ok,
      true,
    );
  });
  for (const [name, edit, coordinate] of [
    ["hidden referenced order", (i) => put(i, sheet, "E25", "0"), null],
    ["altered referenced SKU", (i) => put(i, "SP", "C2", "123"), null],
    ["changed original customer address", (i) => put(i, "Khách Hàng", "D2", "Edited"), null],
    ["changed original customer VAT", (i) => put(i, "Khách Hàng", "E2", "Có"), null],
    [
      "removed referenced SKU",
      (i) => {
        i.workbook.cells = i.workbook.cells.filter(
          (c) => c.sheet !== "SP" || !/^[A-Z]+2$/.test(c.address),
        );
      },
      null,
    ],
    [
      "case-only customer collision",
      (i) => {
        for (const [col, value] of Object.entries({
          A: "3",
          B: "c1",
          C: "Customer",
          D: "Address",
          E: "Có",
        }))
          put(i, "Khách Hàng", col + "4", value);
        i.approval.customerRows["Khách Hàng!4"] = randomUUID();
        for (const row of [2, 25, 24, ...Array.from({ length: 10 }, (_, n) => 100 + n)])
          i.approval.customerRows[sheet + "!" + row] = i.approval.customerRows["Khách Hàng!2"];
      },
      { sheet: "Khách Hàng", row: 4, column: 2, tokenOrdinal: null },
    ],
  ]) {
    await t.test(name, async () => {
      const changed = structuredClone(b);
      edit(changed);
      prepare(changed, "f", "probe", b);
      assert.equal(changed.preflight.ok, true, JSON.stringify(changed.preflight.issues));
      const counts = await f.counts();
      await assert.rejects(stageWorkbook(f, f.actor, changed), (error) => {
        assert.equal(error.code, "ERP_REIMPORT_REVIEW_REQUIRED");
        const entries = Object.values(error.details).flat();
        assert.ok(entries.length);
        for (const entry of entries)
          assert.deepEqual(Object.keys(entry).sort(), ["column", "row", "sheet", "tokenOrdinal"]);
        if (coordinate)
          assert.deepEqual(
            entries.find((item) => item.sheet === coordinate.sheet && item.row === coordinate.row),
            coordinate,
          );
        assert.doesNotMatch(JSON.stringify(entries), /Customer|Address|00123/);
        return true;
      });
      assert.deepEqual(await f.counts(), counts);
    });
  }
  repost = await f.counts();
  for (const category of ["edited", "missing", "hidden", "unhidden", "ambiguous"]) {
    const changed = structuredClone(b);
    if (category === "edited") {
      put(changed, sheet, "C2", "9");
      put(changed, sheet, "D2", "00123,3,3|");
    } else if (category === "missing")
      changed.workbook.cells = changed.workbook.cells.filter(
        (c) => c.sheet !== sheet || !/^[A-E]2$/.test(c.address),
      );
    else if (category === "hidden") put(changed, sheet, "E2", "0");
    else if (category === "unhidden") put(changed, sheet, "E24", "1");
    prepare(changed, "e", "v3");
    if (category === "ambiguous") {
      const orders = changed.manifest.rows.filter((row) => row.kind === "order");
      orders[1].businessId = orders[0].businessId;
    }
    await assert.rejects(stageWorkbook(f, f.actor, changed), (error) => {
      assert.equal(error.code, "ERP_REIMPORT_REVIEW_REQUIRED");
      assert.ok(error.details[category].length > 0);
      assert.doesNotMatch(JSON.stringify(error.details), /New customer|New address|00123/);
      return true;
    });
    assert.deepEqual(await f.counts(), repost);
  }
  const next = structuredClone(b);
  const customerId = b.approval.customerRows["Khách Hàng!3"];
  const edit = (generation, price) =>
    changePrice(f, f.actor, {
      key: randomUUID(),
      customerId,
      itemId: pair.itemId,
      defaultRevision: 2,
      generation,
      price,
      reason: "Independent override",
    });
  await edit(0, "77");
  put(next, "SP", "H1", "New customer");
  put(next, "SP", "H2", "99", "n");
  next.approval.customerRows["SP!1:8"] = customerId;
  prepare(next, "e", "price-column", b);
  const staged = await stageWorkbook(f, f.actor, next);
  const preview = () =>
    reconcileBatch(f, f.actor, { batchId: staged.batchId, manifest: next.manifest });
  const report = await preview();
  assert.equal(report.ok, true, JSON.stringify(report.pending));
  assert.deepEqual(report.priceDifferences, [{ row: 2, column: 8, excel: "99", erp: "77" }]);
  await edit(1, "X");
  assert.deepEqual((await preview()).priceDifferences, [
    { row: 2, column: 8, excel: "99", erp: "X" },
  ]);
  assert.notEqual((await preview()).receiptHash, report.receiptHash);
  await publish(next);
  assert.equal(await readCode(), originalCode);
  const skuId = await f.scalar("SELECT id FROM sales_items WHERE public_id=?", [pair.itemId]);
  assert.equal((await resolvePrices(f.pool, customerId, [String(skuId)]))[0].source, "manual");
  assert.equal((await preview()).ok, true);
  await edit(2, "78");
  assert.equal(
    await f.scalar("SELECT price FROM customer_prices WHERE customer_id=?", [customerId]),
    "78.0000",
  );
  assert.equal((await preview()).ok, true);
  await edit(3, "X");
  assert.equal((await preview()).ok, true);
  await edit(4, "0");
  assert.equal((await preview()).ok, true);
  await f.pool.execute(
    "UPDATE customer_price_versions SET reason='incorrect' WHERE generation=1 AND customer_id=?",
    [customerId],
  );
  assert.equal((await preview()).ok, false);
});
test("publication query growth batches operation reads projections and line allocations", async (t) => {
  const results = [];
  for (const [extraOrders, extraLines, extraCustomers, extraReportKeys, zeroReceipts = 0] of [
    [0, 0, 0, 0],
    [20, 0, 0, 0],
    [0, 20, 0, 0],
    [0, 0, 20, 20],
    [0, 0, 0, 0, 3],
    [0, 0, 0, 0, 1],
  ])
    await t.test(
      `${extraOrders} extra orders and ${extraLines} extra lines; ${zeroReceipts} non-posting receipts`,
      async (t) => {
        const f = await createErpFixture(t),
          i = source({ extraOrders, extraLines, extraCustomers, extraReportKeys, zeroReceipts }),
          batch = await stageWorkbook(f, f.actor, i),
          r = await reconcileBatch(f, f.actor, { batchId: batch.batchId, manifest: i.manifest });
        assert.equal(r.ok, true);
        if (extraCustomers) {
          await f.pool.query(
            "INSERT INTO customers(id,code,name,kind,vat_enabled,created_at,updated_at,code_provenance)VALUES ?",
            [
              i.mapped.customers.map((customer, n) => [
                customer.businessId,
                `existing${n}`,
                customer.name,
                "individual",
                0,
                f.clock.now(),
                f.clock.now(),
                "excel_import",
              ]),
            ],
          );
        }
        const root = resolve(".superpowers/sdd/2026-12-13-erp-p1");
        await mkdir(root, { recursive: true });
        const dir = await mkdtemp(join(root, "growth-backup-"));
        t.after(() => rm(dir, { recursive: true, force: true }));
        const assets = join(dir, "assets");
        await mkdir(assets, { mode: 0o700 });
        const verifier = await createDatabaseFixture(t),
          backup = await createContentBackup({
            pool: f.pool,
            database: f.dbConfig,
            verifyDatabase: verifier.config.database,
            directory: join(dir, "backup"),
            assetDirectory: assets,
            releaseId: "d".repeat(40) + "-16",
            flavor: process.env.BIBI_TEST_DB_FLAVOR || "mariadb",
            runTool: (k, a, io) => bridge(k, a, io, runNativeTool),
          });
        await backup.persist();
        f.clock.set(new Date());
        const login = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
        f.actor = await f.auth.authenticate(login.accessToken);
        const measured = {
          customerReferenceReads: 0,
          reportKeyReads: 0,
          reportKeyWrites: 0,
          total: 0,
          operations: 0,
          allocations: 0,
          monthly: 0,
          balanceReads: 0,
          balanceWrites: 0,
          movementWrites: 0,
        };
        await observePublication(
          f,
          async (sql) => {
            measured.total++;
            if (/^SELECT.*erp_master_versions.*customer_id.*legacy_internal/.test(sql))
              measured.customerReferenceReads++;
            if (/^SELECT.*FROM erp_report_keys/.test(sql)) measured.reportKeyReads++;
            if (/^INSERT INTO erp_report_keys/.test(sql)) measured.reportKeyWrites++;
            if (/^SELECT.*FROM erp_stock_balances/.test(sql)) measured.balanceReads++;
            if (/^(UPDATE erp_stock_balances|INSERT(?: IGNORE)? INTO erp_stock_balances)/.test(sql))
              measured.balanceWrites++;
            if (/^INSERT INTO stock_movements/.test(sql)) measured.movementWrites++;
            if (/^SELECT/i.test(sql) && /FROM erp_operations/i.test(sql)) measured.operations++;
            if (sql.startsWith("INSERT INTO sale_movement_allocations")) measured.allocations++;
            if (/^(INSERT|SELECT).*erp_(customer|product)_month/.test(sql)) measured.monthly++;
          },
          () =>
            publishBatch(f, f.actor, {
              batchId: batch.batchId,
              expectedMappingVersion: "v1",
              operationKey: randomUUID(),
              backupReceiptHash: backup.receiptHash,
              reconcileReceiptHash: r.receiptHash,
            }),
        );
        results.push(measured);
        console.log(
          "publication growth",
          JSON.stringify({ extraOrders, extraLines, extraCustomers, extraReportKeys, ...measured }),
        );
        assert.ok(measured.operations <= 8, `operation queries ${measured.operations}`);
        assert.equal(measured.allocations, 1);
        assert.ok(measured.monthly <= 10, `monthly queries ${measured.monthly}`);
        assert.ok(measured.balanceReads <= 2, `balance reads ${measured.balanceReads}`);
        assert.equal(measured.balanceWrites, 1);
        assert.equal(measured.movementWrites, 1);
        assert.ok(
          measured.customerReferenceReads <= 1,
          `customer reference reads ${measured.customerReferenceReads}`,
        );
        assert.ok(measured.reportKeyReads <= 2, `report key reads ${measured.reportKeyReads}`);
        assert.equal(measured.reportKeyWrites, 1);
        assert.equal(
          await f.scalar(
            "SELECT on_hand FROM erp_stock_balances WHERE sales_item_id=(SELECT id FROM sales_items WHERE barcode='00123')",
          ),
          "2.0000",
        );
        const post = await reconcileBatch(f, f.actor, {
          batchId: batch.batchId,
          manifest: i.manifest,
        });
        assert.equal(post.ok, true);
        if (zeroReceipts === 1) {
          const { admin } = await f.http();
          const path = "/api/erp/stock-receipts";
          const { id, revision } = (await admin(path)).rows.find((r) => r.nonPosting);
          const before = await f.scalar("SELECT COUNT(*) FROM stock_movements");
          const body = {
            action: "void",
            id,
            revision,
            key: randomUUID(),
            reason: "Hủy chứng từ không ghi kho",
          };
          const detail = await admin(path + "/" + id);
          assert.equal(detail.lines[0].qty, "0");
          assert.ok(detail.lines[0].rawKey);
          await admin(path, { body });
          const after = await admin(path + "/" + id);
          assert.equal(after.status, "void");
          assert.deepEqual(after.lines, detail.lines);
          assert.equal(await f.scalar("SELECT COUNT(*) FROM stock_movements"), before);
        } else if (zeroReceipts) {
          assert.equal(
            await f.scalar("SELECT COUNT(*) FROM receipt_line_versions WHERE non_posting=1"),
            "3",
            JSON.stringify(await f.rows("SELECT non_posting,qty FROM receipt_line_versions")),
          );
          await f.pool.execute("DELETE FROM receipt_line_versions WHERE non_posting=1");
          await assert.rejects(
            verifyReconcileReceipt(f, f.actor, batch.batchId, post.receiptHash),
            { status: 409 },
          );
          assert.equal(
            (await reconcileBatch(f, f.actor, { batchId: batch.batchId, manifest: i.manifest })).ok,
            false,
          );
        }
      },
    );
  assert.ok(results[1].total - results[0].total <= 500);
  assert.ok(results[2].total - results[0].total <= 8);
});

async function observePublication(f, observe, work) {
  const get = f.pool.getConnection.bind(f.pool);
  f.pool.getConnection = async () => {
    const c = await get(),
      names = ["execute", "query", "commit", "beginTransaction"];
    const saved = Object.fromEntries(names.map((name) => [name, c[name].bind(c)])),
      release = c.release.bind(c);
    for (const name of names)
      c[name] = async (...args) => {
        await observe(
          name === "commit"
            ? "COMMIT"
            : name === "beginTransaction"
              ? "START TRANSACTION"
              : args[0],
          c,
        );
        return saved[name](...args);
      };
    c.release = () => {
      for (const name of names) c[name] = saved[name];
      c.release = release;
      release();
    };
    return c;
  };
  try {
    return await work();
  } finally {
    f.pool.getConnection = get;
  }
}

for (const scenario of [
  false,
  true,
  "reordered",
  "reserved-a11",
  "reserved-8938565196437",
  "website-takeover",
])
  test(`publish rollback exposes zero canonical rows and retry commits once using real verified native backup; negative chronology=${scenario}`, async (t) => {
    const negative = scenario === true,
      reservedCode =
        typeof scenario === "string" && scenario.startsWith("reserved-") ? scenario.slice(9) : null;
    const f = await createErpFixture(t),
      i = source({ negative, reservedCode, dual: negative });
    const reorder = async () => {
      if (scenario === "reordered") {
        await stageWorkbook(f, f.actor, i);
        const oldPrices = i.mapped.prices,
          oldRows = i.manifest.rows;
        for (const c of i.workbook.cells)
          if (c.sheet === "SP" && /[23]$/.test(c.address))
            c.address = c.address.replace(/([23])$/, (_, r) => (r === "2" ? "3" : "2"));
        [i.approval.businessRows["SP!2"], i.approval.businessRows["SP!3"]] = [
          i.approval.businessRows["SP!3"],
          i.approval.businessRows["SP!2"],
        ];
        i.workbook.sha256 = "c".repeat(64);
        i.mapped = mapWorkbook(i.workbook, i.approval);
        assert.deepEqual(i.mapped.issues, []);
        i.preflight = preflightWorkbook(i.workbook);
        i.manifest = {
          ...i.manifest,
          sourceSha256: i.workbook.sha256,
          rows: identityCandidates(i.mapped).map((r) => {
            if (r.kind !== "price") return r;
            const p = i.mapped.prices.find(
              (p) => p.source.row === r.source.row && p.source.column === r.source.column,
            );
            const previous = oldPrices.find(
              (x) => x.customerId === p.customerId && x.salesItemId === p.salesItemId,
            );
            return {
              ...r,
              businessId: oldRows.find(
                (x) =>
                  x.kind === "price" &&
                  x.source.row === previous.source.row &&
                  x.source.column === previous.source.column,
              ).businessId,
            };
          }),
        };
      }
    };
    const role = randomUUID(),
      user = await f.scalar("SELECT id FROM users WHERE username='user01'"),
      grants = [
        "imports.map",
        "imports.reconcile",
        "imports.commit",
        "customers.import",
        "sales_items.import",
        "sales.confirm",
        "stock.confirm",
        "pricing.update",
        ...(negative ? ["stock.override"] : []),
      ];
    await f.pool.execute("INSERT INTO roles(id,name)VALUES(?,'publisher fixture')", [role]);
    await f.pool.execute("INSERT INTO user_roles VALUES(?,?)", [user, role]);
    for (const grant of grants)
      await f.pool.execute("INSERT INTO role_permissions VALUES(?,?)", [role, grant]);
    const authenticate = async () => {
      const login = await f.auth.login({ username: "user01", password: f.secrets.userPassword });
      f.actor = await f.auth.authenticate(login.accessToken);
    };
    await authenticate();
    await reorder();
    if (!negative && scenario !== "website-takeover") {
      const customer = i.mapped.customers[0].businessId;
      await f.pool.execute(
        "INSERT INTO customers(id,code,name,kind,vat_rate,vat_enabled,revision,created_at,updated_at,code_provenance)VALUES(?,?,'Existing ERP customer','individual',10,0,2,NOW(3),NOW(3),'excel_import')",
        [customer, `LEGACY-${customer}`],
      );
    }
    const batch = await stageWorkbook(f, f.actor, i),
      reconciliation = await reconcileBatch(f, f.actor, {
        batchId: batch.batchId,
        manifest: i.manifest,
      });
    assert.equal(reconciliation.ok, true);
    if (scenario === "website-takeover")
      await f.pool.execute(
        "INSERT INTO customers(id,code,name,address,kind,vat_enabled,created_at,updated_at)VALUES(?,'website','Website name','Website address','individual',0,NOW(3),NOW(3))",
        [i.mapped.customers[0].businessId],
      );
    const backupRoot = resolve(
      process.env.BIBI_TEST_PUBLICATION_BACKUP_ROOT ?? ".superpowers/sdd/2026-12-13-erp-p1",
    );
    await mkdir(backupRoot, { recursive: true });
    const dir = await mkdtemp(resolve(backupRoot, "publish-backup-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const assets = join(dir, "live-assets");
    await mkdir(assets, { mode: 0o700 });
    const verifier = await createDatabaseFixture(t);
    const backup = await createContentBackup({
      pool: f.pool,
      database: f.dbConfig,
      verifyDatabase: verifier.config.database,
      directory: join(dir, "backup"),
      assetDirectory: assets,
      releaseId: "d".repeat(40) + "-14",
      flavor: process.env.BIBI_TEST_DB_FLAVOR || "mariadb",
      runTool: (kind, args, io) => bridge(kind, args, io, runNativeTool),
    });
    await backup.persist();
    f.clock.set(new Date());
    await authenticate();
    const input = {
      batchId: batch.batchId,
      expectedMappingVersion: "v1",
      operationKey: randomUUID(),
      backupReceiptHash: backup.receiptHash,
      reconcileReceiptHash: reconciliation.receiptHash,
    };
    if (scenario === "website-takeover") {
      await assert.rejects(publishBatch(f, f.actor, input), { status: 409 });
      assert.deepEqual(
        await f.rows("SELECT name,address,code_provenance,revision FROM customers"),
        [
          {
            name: "Website name",
            address: "Website address",
            code_provenance: "legacy_internal",
            revision: 1,
          },
        ],
      );
      assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_orders"), "0");
      return;
    }
    if (reservedCode) {
      await observePublication(
        f,
        async (sql) => {
          if (
            sql.startsWith("UPDATE customers SET code=") ||
            sql.startsWith("INSERT INTO sales_items")
          )
            throw Error("Reserved master reached canonical writes");
        },
        () => assert.rejects(publishBatch(f, f.actor, input), { status: 409 }),
      );
      assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_items"), "0");
      return;
    }
    await t.test(
      "unresolved state or issues on a staged line blocks all canonical writes",
      async () => {
        const row = (
          await f.rows(
            "SELECT id FROM import_rows WHERE kind=5 AND batch_id=(SELECT id FROM import_batches WHERE file_version_id=?) ORDER BY id LIMIT 1",
            [batch.batchId],
          )
        )[0];
        for (const sql of ["state=2", "issues=JSON_ARRAY('UNRESOLVED')"]) {
          await f.pool.execute(`UPDATE import_rows SET ${sql} WHERE id=?`, [row.id]);
          try {
            await observePublication(
              f,
              async (query) => {
                if (query.startsWith("INSERT INTO sales_items"))
                  throw Error("Unresolved staging reached canonical inserts");
              },
              () => assert.rejects(publishBatch(f, f.actor, input), { status: 409 }),
            );
            assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_items"), "0");
          } finally {
            await f.pool.execute("UPDATE import_rows SET state=0,issues=NULL WHERE id=?", [row.id]);
          }
        }
      },
    );
    for (const phase of ["reconciliation", "commit"])
      await t.test(`backup expires during ${phase} and cannot reach canonical commit`, async () => {
        const now = f.clock.now();
        let advanced = false;
        await f.pool.execute(
          "UPDATE refresh_token_sessions SET idle_expires_at=?,absolute_expires_at=? WHERE id=?",
          [new Date(+now + 7200000), new Date(+now + 7200000), f.actor.sid],
        );
        try {
          await observePublication(
            f,
            async (sql) => {
              if (
                !advanced &&
                (phase === "reconciliation"
                  ? sql.startsWith("SELECT * FROM reconciliation_runs WHERE receipt_hash=")
                  : sql.startsWith("UPDATE erp_aggregate_control SET data_revision="))
              ) {
                f.clock.advance(3600001);
                advanced = true;
              }
              if (
                advanced &&
                ((phase === "reconciliation" && sql.startsWith("INSERT INTO sales_items")) ||
                  sql === "COMMIT")
              )
                throw Error("Expired backup reached canonical write or commit");
            },
            () =>
              assert.rejects(
                publishBatch(f, f.actor, input),
                /Invalid expired or foreign ERP backup receipt/,
              ),
          );
          assert.equal(advanced, true);
          assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_items"), "0");
        } finally {
          f.clock.set(now);
        }
      });
    await t.test(
      "current imports.commit and each domain grant are mandatory after preview",
      async () => {
        for (const grant of grants.filter(
          (g) => !["imports.map", "imports.reconcile"].includes(g),
        )) {
          await f.pool.execute("DELETE FROM role_permissions WHERE role_id=? AND permission_id=?", [
            role,
            grant,
          ]);
          await assert.rejects(publishBatch(f, f.actor, input), {
            status: 403,
          });
          assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_items"), "0");
          await f.pool.execute("INSERT INTO role_permissions VALUES(?,?)", [role, grant]);
        }
      },
    );
    await t.test(
      "expired and foreign/schema-mismatched backup proofs and changed reconciliation cannot publish",
      async () => {
        const now = f.clock.now();
        f.clock.advance(3600001);
        await authenticate();
        await assert.rejects(
          publishBatch(f, f.actor, input),
          /Invalid expired or foreign ERP backup receipt/,
        );
        f.clock.set(now);
        await authenticate();
        for (const [column, value] of [
          ["database_identity", "foreign"],
          ["schema_version", 8],
        ]) {
          const old = (
            await f.rows(`SELECT ${column} value FROM erp_backup_receipts WHERE receipt_hash=?`, [
              backup.receiptHash,
            ])
          )[0].value;
          await f.pool.execute(`UPDATE erp_backup_receipts SET ${column}=? WHERE receipt_hash=?`, [
            value,
            backup.receiptHash,
          ]);
          await assert.rejects(
            publishBatch(f, f.actor, input),
            /Invalid expired or foreign ERP backup receipt/,
          );
          await f.pool.execute(`UPDATE erp_backup_receipts SET ${column}=? WHERE receipt_hash=?`, [
            old,
            backup.receiptHash,
          ]);
        }
        await assert.rejects(
          publishBatch(f, f.actor, { ...input, reconcileReceiptHash: "0".repeat(64) }),
        );
        assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_items"), "0");
      },
    );
    await t.test("an oversized source is rejected before any canonical writes", async () => {
      const raw = await f.rows(
        "SELECT id,payload FROM import_rows WHERE batch_id=(SELECT id FROM import_batches WHERE file_version_id=?) AND kind=7 ORDER BY id LIMIT 2",
        [batch.batchId],
      );
      for (const row of raw)
        await f.pool.execute(
          "UPDATE import_rows SET payload=JSON_OBJECT('oversized',REPEAT('x',9000000)) WHERE id=?",
          [row.id],
        );
      await assert.rejects(publishBatch(f, f.actor, input), {
        code: "BATCH_TOO_LARGE",
        status: 413,
      });
      assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_items"), "0");
      for (const row of raw)
        await f.pool.execute("UPDATE import_rows SET payload=? WHERE id=?", [
          typeof row.payload === "string" ? row.payload : JSON.stringify(row.payload),
          row.id,
        ]);
    });
    await t.test("missing and forged proofs cannot publish", async () => {
      for (const hash of ["", "0".repeat(64)])
        await assert.rejects(publishBatch(f, f.actor, { ...input, backupReceiptHash: hash }));
      assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_items"), "0");
    });
    await t.test(
      "late grant revocation rolls back all writes and uncommitted masters are invisible externally",
      async () => {
        const before = await f.counts(),
          getConnection = f.pool.getConnection.bind(f.pool);
        let observed = false;
        f.pool.getConnection = async () => {
          const c = await getConnection(),
            execute = c.execute.bind(c),
            release = c.release.bind(c);
          c.execute = async (sql, ...args) => {
            const result = await execute(sql, ...args);
            if (typeof sql === "string" && sql.startsWith("INSERT INTO sales_items")) {
              observed = true;
              assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_items"), "0");
              await execute("DELETE FROM role_permissions WHERE role_id=? AND permission_id=?", [
                role,
                "pricing.update",
              ]);
            }
            return result;
          };
          c.release = () => {
            c.execute = execute;
            c.release = release;
            release();
          };
          return c;
        };
        try {
          await assert.rejects(publishBatch(f, f.actor, input), { status: 403 });
        } finally {
          f.pool.getConnection = getConnection;
        }
        assert.equal(observed, true);
        assert.deepEqual(await f.counts(), before);
      },
    );
    await t.test("failure at the final publication boundary rolls everything back", async () => {
      const before = await f.counts();
      await f.pool.query(
        "CREATE TRIGGER fail_publish BEFORE INSERT ON erp_publications FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='injected publication failure'",
      );
      await assert.rejects(publishBatch(f, f.actor, input), /injected publication failure/);
      await f.pool.query("DROP TRIGGER fail_publish");
      assert.deepEqual(await f.counts(), before);
    });
    await t.test(
      "a session revoked at the publication boundary rolls all writes back",
      async () => {
        let revoked = false;
        await observePublication(
          f,
          async (sql, c) => {
            if (!revoked && sql.startsWith("INSERT INTO erp_publications")) {
              revoked = true;
              await c.execute("UPDATE refresh_token_sessions SET revoked_at=? WHERE id=?", [
                f.clock.now(),
                f.actor.sid,
              ]);
            }
          },
          () => assert.rejects(publishBatch(f, f.actor, input), { status: 401 }),
        );
        assert.equal(revoked, true);
        assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_items"), "0");
        assert.equal(
          await f.scalar(
            "SELECT COUNT(*) FROM refresh_token_sessions WHERE id=? AND revoked_at IS NOT NULL",
            [f.actor.sid],
          ),
          "0",
        );
      },
    );
    if (scenario === "reordered")
      for (const table of [
        "sales_items",
        "sales_orders",
        "sales_order_versions",
        "stock_receipts",
        "receipt_versions",
        "erp_report_keys",
        "erp_publications",
      ])
        await f.pool.query(`ALTER TABLE ${table} AUTO_INCREMENT=9223372036854775809`);
    const sqlCount = { total: 0, userReads: 0, lastInsertId: 0 };
    const result = await observePublication(
      f,
      async (sql) => {
        sqlCount.total++;
        if (sql.startsWith("SELECT * FROM users")) sqlCount.userReads++;
        if (sql.includes("LAST_INSERT_ID()")) sqlCount.lastInsertId++;
      },
      () => publishBatch(f, f.actor, input),
    );
    console.log("publication SQL", scenario, JSON.stringify(sqlCount));
    if (scenario === "reordered")
      assert.ok(
        BigInt(await f.scalar("SELECT MIN(id) FROM sales_order_versions")) >
          BigInt(Number.MAX_SAFE_INTEGER),
      );
    await t.test("publication timestamps are set together with committed batch state", async () => {
      const row = (
        await f.rows(
          "SELECT state,published_at,updated_at FROM import_batches WHERE file_version_id=?",
          [batch.batchId],
        )
      )[0];
      assert.equal(String(row.state), "2");
      assert.notEqual(row.published_at, null);
      assert.equal(String(row.published_at), String(row.updated_at));
    });
    await t.test(
      "publication batches SQL and authorizes all grants at transaction boundaries",
      () => {
        assert.ok(sqlCount.total <= 300, JSON.stringify(sqlCount));
        assert.equal(sqlCount.userReads, 2);
        assert.equal(sqlCount.lastInsertId, 0);
      },
    );
    assert.equal(result.replayed, false);
    assert.equal(result.dataRevision, "4");
    assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_publications"), "1");
    if (!negative)
      assert.equal(
        await f.scalar("SELECT vat_rate FROM customers WHERE id=?", [
          i.mapped.customers[0].businessId,
        ]),
        "10.00",
      );
    assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_order_versions"), "2");
    assert.equal(await f.scalar("SELECT on_hand FROM erp_stock_balances"), "2.0000");
    assert.equal(
      await f.scalar("SELECT customer_subtotal FROM erp_customer_month"),
      negative ? "3060007.00000000" : "3060006.00000000",
    );
    assert.equal(
      await f.scalar("SELECT SUM(vat_amount) FROM sales_order_versions"),
      negative ? "244800.4800000000" : "0.0000000000",
    );
    assert.equal(
      await f.scalar("SELECT SUM(grand_total) FROM sales_order_versions"),
      negative ? "3304806.4800000000" : "3060006.0000000000",
    );
    assert.equal(
      await f.scalar(
        "SELECT COUNT(*) FROM sales_order_versions WHERE amount_in_words IS NOT NULL AND words_rule_version='excel_compat_v1'",
      ),
      "2",
    );
    if (negative) {
      const { admin } = await f.http();
      const orders = await admin(
        "/api/erp/customers/" +
          i.mapped.customers[0].businessId +
          "/orders?from=2026-07-01&to=2026-07-31",
      );
      const imported = orders.items.find((o) => o.customerSubtotal === "3060001.00000000");
      assert.equal(imported.grandTotal, "3304800.0000000000");
      const pinned = await admin(
        "/api/erp/sales-orders/" + i.mapped.orders[1].businessId + "/print?revision=1",
      );
      assert.equal(pinned.total, "3304800");
      assert.equal(
        pinned.words,
        await f.scalar("SELECT amount_in_words FROM sales_order_versions WHERE discrepancy<>0"),
      );
    }
    const retry = await publishBatch(f, f.actor, input);
    assert.equal(retry.replayed, true);
    assert.equal(retry.dataRevision, result.dataRevision);
    assert.equal(await f.scalar("SELECT COUNT(*) FROM stock_movements"), "2");
    assert.equal(await f.scalar("SELECT COUNT(*) FROM price_cells"), "2");
    assert.equal(await f.scalar("SELECT price FROM customer_prices"), "3.0000");
    assert.equal(
      await f.scalar("SELECT unit_price FROM sales_line_versions WHERE stock_policy=0"),
      "2.0000",
    );
    assert.equal(
      await f.scalar("SELECT SUM(qty) FROM sales_line_versions WHERE stock_policy=1"),
      "500.0000",
    );
    assert.equal(
      await f.scalar("SELECT COUNT(*) FROM sales_items WHERE barcode IN('a11','8938565196437')"),
      "0",
    );
    assert.equal(
      await f.scalar(
        "SELECT COUNT(*) FROM reconciliation_exceptions WHERE sales_item_id IS NOT NULL OR report_key_id IS NOT NULL",
      ),
      "0",
    );
    assert.equal(await f.scalar("SELECT COUNT(*) FROM stock_adjustments"), "0");
    if (negative) {
      const movement = (
        await f.rows(
          "SELECT m.stock_before,m.stock_after,m.source,m.reason FROM stock_movements m JOIN erp_operations o ON o.id=m.operation_id ORDER BY o.data_revision LIMIT 1",
        )
      )[0];
      assert.equal(movement.stock_before, "0.0000");
      assert.equal(movement.stock_after, "5.0000");
      assert.equal(await f.scalar("SELECT COUNT(*) FROM stock_movements WHERE stock_after<0"), "0");
      assert.equal(movement.source, "import");
      assert.match(movement.reason, /Q7 ending-only/);
    }
    const published = await reconcileBatch(f, f.actor, {
      batchId: batch.batchId,
      manifest: i.manifest,
    });
    assert.equal(published.ok, true);
    if (scenario === false)
      await t.test(
        "archiving an imported customer preserves published reconciliation",
        async () => {
          const id = i.mapped.customers[0].businessId;
          await f.pool.execute("UPDATE customers SET active=0,deleted_at=? WHERE id=?", [
            f.clock.now(),
            id,
          ]);
          try {
            assert.equal(
              (await verifyReconcileReceipt(f, f.actor, batch.batchId, published.receiptHash))
                .receiptHash,
              published.receiptHash,
            );
            assert.equal(
              (await reconcileBatch(f, f.actor, { batchId: batch.batchId, manifest: i.manifest }))
                .ok,
              true,
            );
          } finally {
            await f.pool.execute("UPDATE customers SET active=1,deleted_at=NULL WHERE id=?", [id]);
          }
        },
      );
    if (scenario === false)
      await t.test("report-only report keys cannot acquire canonical SKU targets", async () => {
        await f.pool.execute(
          "UPDATE erp_report_keys SET sales_item_id=(SELECT MIN(id) FROM sales_items) WHERE raw_identity='a11'",
        );
        try {
          await assert.rejects(
            verifyReconcileReceipt(f, f.actor, batch.batchId, published.receiptHash),
            { status: 409 },
          );
          assert.equal(
            (await reconcileBatch(f, f.actor, { batchId: batch.batchId, manifest: i.manifest })).ok,
            false,
          );
        } finally {
          await f.pool.execute(
            "UPDATE erp_report_keys SET sales_item_id=NULL WHERE raw_identity='a11'",
          );
        }
      });
    await t.test("replay reauthorizes every recorded domain grant", async () => {
      for (const grant of grants.filter((g) => !["imports.map", "imports.reconcile"].includes(g))) {
        await f.pool.execute("DELETE FROM role_permissions WHERE role_id=? AND permission_id=?", [
          role,
          grant,
        ]);
        await assert.rejects(publishBatch(f, f.actor, input), { status: 403 });
        await f.pool.execute("INSERT INTO role_permissions VALUES(?,?)", [role, grant]);
      }
      assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_publications"), "1");
    });
    if (scenario === false)
      await t.test("published report-only sales reverse revenue without moving a SKU", async () => {
        const { admin } = await f.http();
        const id = await f.scalar(
          "SELECT o.public_id FROM sales_orders o JOIN sales_line_versions l ON l.order_version_id=o.current_version_id WHERE stock_policy=1 LIMIT 1",
        );
        const path = "/api/erp/sales-orders";
        const copy = await admin(path + "/" + id + "/print?revision=1");
        assert.equal(copy.legacy, true);
        assert.equal(
          copy.lines.every((l) => l.reportOnly),
          true,
        );
        for (const [action, revision] of [
          ["hide", 1],
          ["unhide", 2],
        ]) {
          await admin(path, {
            body: { action, revision, id, key: randomUUID(), reason: "Kiểm tra đối soát" },
          });
          assert.equal(await f.scalar("SELECT on_hand FROM erp_stock_balances"), "2.0000");
          assert.equal(
            await f.scalar("SELECT customer_subtotal FROM erp_customer_month"),
            action === "hide" ? "6.00000000" : "3060006.00000000",
          );
        }
      });
    if (negative)
      await t.test(
        "notes-only edit preserves frozen print, inferred fields and separate customer basis",
        async () => {
          const { admin } = await f.http();
          const path = "/api/erp/sales-orders";
          const id = i.mapped.orders[1].businessId;
          const print = (n) => admin(path + "/" + id + "/print?revision=" + n);
          const v1 = await print(1);
          const form = {
            customerId: v1.customerId,
            customerRevision: v1.customerRevision,
            day: v1.day,
            address: v1.address,
            vat: v1.vat,
            notes: "Giao sáng",
            lines: v1.lines.map((l) => ({ source: l.id, qty: l.qty, itemId: l.itemId })),
          };
          const body = {
            id,
            key: randomUUID(),
            action: "edit",
            revision: 1,
            reason: "Cập nhật ghi chú",
            form,
          };
          for (const v of [
            await admin(path + "/preview", { body }),
            await admin(path, { body }).then(() => print(2)),
          ]) {
            for (const field of [
              "name",
              "customerRevision",
              "address",
              "total",
              "vatAmount",
              "words",
              "wordsRule",
              "inferred",
              "subtotal",
              "customerSubtotal",
            ])
              assert.deepEqual(v[field], v1[field], field);
          }
          assert.deepEqual(await print(1), v1);
          assert.equal(
            await f.scalar(
              "SELECT COUNT(*) FROM sales_order_versions WHERE discrepancy<>0 AND occurred_at='2026-07-03 05:30:00'",
            ),
            "2",
          );
          assert.equal(
            await f.scalar("SELECT customer_subtotal FROM erp_customer_month"),
            "3060007.00000000",
          );
        },
      );
    await t.test("changed replay payload and revoked sessions cannot return results", async () => {
      await assert.rejects(
        publishBatch(f, f.actor, { ...input, expectedMappingVersion: "changed" }),
        { status: 409 },
      );
      await f.pool.execute("UPDATE refresh_token_sessions SET revoked_at=NOW(3)");
      await assert.rejects(publishBatch(f, f.actor, input), { status: 401 });
    });
  });
