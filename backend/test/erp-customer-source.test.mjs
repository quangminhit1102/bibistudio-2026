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
import { storedSource } from "../dist/erp/import/reimport.js";
import { reconcileBatch } from "../dist/erp/import/reconcile.js";
import { publishBatch } from "../dist/erp/import/publish.js";
import { parseIntent } from "../dist/erp/customers/contracts.js";
import { previewCustomer } from "../dist/erp/customers/preview.js";
import { saveCustomer } from "../dist/erp/customers/write.js";
import { source } from "./helpers/erp-import-source.mjs";

function next(a, order = false) {
  const b = structuredClone(a);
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

  if (order) {
    for (const [col, value] of Object.entries({
      A: "2026-07-01T00:00:00",
      B: "Customer",
      C: "2",
      D: "00123,1,2|",
      E: "0",
    }))
      put(b, sheet, col + "24", value, { A: "d", C: "n", E: "b" }[col]);
    b.approval.businessRows[sheet + "!24"] = randomUUID();
    b.approval.businessRows[sheet + "!24:4:1"] = randomUUID();
  } else {
    for (const [col, value] of Object.entries({
      A: "2",
      B: "C2",
      C: "New customer",
      D: "New address",
      E: "Không",
    }))
      put(b, "Khách Hàng", col + "3", value);
    b.approval.customerRows["Khách Hàng!3"] = randomUUID();
  }
  prepare(b, order ? "d" : "c", order ? "v3" : "v2");
  return b;
}

async function setup(t, existing = false, reorder = false) {
  const f = await createErpFixture(t),
    a = source(),
    id = a.mapped.customers[0].businessId;
  if (existing)
    await f.pool.execute(
      "INSERT INTO customers(id,code,name,kind,vat_enabled,email,code_provenance,created_at,updated_at) VALUES(?,'C1','Customer','individual',0,'original@example.com','excel_import',NOW(3),NOW(3))",
      [id],
    );
  const root = resolve(".superpowers/sdd/2026-12-13-erp-p1");
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, "reimport-backup-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const assets = join(dir, "assets");
  await mkdir(assets, { mode: 0o700 });
  const prepare = async (i) => {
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

    return input;
  };
  if (existing) {
    // The first publication can reuse approved mappings from another staged batch.
    const staged = structuredClone(a);
    staged.workbook.sha256 =
      staged.preflight.sourceSha256 =
      staged.manifest.sourceSha256 =
      staged.mapped.provenance.sourceSha256 =
        "a".repeat(64);
    if (reorder) {
      for (const cell of staged.workbook.cells)
        if (cell.sheet === "Khách Hàng") cell.address = cell.address.replace(/2$/, "3");
      staged.approval.customerRows["Khách Hàng!3"] = id;
      delete staged.approval.customerRows["Khách Hàng!2"];
      staged.preflight = preflightWorkbook(staged.workbook);
      staged.mapped = mapWorkbook(staged.workbook, staged.approval);
      const customer = identityCandidates(staged.mapped).find((r) => r.kind === "customer");
      staged.manifest.rows = staged.manifest.rows.map((r) =>
        r.kind === "customer" ? customer : r,
      );
    }
    await stageWorkbook(f, f.actor, staged);
  }
  const first = await prepare(a);
  await publishBatch(f, f.actor, first);
  const act = async (action, expectedRevision, changes) => {
    const intent = parseIntent({
      id,
      action,
      expectedRevision,
      reason: "fixture",
      ...(changes ? { changes } : {}),
    });
    const { token } = await previewCustomer(f.pool, f.actor, intent, f.config.jwtSecret);
    return saveCustomer(f, f.actor, { key: randomUUID(), intent, token }, f.config.jwtSecret);
  };
  const reconcile = async (i) =>
    reconcileBatch(f, f.actor, {
      batchId: (await stageWorkbook(f, f.actor, i)).batchId,
      manifest: i.manifest,
    });
  return { f, a, id, act, prepare, reconcile, batchId: first.batchId };
}

