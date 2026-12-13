import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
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
import { reconcileBatch } from "../dist/erp/import/reconcile.js";
import { publishBatch } from "../dist/erp/import/publish.js";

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

function source({ negative = false, reservedCode = null } = {}) {
  const S = {
      customers: "Khách Hàng",
      skus: "SP",
      orders: "Lịch Sử Đơn Hàng",
      receipts: "Nhập Kho",
      stock: "Tồn Kho",
    },
    cells = [],
    approval = {
      mappingVersion: "v1",
      approvedBy: "operator fixture",
      customerRows: {},
      businessRows: {},
      exceptions: {},
      skuAliases: {},
      reportOnlyCodes: [],
    };
  const put = (sheet, address, value, type = "inlineStr") =>
    cells.push({ sheet, address, value, type, formula: null, rawPartHash: "a".repeat(64) });
  for (const [col, v] of Object.entries({
    A: "1",
    B: "C1",
    C: "Customer",
    D: "Address",
    E: negative ? "Có" : "Không",
  }))
    put(S.customers, col + "2", v);
  for (const [col, v] of Object.entries({ A: "1", B: "Product", C: "00123", D: "cái", E: "2" }))
    put(S.skus, col + "2", v, col === "E" ? "n" : "inlineStr");
  for (const [col, v] of Object.entries({
    A: "2",
    B: "Reset product",
    C: reservedCode ?? "R",
    D: "cái",
    E: "4",
  }))
    put(S.skus, col + "3", v, col === "E" ? "n" : "inlineStr");
  put(S.skus, "G1", "Customer");
  put(S.skus, "G2", "3", "n");
  put(S.skus, "G3", "0", "n");
  for (const [col, v] of Object.entries({
    A: negative ? "2026-07-01T00:00:00" : "2026-07-02T00:00:00",
    B: "Customer",
    C: "6",
    D: "00123,3,2|",
    E: "1",
  }))
    put(
      S.orders,
      col + "2",
      v,
      col === "A" ? "d" : col === "C" ? "n" : col === "E" ? "b" : "inlineStr",
    );
  for (const [col, v] of Object.entries({
    A: "2026-07-03T00:00:00",
    B: "Customer",
    C: "3060000",
    D: "a11,300,2200|8938565196437,200,12000|",
    E: "1",
  }))
    put(
      S.orders,
      col + "25",
      v,
      col === "A" ? "d" : col === "C" ? "n" : col === "E" ? "b" : "inlineStr",
    );
  approval.reportOnlyCodes = ["a11", "8938565196437"];
  approval.exceptions[S.orders + "!25"] = {
    reference: "Minh/Q7/report-only",
    fingerprint: createHash("sha256")
      .update(
        JSON.stringify([
          "source_decision_v2",
          S.orders,
          25,
          null,
          null,
          Array.from({ length: 5 }, (_, j) => {
            const c = cells.find(
              (c) => c.sheet === S.orders && c.address === String.fromCharCode(65 + j) + "25",
            );
            return { value: c.value, type: c.type };
          }),
          false,
          "2026-07-02T17:00:00.000Z",
        ]),
      )
      .digest("hex"),
  };
  for (const [col, v] of Object.entries({
    A: "1",
    B: negative ? "2026-07-02T00:00:00" : "2026-07-01T00:00:00",
    C: "00123",
    D: "Product",
    E: "cái",
    F: "5",
  }))
    put(S.receipts, col + "4", v, col === "B" ? "d" : col === "F" ? "n" : "inlineStr");
  put(S.orders, "G2", "DOANH THU THEO KHÁCH HÀNG - 2026");
  put(S.orders, "G3", "Khách hàng");
  put(S.orders, "G4", "Customer");
  put(S.orders, "G5", "Tổng cộng");
  for (let m = 1; m <= 12; m++) {
    put(S.orders, String.fromCharCode(71 + m) + "3", "T" + m);
    put(S.orders, String.fromCharCode(71 + m) + "4", m === 7 ? "3060006" : "0", "n");
  }
  put(S.orders, "G35", "Mã sản phẩm");
  for (const [col, v] of Object.entries({ G: "00123", H: "Product", I: "3", J: "6" }))
    put(S.orders, col + "36", v, ["I", "J"].includes(col) ? "n" : "inlineStr");
  for (const [row, key, qty, amount] of [
    [37, "a11", "300", "660000"],
    [38, "8938565196437", "200", "2400000"],
  ])
    for (const [col, v] of Object.entries({ G: key, H: key, I: qty, J: amount }))
      put(S.orders, col + row, v, ["I", "J"].includes(col) ? "n" : "inlineStr");
  for (const [col, v] of Object.entries({ B: "00123", C: "Product", E: "5", F: "3", G: "2" }))
    put(S.stock, col + "4", v, ["E", "F", "G"].includes(col) ? "n" : "inlineStr");
  for (const [col, v] of Object.entries({
    B: reservedCode ?? "R",
    C: "Reset product",
    E: "0",
    F: "0",
    G: "0",
  }))
    put(S.stock, col + "5", v, ["E", "F", "G"].includes(col) ? "n" : "inlineStr");
  approval.customerRows[S.customers + "!2"] = randomUUID();
  approval.customerRows[S.skus + "!1:7"] = approval.customerRows[S.customers + "!2"];
  for (const k of [
    S.skus + "!2",
    S.skus + "!3",
    S.skus + "!2:7",
    S.skus + "!3:7",
    S.orders + "!2",
    S.orders + "!2:4:1",
    S.orders + "!25",
    S.orders + "!25:4:1",
    S.orders + "!25:4:2",
    S.receipts + "!4",
    S.receipts + "!4:6",
  ])
    approval.businessRows[k] = randomUUID();
  const workbook = {
      sha256: "b".repeat(64),
      cells,
      rawParts: new Map(),
      date1904: false,
      externalRelationships: [],
    },
    mapped = mapWorkbook(workbook, approval);
  assert.deepEqual(mapped.issues, []);
  return {
    workbook,
    approval,
    mapped,
    preflight: preflightWorkbook(workbook),
    manifest: {
      datasetId: randomUUID(),
      sourceSha256: workbook.sha256,
      sourceVersion: "v1",
      mappingVersion: "v1",
      importerVersion: "test",
      approvalRef: "approved fixture",
      rows: identityCandidates(mapped).map((r) => ({
        ...r,
        businessId: r.businessId ?? randomUUID(),
      })),
    },
  };
}