test("direct reconciliation accepts only audited native customer revisions after publication", async (t) => {
  const { f, a, id, batchId, reconcile } = await setup(t);
  const direct = () => reconcileBatch(f, f.actor, { batchId, manifest: a.manifest });
  const save = async (raw) => {
    const intent = parseIntent(raw);
    const { token } = await previewCustomer(f.pool, f.actor, intent, f.config.jwtSecret);
    const result = await saveCustomer(
      f,
      f.actor,
      { key: randomUUID(), intent, token },
      f.config.jwtSecret,
    );
    const checked = await direct();
    assert.equal(checked.ok, true, raw.action + ": " + checked.pending.join(","));
    return result;
  };
  let native = await save({
    action: "create",
    changes: { name: "Independent", kind: "company", vat: false },
  });
  for (const action of ["deactivate", "delete", "restore"]) {
    native = await save({
      action,
      id: native.id,
      expectedRevision: native.revision,
      reason: "fixture",
    });
  }
  await f.pool.query("UPDATE erp_aggregate_control SET data_revision=data_revision+1 WHERE id=1");
  assert.ok((await direct()).pending.includes("PUBLICATION_REVISION"));
  await f.pool.query("UPDATE erp_aggregate_control SET data_revision=data_revision-1 WHERE id=1");
  await f.pool.query("DELETE FROM audit_logs WHERE action='erp.customers.restore'");
  assert.ok((await direct()).pending.includes("PUBLICATION_REVISION"));
  assert.equal((await reconcile(next(a))).ok, true);
  await f.pool.execute("UPDATE customers SET name='changed' WHERE id=?", [id]);
  await assert.rejects(direct(), { status: 409, code: "CUSTOMER_SOURCE" });
});

test("append does not reactivate customers or overwrite contacts", async (t) => {
  const { f, a, id, act, prepare, reconcile } = await setup(t, true);
  await assert.rejects(act("update", 2, { email: "new@example.com" }), {
    status: 409,
    code: "CUSTOMER_FIELD_LOCKED",
  });
  await act("update", 2, { phone: "0012345678" });
  await act("deactivate", 3);
  await f.pool.query(
    "INSERT INTO customers(id,code,name,kind,vat_enabled,code_provenance,created_at,updated_at) VALUES(?,'ERP-native','New customer','company',0,'erp_native',NOW(3),NOW(3))",
    [randomUUID()],
  );
  const b = next(a);
  const input = await prepare(b);
  await publishBatch(f, f.actor, input);
  assert.equal((await publishBatch(f, f.actor, input)).replayed, true);
  const [after] = await f.rows("SELECT active,phone,email,revision FROM customers WHERE id=?", [
    id,
  ]);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM customers WHERE name='New customer'"), "2");
  assert.equal(after.active, 0);
  assert.equal(after.phone, "0012345678");
  assert.equal(after.email, "original@example.com");
  assert.equal(after.revision, 4);
  await assert.rejects(
    reconcile(next(b, true)),
    (e) =>
      e.status === 409 &&
      e.details?.stoppedCustomers?.some((x) => x.sheet === "Lịch Sử Đơn Hàng" && x.row === 24),
  );
  assert.equal((await act("activate", 4)).state, "active");
});

test("activation requires continuous immutable Excel evidence and accepts audited changes", async (t) => {
  const { f, a, id, act, prepare, reconcile } = await setup(t);
  await act("update", 1, { notes: "ERP" });
  await act("deactivate", 2);
  assert.equal((await act("activate", 3)).state, "active");
  await act("deactivate", 4);
  assert.equal((await reconcile(a)).ok, true);
  const intent = parseIntent({ id, action: "activate", expectedRevision: 5, reason: "fixture" });
  const c = await f.pool.getConnection();
  try {
    for (const sql of [
      "UPDATE customers SET code_provenance='erp_native'",
      "UPDATE customers SET address='different'",
      "UPDATE erp_master_versions SET before_snapshot=JSON_SET(before_snapshot,'$.notes','gap') WHERE entity_type=0 AND revision=3",
      "UPDATE erp_master_versions SET after_snapshot=JSON_SET(after_snapshot,'$.kind','company') WHERE entity_type=0 AND revision=2",
      "UPDATE legacy_mappings SET fingerprint=REPEAT('0',64) WHERE entity_type=0",
      "UPDATE legacy_mappings SET evidence=JSON_OBJECT() WHERE entity_type=0",
    ]) {
      await c.beginTransaction();
      await c.query(sql);
      const preview = await previewCustomer(c, f.actor, intent, f.config.jwtSecret);
      await c.rollback();
      assert.equal(preview.blockers[0]?.code, "CUSTOMER_SOURCE", sql);
    }
  } finally {
    await c.rollback();
    c.release();
  }
  const b = next(a);
  const input = await prepare(b);
  await f.pool.query("DELETE FROM erp_master_versions WHERE entity_type=0 AND revision=2");
  await assert.rejects(act("activate", 5), { status: 409, code: "CUSTOMER_SOURCE" });
  const before = await f.counts();
  await assert.rejects(publishBatch(f, f.actor, input), { status: 409 });
  assert.deepEqual(await f.counts(), before);
  await assert.rejects(reconcile(b), { status: 409 });
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_publications"), "1");
});

test("stored references accept only empty or canonical Excel columns through XFD", () => {
  const ref = (column_ref) =>
    storedSource({ sheet: "SP", row_no: 1, column_ref, token_ordinal: 0 });
  for (const [text, n] of [
    ["", null],
    ["A", 1],
    ["Z", 26],
    ["AA", 27],
    ["XFD", 16384],
  ])
    assert.equal(ref(text).column, n);
  for (const text of [null, undefined, "@", "@A", "a", "A ", "A1", "XFE", "AAAA"])
    assert.equal(ref(text), null);
});

test("malformed Excel columns cannot alias an empty customer column", async (t) => {
  const { f, a, act } = await setup(t, true);
  await act("deactivate", 2);
  const request = {
    batchId: await f.scalar("SELECT file_version_id FROM import_batches WHERE state=2"),
    manifest: a.manifest,
  };
  assert.equal((await reconcileBatch(f, f.actor, request)).ok, true);
  for (const [side, state] of [
    ["mapped", 1],
    ["published", 2],
  ]) {
    const row = await f.scalar(
      "SELECT r.id FROM import_rows r JOIN import_batches b ON r.batch_id=b.id WHERE r.kind=0 AND b.state=?",
      [state],
    );
    const [changed] = await f.pool.execute(
      "UPDATE import_rows SET column_ref='@' WHERE id=? AND column_ref=''",
      [row],
    );
    assert.equal(changed.changedRows, 1);
    try {
      await t.test(side + " column blocks activation", async () => {
        await assert.rejects(act("activate", 3), { status: 409, code: "CUSTOMER_SOURCE" });
      });
      await t.test(side + " column blocks reconciliation", async () => {
        await assert.rejects(reconcileBatch(f, f.actor, request), {
          status: 409,
          code: "RECONCILIATION_STALE",
        });
      });
    } finally {
      await f.pool.execute("UPDATE import_rows SET column_ref='' WHERE id=?", [row]);
    }
  }
  assert.equal((await act("activate", 3)).state, "active");
});

test("activation verifies each publication's own manifest after customer reorder", async (t) => {
  const { f, a, id, act, prepare } = await setup(t, true, true);
  await act("deactivate", 2);
  const [row] = await f.rows(
    `SELECT r.id,r.row_no,s.row_no mapped_row FROM erp_publications p
    JOIN erp_publication_entities e ON e.publication_id=p.id
    JOIN legacy_mappings m ON m.id=e.mapping_id JOIN import_rows s ON s.id=m.source_row_id
    JOIN import_rows r ON r.batch_id=p.batch_id AND r.business_identity=e.business_id
    WHERE e.business_id=? AND r.id<>s.id`,
    [id],
  );
  assert.notEqual(row.row_no, row.mapped_row);
  const intent = parseIntent({ id, action: "activate", expectedRevision: 3, reason: "fixture" });
  const assertDriftBlocked = async () => {
    const c = await f.pool.getConnection();
    try {
      await c.beginTransaction();
      await c.execute(
        "UPDATE import_rows SET row_no=99,payload=JSON_SET(payload,'$.source.row',99) WHERE id=?",
        [row.id],
      );
      const preview = await previewCustomer(c, f.actor, intent, f.config.jwtSecret);
      assert.equal(preview.blockers[0]?.code, "CUSTOMER_SOURCE");
    } finally {
      await c.rollback();
      c.release();
    }
  };
  await t.test("latest publication drift", assertDriftBlocked);
  await publishBatch(f, f.actor, await prepare(next(a)));
  await t.test("earlier publication drift", assertDriftBlocked);
  assert.equal((await act("activate", 3)).state, "active");
});