for (const scenario of [false, true, "reordered", "reserved-a11", "reserved-8938565196437"])
  test(`publish rollback exposes zero canonical rows and retry commits once using real verified native backup; negative chronology=${scenario}`, async (t) => {
    const negative = scenario === true,
      reservedCode =
        typeof scenario === "string" && scenario.startsWith("reserved-") ? scenario.slice(9) : null;
    const f = await createErpFixture(t),
      i = source({ negative, reservedCode });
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
    if (!negative) {
      const customer = i.mapped.customers[0].businessId;
      await f.pool.execute(
        "INSERT INTO customers(id,code,name,kind,vat_rate,vat_enabled,revision,created_at,updated_at)VALUES(?,?,'Existing Website customer','individual',10,0,2,NOW(3),NOW(3))",
        [customer, `LEGACY-${customer}`],
      );
    }
    const batch = await stageWorkbook(f, f.actor, i),
      reconciliation = await reconcileBatch(f, f.actor, {
        batchId: batch.batchId,
        manifest: i.manifest,
      });
    assert.equal(reconciliation.ok, true);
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
            status: grant === "stock.override" ? 409 : 403,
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
      "3060006.00000000",
    );
    assert.equal(
      await f.scalar("SELECT SUM(vat_amount) FROM sales_order_versions"),
      negative ? "244800.4800000000" : "0.0000000000",
    );
    assert.equal(
      await f.scalar("SELECT SUM(grand_total) FROM sales_order_versions"),
      negative ? "3304806.4800000000" : "3060006.0000000000",
    );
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
      assert.equal(movement.stock_after, "-3.0000");
      assert.equal(movement.source, "import");
      assert.match(movement.reason, /Q7 ending-only/);
    }
    const published = await reconcileBatch(f, f.actor, {
      batchId: batch.batchId,
      manifest: i.manifest,
    });
    assert.equal(published.ok, true);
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
    await t.test("changed replay payload and revoked sessions cannot return results", async () => {
      await assert.rejects(
        publishBatch(f, f.actor, { ...input, expectedMappingVersion: "changed" }),
        { status: 409 },
      );
      await f.pool.execute("UPDATE refresh_token_sessions SET revoked_at=NOW(3)");
      await assert.rejects(publishBatch(f, f.actor, input), { status: 401 });
    });
  });