test("activation checks both sides of every published customer identity", async (t) => {
  const { f, a, id, act, prepare } = await setup(t, true);
  await act("deactivate", 2);
  await publishBatch(f, f.actor, await prepare(next(a)));
  const intent = parseIntent({ id, action: "activate", expectedRevision: 3, reason: "fixture" });
  const c = await f.pool.getConnection();
  try {
    for (const [name, ...statements] of [
      [
        "published row drift",
        "UPDATE import_rows SET row_no=99 WHERE kind=0 AND batch_id=(SELECT MIN(batch_id) FROM erp_publications)",
      ],
      [
        "mapped row drift",
        "UPDATE import_rows SET row_no=99 WHERE kind=0 AND batch_id NOT IN (SELECT batch_id FROM erp_publications)",
      ],
      [
        "mapping raw identity drift",
        "UPDATE legacy_mappings SET raw_identity='wrong' WHERE business_id=?",
      ],
      [
        "missing later customer row",
        "UPDATE import_rows SET business_identity=NULL WHERE business_identity=? AND batch_id=(SELECT MAX(batch_id) FROM erp_publications)",
      ],
      [
        "native label with detached customer links",
        "UPDATE customers SET code_provenance='erp_native' WHERE id=?",
        "UPDATE legacy_mappings SET customer_id=NULL WHERE business_id=?",
      ],
    ])
      await t.test(name, async () => {
        await c.beginTransaction();
        try {
          for (const sql of statements) {
            const [result] = await c.query(sql, [id]);
            assert.ok(result.changedRows > 0);
          }
          const preview = await previewCustomer(c, f.actor, intent, f.config.jwtSecret);
          assert.equal(preview.blockers[0]?.code, "CUSTOMER_SOURCE");
        } finally {
          await c.rollback();
        }
      });
  } finally {
    c.release();
  }
});

test("stop after reconciliation blocks locked publication without partial writes", async (t) => {
  const { f, a, act, prepare } = await setup(t);
  const input = await prepare(next(a, true));
  const before = await f.counts();
  const lockAttempt = Promise.withResolvers();
  let publication;
  // Start a second real writer while the stop still holds its transaction locks.
  f.writerPool = {
    async getConnection() {
      const c = await f.pool.getConnection();
      const commit = c.commit.bind(c);
      c.commit = async () => {
        c.commit = commit;
        const writerPool = {
          async getConnection() {
            const other = await f.pool.getConnection();
            const query = other.query.bind(other);
            other.query = (sql, ...args) => {
              const result = query(sql, ...args);
              if (sql.includes("GET_LOCK(CONCAT('bibi-rbac:")) {
                other.query = query;
                lockAttempt.resolve();
              }
              return result;
            };
            return other;
          },
        };
        publication = assert.rejects(publishBatch({ ...f, writerPool }, f.actor, input), {
          status: 409,
          code: "ERP_REIMPORT_REVIEW_REQUIRED",
        });
        await Promise.race([
          lockAttempt.promise,
          publication.then(() => assert.fail("publication ended before lock attempt")),
        ]);
        await commit();
      };
      return c;
    },
  };
  await act("deactivate", 1);
  assert.ok(publication);
  await publication;
  const after = await f.counts();
  for (const table of [
    "erp_publications",
    "sales_orders",
    "sales_order_versions",
    "stock_movements",
    "customers",
  ])
    assert.equal(after[table], before[table]);
  assert.equal(await f.scalar("SELECT active FROM customers"), "0");
});
