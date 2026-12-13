import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { createErpFixture, erpCapability } from "./helpers/erp.mjs";

test("named RBAC locks accept only exact numeric or string success and always release", async () => {
  const { withRbacWrite } = await import("../dist/authorization/transaction.js");
  for (const acquired of [1, "1", 0, "0", null, "01", true])
    for (const fail of [false, true]) {
      let releases = 0,
        returned = 0;
      const c = {
        query: async (sql) => {
          if (sql.includes("RELEASE_LOCK")) {
            releases++;
            return [[{ released: acquired }]];
          }
          return [[{ acquired }]];
        },
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => returned++,
      };
      const call = withRbacWrite(
        { getConnection: async () => c },
        async () => {
          if (fail) throw new Error("work failed");
          return "done";
        },
        { profileAssets: true },
      );
      if ((acquired === 1 || acquired === "1") && !fail) assert.equal(await call, "done");
      else await assert.rejects(call);
      assert.equal(releases, acquired === 1 || acquired === "1" ? 2 : 0);
      assert.equal(returned, 1);
    }
});

test("009 upgrades a fresh identity database using the same frozen asset", async (t) => {
  const f = await createErpFixture(t, { erp: false, content: false });
  await f.migrate();
  assert.equal(
    await f.scalar("SELECT MAX(version) FROM content_schema_migrations WHERE state='complete'"),
    "9",
  );
});

test("009 cannot adopt skipped singleton seeds and readiness rejects missing controls", async (t) => {
  const f = await createErpFixture(t, { erp: false });
  const seed = f.assets[8].steps.findIndex((step) =>
    step.sql.startsWith("INSERT INTO erp_aggregate_generations"),
  );
  const crashing = {
    getConnection: async () => {
      const c = await f.pool.getConnection();
      return {
        query: c.query.bind(c),
        release: () => c.release(),
        execute: async (sql, params) => {
          const value = await c.execute(sql, params);
          if (
            sql.startsWith("UPDATE content_schema_migrations SET completed_steps") &&
            params[2] === 9 &&
            params[0] === seed
          )
            throw new Error("stop before seeds");
          return value;
        },
      };
    },
  };
  await assert.rejects(
    f.schema.migrateContentAssets(crashing, f.assets, erpCapability),
    /stop before seeds/,
  );
  await f.pool.execute("UPDATE content_schema_migrations SET completed_steps=? WHERE version=9", [
    f.assets[8].steps.length,
  ]);
  await assert.rejects(f.migrate({ resumeDirty: true }), /seed|control|generation/i);
  await f.pool.execute("UPDATE content_schema_migrations SET completed_steps=? WHERE version=9", [
    seed,
  ]);
  await f.migrate({ resumeDirty: true });
  await f.pool.query("DELETE FROM erp_job_control");
  assert.equal(
    (await f.schema.contentSchemaStatus(f.pool, resolve("backend/content-migrations"))).state,
    "dirty",
  );
  await f.pool.query("INSERT INTO erp_job_control(id,revision) VALUES(1,0)");
  await f.pool.query("UPDATE erp_aggregate_generations SET state=0 WHERE id=1");
  assert.equal(
    (await f.schema.contentSchemaStatus(f.pool, resolve("backend/content-migrations"))).state,
    "dirty",
  );
  await f.pool.query("UPDATE erp_aggregate_generations SET state=1 WHERE id=1");
  await f.pool.query("DELETE FROM erp_aggregate_control");
  assert.equal(
    (await f.schema.contentSchemaStatus(f.pool, resolve("backend/content-migrations"))).state,
    "dirty",
  );
});

test("dirty009 validates exact seeds at every seed checkpoint before resume and completion", async (t) => {
  const { ERP_009_STEPS } = await import("../dist/content/schema.js");
  for (const checkpoint of [-2, -1, 0].map((offset) => ERP_009_STEPS.length + offset)) {
    const drifts = [
      "UPDATE erp_aggregate_generations SET base_data_revision=42 WHERE id=1",
      "UPDATE erp_aggregate_generations SET certified_data_revision=NULL WHERE id=1",
      "UPDATE erp_aggregate_generations SET activated_at=NULL WHERE id=1",
      "UPDATE erp_aggregate_generations SET state=0 WHERE id=1",
    ];
    if (checkpoint >= ERP_009_STEPS.length - 1)
      drifts.push("UPDATE erp_aggregate_control SET data_revision=42 WHERE id=1");
    if (checkpoint === ERP_009_STEPS.length)
      drifts.push("UPDATE erp_job_control SET revision=42 WHERE id=1");
    for (const [index, drift] of drifts.entries())
      await t.test(`${checkpoint} drift${index}`, async (t) => {
        const f = await createErpFixture(t, { erp: false });
        const crashing = {
          getConnection: async () => {
            const c = await f.pool.getConnection();
            return {
              query: c.query.bind(c),
              release: () => c.release(),
              execute: async (sql, params) => {
                const result = await c.execute(sql, params);
                if (
                  sql.startsWith("UPDATE content_schema_migrations SET completed_steps") &&
                  params[2] === 9 &&
                  params[0] === checkpoint
                )
                  throw new Error("seed checkpoint crash");
                return result;
              },
            };
          },
        };
        await assert.rejects(
          f.schema.migrateContentAssets(crashing, f.assets, erpCapability),
          /seed checkpoint crash/,
        );
        await f.pool.query(drift);
        await assert.rejects(f.migrate({ resumeDirty: true }), /seed|control|generation/i);
        assert.equal(
          await f.scalar("SELECT state FROM content_schema_migrations WHERE version=9"),
          "dirty",
        );
        assert.equal(
          await f.scalar("SELECT completed_steps FROM content_schema_migrations WHERE version=9"),
          String(checkpoint),
        );
      });
    await t.test(`${checkpoint} drift before completion`, async (t) => {
      const f = await createErpFixture(t, { erp: false });
      const drifting = {
        getConnection: async () => {
          const c = await f.pool.getConnection();
          return {
            query: c.query.bind(c),
            release: () => c.release(),
            execute: async (sql, params) => {
              const result = await c.execute(sql, params);
              if (
                sql.startsWith("UPDATE content_schema_migrations SET completed_steps") &&
                params[2] === 9 &&
                params[0] === checkpoint
              )
                await c.query(
                  "UPDATE erp_aggregate_generations SET base_data_revision=42 WHERE id=1",
                );
              return result;
            },
          };
        },
      };
      await assert.rejects(
        f.schema.migrateContentAssets(drifting, f.assets, erpCapability),
        /seed|control|generation/i,
      );
      assert.equal(
        await f.scalar("SELECT state FROM content_schema_migrations WHERE version=9"),
        "dirty",
      );
    });
  }
});

test("completed009 permits legitimate generation activation and later revisions", async (t) => {
  const f = await createErpFixture(t);
  await f.pool.query(
    "UPDATE erp_aggregate_generations SET base_data_revision=42,certified_data_revision=NULL,activated_at=NULL,state=0 WHERE id=1",
  );
  await f.pool.execute(
    "INSERT INTO erp_aggregate_generations(public_id,state,base_data_revision,certified_data_revision,activated_at) VALUES(?,1,42,42,NOW(3))",
    [randomUUID()],
  );
  await f.pool.query(
    "UPDATE erp_aggregate_control SET active_generation_id=2,data_revision=42 WHERE id=1",
  );
  await f.pool.query("UPDATE erp_job_control SET revision=42 WHERE id=1");
  assert.equal(
    (await f.schema.contentSchemaStatus(f.pool, resolve("backend/content-migrations"))).state,
    "complete",
  );
  await f.migrate();
  assert.equal(
    await f.scalar("SELECT active_generation_id FROM erp_aggregate_control WHERE id=1"),
    "2",
  );
});

test("native pooled schema and RBAC locks are free after success and failed work", async (t) => {
  const f = await createErpFixture(t);
  const { withRbacWrite } = await import("../dist/authorization/transaction.js");
  await withRbacWrite(f.pool, async () => {}, { profileAssets: true });
  await assert.rejects(
    withRbacWrite(
      f.pool,
      async () => {
        throw new Error("test failure");
      },
      { profileAssets: true },
    ),
    /test failure/,
  );
  for (const prefix of ["bibi-content-migrate:", "bibi-rbac:", "bibi-profile-assets:"]) {
    assert.equal(
      await f.scalar("SELECT IS_FREE_LOCK(CONCAT(?,LEFT(SHA2(DATABASE(),256),32)))", [prefix]),
      "1",
    );
  }
});

test("receipt allocations bind both roles to the operation actual version pair", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  await f.pool.execute(
    "INSERT INTO stock_receipts(public_id,code,source) VALUES(?,'receipt-pair',0)",
    [randomUUID()],
  );
  for (let revision = 1; revision <= 3; revision++) {
    await f.pool.execute(
      "INSERT INTO receipt_versions(public_id,receipt_id,revision,status,occurred_at,field_provenance,reason) VALUES(?,1,?,0,NOW(3),'{}','fixture')",
      [randomUUID(), revision],
    );
    await f.pool.execute(
      "INSERT INTO receipt_line_versions(public_id,version_id,receipt_id,line_no,sales_item_id,qty,name_snapshot,field_provenance) VALUES(?,?,1,1,1,1,'SKU','{}')",
      [randomUUID(), revision],
    );
  }
  await f.pool.execute(
    "INSERT INTO erp_operations(public_id,actor_identity,client_key,action,target_type,receipt_id,from_receipt_version_id,to_receipt_version_id,payload_hash,reason) VALUES(?,?,'receipt-pair','receipt_confirm',1,1,2,3,REPEAT('a',64),'fixture')",
    [randomUUID(), f.actor.principal.id],
  );
  const movement = randomUUID();
  await f.pool.execute(
    "INSERT INTO stock_movements(id,product_name,delta,stock_before,stock_after,reason,source,created_at,sales_item_id,receipt_id,operation_id,event_key,occurred_at,posted_at) VALUES(?,'SKU',1,10,11,'receipt','receipt',NOW(3),1,1,1,'receipt-pair',NOW(3),NOW(3))",
    [movement],
  );
  const sql =
    "INSERT INTO receipt_movement_allocations(movement_id,receipt_line_version_id,version_id,receipt_id,sales_item_id,operation_id,version_role,allocated_delta) VALUES(?,?,?,1,1,1,?,1)";
  for (const role of [0, 1]) await assert.rejects(f.pool.execute(sql, [movement, 1, 1, role]));
  await assert.rejects(f.pool.execute(sql, [movement, 2, 2, 1]));
  await f.pool.execute(sql, [movement, 3, 3, 1]);
});

test("adjustment allocations bind SKU document line operation and actual version roles", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  await f.pool.execute(
    "INSERT INTO sales_items(public_id,name,name_search,default_price) VALUES(?,'Other','other',1)",
    [randomUUID()],
  );
  for (let id = 1; id <= 2; id++)
    await f.pool.execute("INSERT INTO stock_adjustments(public_id,code,source) VALUES(?,?,0)", [
      randomUUID(),
      `adj-${id}`,
    ]);
  for (let id = 1; id <= 4; id++) {
    const document = id === 4 ? 2 : 1;
    await f.pool.execute(
      "INSERT INTO adjustment_versions(public_id,adjustment_id,revision,status,direction,occurred_at,field_provenance,reason) VALUES(?,?,?,0,0,NOW(3),'{}','fixture')",
      [randomUUID(), document, id === 4 ? 1 : id],
    );
    await f.pool.execute(
      "INSERT INTO adjustment_line_versions(public_id,version_id,adjustment_id,line_no,sales_item_id,qty,name_snapshot,field_provenance) VALUES(?,?,?,1,1,1,'SKU','{}')",
      [randomUUID(), id, document],
    );
  }
  await f.pool.execute(
    "INSERT INTO adjustment_line_versions(public_id,version_id,adjustment_id,line_no,sales_item_id,qty,name_snapshot,field_provenance) VALUES(?,3,1,2,2,1,'Other','{}')",
    [randomUUID()],
  );
  for (const [document, from, to] of [
    [1, 2, 3],
    [2, 4, 4],
  ])
    await f.pool.execute(
      "INSERT INTO erp_operations(public_id,actor_identity,client_key,action,target_type,adjustment_id,from_adjustment_version_id,to_adjustment_version_id,payload_hash,reason) VALUES(?,?,?,'adjustment_confirm',2,?,?,?,REPEAT('a',64),'fixture')",
      [randomUUID(), f.actor.principal.id, `adj-${document}`, document, from, to],
    );
  const movement = randomUUID();
  await f.pool.execute(
    "INSERT INTO stock_movements(id,product_name,delta,stock_before,stock_after,reason,source,created_at,sales_item_id,adjustment_id,operation_id,event_key,occurred_at,posted_at) VALUES(?,'SKU',-1,10,9,'adjustment','adjust',NOW(3),1,1,1,'adj-event',NOW(3),NOW(3))",
    [movement],
  );
  const insert = (line, version, document = 1, sku = 1, operation = 1, role = 1, delta = -1) =>
    f.pool.execute(
      "INSERT INTO adjustment_movement_allocations(movement_id,adjustment_line_version_id,version_id,adjustment_id,sales_item_id,operation_id,version_role,allocated_delta) VALUES(?,?,?,?,?,?,?,?)",
      [movement, line, version, document, sku, operation, role, delta],
    );
  for (const args of [
    [1, 1],
    [3, 3, 1, 1, 1, 0],
    [4, 4, 2],
    [4, 4, 1],
    [3, 3, 2],
    [5, 3, 1, 2],
    [5, 3],
    [3, 3, 1, 1, 2],
    [1, 3],
    [3, 3, 1, 1, 1, 1, 0],
  ])
    await assert.rejects(insert(...args));
  await insert(2, 2, 1, 1, 1, 0, 1);
  await insert(3, 3);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM adjustment_movement_allocations"), "2");
});

test("schema9 customer import preview and commit preserve legacy Website VAT", async (t) => {
  const f = await createErpFixture(t);
  const { createContentService } = await import("../dist/content/service.js");
  const service = createContentService(f.pool, f.clock);
  const rows = [
    { row: 2, action: "create", fields: { name: "VAT five", kind: "individual", vatRate: 5 } },
    { row: 3, action: "skip", fields: { name: "Skipped five", kind: "individual", vatRate: 5 } },
    { row: 4, action: "create", fields: { name: "VAT ten", kind: "individual", vatRate: 10 } },
  ];
  const preview = await service.importCustomers({ dryRun: true, rows }, f.actor);
  for (const row of preview.rows) assert.deepEqual(row.errors, []);
  assert.equal((await service.importCustomers({ dryRun: false, rows }, f.actor)).created, 2);
});

test("legacy Website VAT5 and10 survive009 migration and remain independent of ERP VAT", async (t) => {
  const f = await createErpFixture(t, { erp: false });
  const { createContentService } = await import("../dist/content/service.js");
  const service = createContentService(f.pool, f.clock);
  for (const erp of [false, true]) {
    if (erp) await f.migrate();
    for (const vatRate of [5, 10]) {
      const created = await service.createCustomer(
        { name: `VAT ${erp} ${vatRate}`, kind: "individual", vatRate },
        f.actor,
      );
      assert.equal(created.vatRate, vatRate);
      if (erp) await f.pool.execute("UPDATE customers SET vat_enabled=1 WHERE id=?", [created.id]);
      const updated = await service.updateCustomer(
        created.id,
        { vatRate: vatRate === 5 ? 10 : 5 },
        created.revision,
        f.actor,
      );
      assert.equal(updated.vatRate, vatRate === 5 ? 10 : 5);
      if (erp)
        assert.equal(
          await f.scalar("SELECT vat_enabled FROM customers WHERE id=?", [created.id]),
          "1",
        );
    }
  }
});

test("009 preserves website data and enforces ERP ownership numeric and price constraints", async (t) => {
  const f = await createErpFixture(t, { erp: false });
  const before = await f.rows("SELECT * FROM products ORDER BY id");
  await f.pool.execute(
    "INSERT INTO customers(id,name,kind,vat_rate,created_at,updated_at) VALUES(?,'Legacy VAT off','individual',0,NOW(3),NOW(3))",
    [randomUUID()],
  );
  await f.pool.execute(
    "INSERT INTO customers(id,name,kind,vat_rate,created_at,updated_at) VALUES(?,'Legacy VAT on','company',8,NOW(3),NOW(3))",
    [randomUUID()],
  );
  const customers = await f.rows("SELECT * FROM customers ORDER BY id");
  await f.pool.execute(
    "INSERT INTO stock_movements(id,product_id,product_name,delta,stock_before,stock_after,reason,source,created_at) VALUES(?,?,'original snapshot',2,0,2,'legacy','manual',NOW(3))",
    [randomUUID(), before[0].id],
  );
  const legacyMovements =
    "SELECT id,product_id,product_name,CAST(delta AS DECIMAL(38,4)) delta,CAST(stock_before AS DECIMAL(38,4)) stock_before,CAST(stock_after AS DECIMAL(38,4)) stock_after,reason,source,actor_id,actor_name,created_at FROM stock_movements ORDER BY id";
  const movements = await f.rows(legacyMovements);
  await f.migrate();
  assert.deepEqual(await f.rows(legacyMovements), movements);
  assert.deepEqual(
    (await f.rows("SELECT * FROM customers ORDER BY id")).map(
      ({ code, code_provenance, vat_enabled, deleted_at, deleted_by, ...row }) => row,
    ),
    customers,
  );
  const after = await f.rows("SELECT * FROM products ORDER BY id");
  assert.deepEqual(
    after.map(({ sales_item_id, ...row }) => row),
    before,
  );
  for (const customer of customers) {
    const [row] = await f.rows("SELECT code,vat_enabled FROM customers WHERE id=?", [customer.id]);
    assert.equal(row.code, `LEGACY-${customer.id}`);
    assert.equal(row.vat_enabled, customer.vat_rate === "8.00" ? 1 : 0);
  }
  await f.seed("masters");
  const column = async (table, name) =>
    (
      await f.rows(
        "SELECT COLUMN_TYPE type,IS_NULLABLE nullable FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name=? AND column_name=?",
        [table, name],
      )
    )[0];
  assert.equal((await column("customers", "id")).type, "varchar(36)");
  assert.match((await column("sales_items", "id")).type, /^bigint(?:\(\d+\))? unsigned$/);
  assert.equal((await column("sales_items", "default_price")).nullable, "NO");
  for (const price of ["0", "-1", null])
    await assert.rejects(
      f.pool.execute(
        "INSERT INTO sales_items(public_id,name,name_search,default_price) VALUES(?,'invalid','invalid',?)",
        [randomUUID(), price],
      ),
    );
  await f.pool.execute(
    "INSERT INTO sales_items(id,public_id,name,name_search,default_price) VALUES('9007199254740993',?,'large','large','1.2345')",
    [randomUUID()],
  );
  const [big] = await f.rows(
    "SELECT id,default_price FROM sales_items WHERE id='9007199254740993'",
  );
  assert.equal(big.id, "9007199254740993");
  assert.equal(big.default_price, "1.2345");
  const movement =
    "INSERT INTO stock_movements(id,product_id,product_name,delta,stock_before,stock_after,reason,source,created_at) VALUES(?,?,'snapshot',?,0,?,'test','manual',NOW(3))";
  await f.pool.execute(movement, [randomUUID(), before[0].id, 1, 1]);
  await assert.rejects(f.pool.execute(movement, [randomUUID(), null, 1, 1]));
  await assert.rejects(f.pool.execute(movement, [randomUUID(), before[0].id, "1.5", "1.5"]));
  await assert.rejects(
    f.pool.execute(movement, [randomUUID(), before[0].id, "2147483648", "2147483648"]),
  );
  await assert.rejects(f.pool.query("UPDATE stock_movements SET sales_item_id=1"));
  await assert.rejects(f.pool.query("UPDATE stock_movements SET source='sale'"));
  await assert.rejects(f.pool.execute("DELETE FROM products WHERE id=?", [before[0].id]));
  assert.equal(
    (await f.schema.contentSchemaStatus(f.pool, resolve("backend/content-migrations"))).state,
    "complete",
  );
  await assert.rejects((await import("../dist/content/capability.js")).assertErpReady(f.pool), {
    code: "ERP_NOT_READY",
  });
});

test("009 freezes every statement and all generation and import/export foundations", async (t) => {
  const f = await createErpFixture(t);
  const sql = await readFile(resolve("backend/content-migrations/009_erp_foundation.sql"), "utf8");
  const statements = sql
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  assert.equal(createHash("sha256").update(sql).digest("hex"), f.schema.ERP_009_SHA256);
  assert.equal(statements.length, f.schema.ERP_009_STEPS.length);
  const tables = await f.counts();
  for (const name of [
    "sales_items",
    "customer_prices",
    "price_cells",
    "customer_price_versions",
    "sales_orders",
    "sales_order_versions",
    "sales_line_versions",
    "stock_receipts",
    "receipt_versions",
    "receipt_line_versions",
    "stock_adjustments",
    "adjustment_versions",
    "adjustment_line_versions",
    "erp_master_versions",
    "erp_operations",
    "erp_sequences",
    "import_batches",
    "import_rows",
    "legacy_mappings",
    "reconciliation_runs",
    "reconciliation_exceptions",
    "erp_order_current",
    "erp_receipt_current",
    "erp_stock_balances",
    "erp_customer_month",
    "erp_product_month",
    "erp_report_keys",
    "erp_aggregate_control",
    "erp_aggregate_generations",
    "erp_rebuild_runs",
    "erp_rebuild_rows",
    "erp_jobs",
    "erp_job_control",
    "erp_backup_receipts",
    "erp_publications",
    "erp_publication_entities",
    "export_order_refs",
    "sale_movement_allocations",
    "receipt_movement_allocations",
    "adjustment_movement_allocations",
  ])
    assert.ok(name in tables, name);
  assert.equal(
    await f.scalar("SELECT active_generation_id FROM erp_aggregate_control WHERE id=1"),
    "1",
  );
  await f.seed("masters");
  await f.pool.execute(
    "INSERT INTO erp_aggregate_generations(public_id,state,base_data_revision) VALUES(?,0,0)",
    [randomUUID()],
  );
  const generation = await f.scalar("SELECT MAX(id) FROM erp_aggregate_generations");
  await f.pool.execute(
    "INSERT INTO erp_stock_balances(generation_id,sales_item_id,on_hand,data_revision) VALUES(?,1,99,0)",
    [generation],
  );
  assert.equal(
    await f.scalar(
      "SELECT b.on_hand FROM erp_stock_balances b JOIN erp_aggregate_control c ON c.active_generation_id=b.generation_id WHERE b.sales_item_id=1",
    ),
    "10.0000",
  );
  const c = await f.pool.getConnection();
  try {
    await c.beginTransaction();
    await c.execute("UPDATE erp_aggregate_generations SET state=1 WHERE id=?", [generation]);
    await c.execute("UPDATE erp_aggregate_control SET active_generation_id=? WHERE id=1", [
      generation,
    ]);
    assert.equal(
      await f.scalar("SELECT active_generation_id FROM erp_aggregate_control WHERE id=1"),
      "1",
    );
    await c.commit();
  } finally {
    c.release();
  }
  assert.equal(
    await f.scalar(
      "SELECT b.on_hand FROM erp_stock_balances b JOIN erp_aggregate_control c ON c.active_generation_id=b.generation_id WHERE b.sales_item_id=1",
    ),
    "99.0000",
  );
  await f.pool.query(
    "INSERT INTO erp_sequences(document_type,period,next_value) VALUES(0,'202612',10001)",
  );
  assert.equal(
    await f.scalar("SELECT next_value FROM erp_sequences WHERE document_type=0"),
    "10001",
  );
});

test("009 orphan precheck blocks before DDL and real future CREATE targets block R0", async (t) => {
  const f = await createErpFixture(t, { erp: false });
  await f.pool.execute(
    "INSERT INTO stock_movements(id,product_id,product_name,delta,stock_before,stock_after,reason,source,created_at) VALUES(?,'missing','orphan',1,0,1,'test','manual',NOW(3))",
    [randomUUID()],
  );
  const before = await f.counts();
  await assert.rejects(f.migrate(), /orphan/i);
  assert.deepEqual(await f.counts(), before);
  await f.pool.query("DELETE FROM stock_movements");
  await f.pool.query(f.assets[8].steps[0].sql);
  assert.equal(
    (await f.schema.contentSchemaStatus(f.pool, resolve("backend/content-migrations"))).state,
    "dirty",
  );
  await assert.rejects(
    f.schema.migrateContent(f.pool, resolve("backend/content-migrations")),
    /Unrecorded/,
  );
});

test("R0 customer create update and import remain compatible with schema009", async (t) => {
  const f = await createErpFixture(t);
  const { createContentService } = await import("../dist/content/service.js");
  const service = createContentService(f.pool, f.clock);
  const customer = await service.createCustomer(
    { name: "New legacy", kind: "individual", vatRate: 0 },
    f.actor,
  );
  const [stored] = await f.rows("SELECT code,vat_enabled FROM customers WHERE id=?", [customer.id]);
  assert.equal(stored.code, `LEGACY-${customer.id}`);
  assert.equal(stored.vat_enabled, 0);
  await service.updateCustomer(customer.id, { vatRate: 8 }, customer.revision, f.actor);
  assert.equal(await f.scalar("SELECT vat_enabled FROM customers WHERE id=?", [customer.id]), "0");
  const imported = await service.importCustomers(
    {
      dryRun: false,
      rows: [
        {
          row: 2,
          action: "create",
          fields: { name: "Imported legacy", kind: "company", vatRate: 0 },
        },
      ],
    },
    f.actor,
  );
  assert.equal(imported.created, 1);
  assert.equal(
    await f.scalar("SELECT COUNT(*) FROM customers WHERE code IS NULL OR vat_enabled NOT IN (0,1)"),
    "0",
  );
  assert.equal(
    (await service.createCustomer({ name: "Legacy VAT", kind: "individual", vatRate: 5 }, f.actor))
      .vatRate,
    5,
  );
  await service.deleteCustomer(customer.id, customer.revision + 1, f.actor);
});

test("009 resumes after each DDL statement and refuses drift", async (t) => {
  const { ERP_009_STEPS } = await import("../dist/content/schema.js");
  assert.ok(ERP_009_STEPS?.length);
  for (let stop = 1; stop <= ERP_009_STEPS.length; stop++)
    await t.test(String(stop), async (t) => {
      const f = await createErpFixture(t, { erp: false });
      const crashing = {
        getConnection: async () => {
          const c = await f.pool.getConnection();
          return {
            query: c.query.bind(c),
            release: () => c.release(),
            execute: async (sql, params) => {
              const result = await c.execute(sql, params);
              if (
                sql.startsWith("UPDATE content_schema_migrations SET completed_steps") &&
                params[2] === 9 &&
                params[0] === stop
              )
                throw new Error("checkpoint crash");
              return result;
            },
          };
        },
      };
      await assert.rejects(
        f.schema.migrateContentAssets(crashing, f.assets, erpCapability),
        /checkpoint crash/,
      );
      await assert.rejects(f.migrate(), /Dirty/);
      const target = ERP_009_STEPS[stop - 1].target;
      await f.pool.query(`ALTER TABLE \`${target}\` ADD COLUMN unexpected_drift INT NULL`);
      await assert.rejects(f.migrate({ resumeDirty: true }), /drift/);
      await f.pool.query(`ALTER TABLE \`${target}\` DROP COLUMN unexpected_drift`);
      await f.migrate({ resumeDirty: true });
      assert.equal(
        await f.scalar("SELECT completed_steps FROM content_schema_migrations WHERE version=9"),
        String(ERP_009_STEPS.length),
      );
      assert.equal(
        (await f.schema.contentSchemaStatus(f.pool, resolve("backend/content-migrations"))).state,
        "complete",
      );
    });
});

test("009 typed sale allocations reject wrong SKU document and receipt type atomically", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  await f.pool.execute(
    "INSERT INTO sales_orders(public_id,code,customer_id,source) VALUES(?,'PGH-202612-10001',?,0)",
    [randomUUID(), f.ids.customer],
  );
  const order = await f.scalar("SELECT MAX(id) FROM sales_orders");
  await f.pool.execute(
    "INSERT INTO erp_operations(public_id,actor_identity,client_key,action,target_type,order_id,payload_hash,reason) VALUES(?,?,'confirm-one','confirm',0,?,REPEAT('a',64),'fixture')",
    [randomUUID(), f.actor.principal.id, order],
  );
  const operation = await f.scalar("SELECT MAX(id) FROM erp_operations");
  await assert.rejects(f.pool.query("UPDATE erp_operations SET from_receipt_version_id=999"));
  await f.pool.execute(
    "INSERT INTO stock_adjustments(public_id,code,source) VALUES(?,'wrong-operation',0)",
    [randomUUID()],
  );
  await assert.rejects(
    f.pool.execute(
      "INSERT INTO stock_movements(id,product_name,delta,stock_before,stock_after,reason,source,created_at,sales_item_id,adjustment_id,operation_id,event_key,occurred_at,posted_at) VALUES(?,'SKU',1,0,1,'adjust','adjust',NOW(3),1,1,?,'wrong-adjust',NOW(3),NOW(3))",
      [randomUUID(), operation],
    ),
  );
  await f.pool.execute(
    "INSERT INTO sales_order_versions(public_id,order_id,revision,status,visible,customer_id,occurred_at,customer_snapshot,vat_enabled,line_subtotal,customer_subtotal,discrepancy,vat_amount,grand_total,calc_mode,field_provenance,calculation_version,reason) VALUES(?,?,1,0,1,?,NOW(3),'{}',1,19,19,0,1.52,20.52,0,'{}','exact_v1','fixture')",
    [randomUUID(), order, f.ids.customer],
  );
  const version = await f.scalar("SELECT MAX(id) FROM sales_order_versions");
  await f.pool.execute(
    "INSERT INTO sales_line_versions(public_id,order_version_id,order_id,line_no,sales_item_id,report_key_id,stock_policy,qty,unit_price,line_total,name_snapshot,field_provenance,price_source) VALUES(?,?,?,1,1,1,0,1,19,19,'SKU','{}',0)",
    [randomUUID(), version, order],
  );
  const line = await f.scalar("SELECT MAX(id) FROM sales_line_versions");
  const [original] = await f.rows("SELECT * FROM sales_order_versions WHERE id=?", [version]);
  const { id: _id, public_id: _public, revision: _revision, ...snapshot } = original;
  for (const key of ["customer_snapshot", "field_provenance", "company_header"])
    if (snapshot[key] && typeof snapshot[key] === "object")
      snapshot[key] = JSON.stringify(snapshot[key]);
  await f.pool.query("INSERT INTO sales_order_versions SET ?", {
    ...snapshot,
    public_id: randomUUID(),
    revision: 2,
  });
  const v2 = await f.scalar("SELECT MAX(id) FROM sales_order_versions");
  await f.pool.query("INSERT INTO sales_order_versions SET ?", {
    ...snapshot,
    public_id: randomUUID(),
    revision: 3,
  });
  const v3 = await f.scalar("SELECT MAX(id) FROM sales_order_versions");
  await f.pool.execute(
    "UPDATE erp_operations SET from_order_version_id=?,to_order_version_id=? WHERE id=?",
    [v2, v3, operation],
  );
  const c = await f.pool.getConnection();
  try {
    await c.beginTransaction();
    const movement = randomUUID();
    await c.execute(
      "INSERT INTO stock_movements(id,product_name,delta,stock_before,stock_after,reason,source,created_at,sales_item_id,order_id,operation_id,event_key,occurred_at,posted_at) VALUES(?,'SKU',-1,10,9,'sale','sale',NOW(3),1,?,?,'sale-one',NOW(3),NOW(3))",
      [movement, order, operation],
    );
    await assert.rejects(
      c.execute("UPDATE stock_movements SET source='import',import_subtype=NULL WHERE id=?", [
        movement,
      ]),
    );
    await assert.rejects(
      c.execute("UPDATE stock_movements SET source='import',import_subtype=99 WHERE id=?", [
        movement,
      ]),
    );
    await c.execute("UPDATE stock_movements SET source='import',import_subtype=0 WHERE id=?", [
      movement,
    ]);
    const allocate =
      "INSERT INTO sale_movement_allocations(movement_id,sales_line_version_id,version_id,order_id,sales_item_id,operation_id,version_role,allocated_delta) VALUES(?,?,?,?,?,?,1,-1)";
    await assert.rejects(c.execute(allocate, [movement, line, version, order, "999", operation]));
    await assert.rejects(c.execute(allocate, [movement, line, version, "999", "1", operation]));
    await assert.rejects(
      c.execute(
        "INSERT INTO receipt_movement_allocations(movement_id,receipt_line_version_id,version_id,receipt_id,sales_item_id,operation_id,version_role,allocated_delta) VALUES(?,1,1,1,1,?,1,-1)",
        [movement, operation],
      ),
    );
    await assert.rejects(c.execute(allocate, [movement, line, version, order, "1", operation]));
    await c.execute("UPDATE erp_operations SET to_order_version_id=? WHERE id=?", [
      version,
      operation,
    ]);
    await c.execute(allocate, [movement, line, version, order, "1", operation]);
    const [[sum]] = await c.query(
      "SELECT SUM(allocated_delta) n FROM sale_movement_allocations WHERE movement_id=?",
      [movement],
    );
    assert.equal(sum.n, "-1.0000");
    await c.rollback();
  } finally {
    c.release();
  }
  assert.equal(await f.scalar("SELECT COUNT(*) FROM stock_movements"), "0");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM sale_movement_allocations"), "0");
  await assert.rejects(f.pool.query("UPDATE sales_orders SET current_version_id=999"));
});

test("009 permits empty drafts approved zero receipt evidence and explicit adjustment direction", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  await f.pool.execute(
    "INSERT INTO stock_receipts(public_id,code,source) VALUES(?,'receipt-evidence',1)",
    [randomUUID()],
  );
  await f.pool.execute(
    "INSERT INTO receipt_versions(public_id,receipt_id,revision,status,occurred_at,non_posting,approval_ref,field_provenance,reason) VALUES(?,1,1,0,NOW(3),1,'accepted-excel','{}','evidence')",
    [randomUUID()],
  );
  await f.pool.execute(
    "INSERT INTO receipt_line_versions(public_id,version_id,receipt_id,line_no,sales_item_id,qty,non_posting,approval_ref,name_snapshot,field_provenance) VALUES(?,1,1,1,1,0,1,'accepted-excel','zero receipt','{}')",
    [randomUUID()],
  );
  await assert.rejects(f.pool.query("UPDATE receipt_line_versions SET non_posting=0"));
  await f.pool.execute(
    "INSERT INTO stock_adjustments(public_id,code,source) VALUES(?,'adjust-draft',0)",
    [randomUUID()],
  );
  await assert.rejects(
    f.pool.execute(
      "INSERT INTO adjustment_versions(public_id,adjustment_id,revision,status,occurred_at,field_provenance,reason) VALUES(?,1,1,0,NOW(3),'{}','test')",
      [randomUUID()],
    ),
  );
  await f.pool.execute(
    "INSERT INTO adjustment_versions(public_id,adjustment_id,revision,status,direction,occurred_at,field_provenance,reason) VALUES(?,1,1,0,0,NOW(3),'{}','test')",
    [randomUUID()],
  );
  assert.equal(await f.scalar("SELECT COUNT(*) FROM adjustment_line_versions"), "0");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM stock_movements"), "0");
});

test("009 refuses an uncheckpointed DDL instead of adopting it on resume", async (t) => {
  const f = await createErpFixture(t, { erp: false });
  const crashing = {
    getConnection: async () => {
      const c = await f.pool.getConnection();
      return {
        execute: c.execute.bind(c),
        release: () => c.release(),
        query: async (...args) => {
          const result = await c.query(...args);
          if (args[0] === f.assets[8].steps[0].sql) throw new Error("DDL crash");
          return result;
        },
      };
    },
  };
  await assert.rejects(
    f.schema.migrateContentAssets(crashing, f.assets, erpCapability),
    /DDL crash/,
  );
  assert.equal(
    await f.scalar("SELECT completed_steps FROM content_schema_migrations WHERE version=9"),
    "0",
  );
  await assert.rejects(f.migrate({ resumeDirty: true }), /Unrecorded/);
});

test("009 provides the declared hot query index order and exact decimal bounds", async (t) => {
  const f = await createErpFixture(t);
  const indexes = await f.rows(
    "SELECT TABLE_NAME table_name,INDEX_NAME index_name,GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) columns_list FROM information_schema.statistics WHERE table_schema=DATABASE() GROUP BY TABLE_NAME,INDEX_NAME",
  );
  const actual = Object.fromEntries(
    indexes.map((row) => [`${row.table_name}.${row.index_name}`, row.columns_list]),
  );
  for (const [key, columns] of Object.entries({
    "sales_items.uq_si_barcode": "barcode",
    "sales_items.ix_si_search": "active,name_search,id",
    "customer_prices.PRIMARY": "customer_id,sales_item_id",
    "customer_prices.ix_cp_sku": "sales_item_id,customer_id",
    "erp_order_current.ix_oc_time": "occurred_at,order_id",
    "erp_order_current.ix_oc_state": "status,visible,occurred_at,order_id",
    "erp_order_current.ix_oc_visible": "visible,occurred_at,order_id",
    "erp_order_current.ix_oc_customer": "customer_id,occurred_at,order_id",
    "erp_order_current.ix_oc_customer_visible": "customer_id,visible,occurred_at,order_id",
    "erp_customer_month.ix_cm_month":
      "generation_id,month_start,customer_id,customer_subtotal,order_count",
    "erp_product_month.ix_pm_month": "generation_id,month_start,report_key_id,line_subtotal,qty",
    "erp_stock_balances.PRIMARY": "generation_id,sales_item_id",
    "stock_movements.ix_sm_sku_post": "sales_item_id,posted_at,id",
    "erp_receipt_current.ix_rc_time": "occurred_at,receipt_id",
    "erp_receipt_current.ix_rc_state": "status,occurred_at,receipt_id",
    "receipt_line_versions.ix_rl_sku": "sales_item_id,version_id,line_no",
    "export_order_refs.PRIMARY": "job_id,occurred_at,order_id",
    "export_order_refs.uq_export_order": "job_id,order_id",
  }))
    assert.equal(actual[key], columns, key);
  await assert.rejects(
    f.pool.execute(
      "INSERT INTO sales_items(public_id,name,name_search,default_price) VALUES(?,'overflow','overflow','100000000000000.0000')",
      [randomUUID()],
    ),
  );
  await f.pool.execute(
    "INSERT INTO sales_items(public_id,barcode,name,name_search,default_price) VALUES(?,'Ab','one','one',1)",
    [randomUUID()],
  );
  await f.pool.execute(
    "INSERT INTO sales_items(public_id,barcode,name,name_search,default_price) VALUES(?,'ab','two','two',1)",
    [randomUUID()],
  );
  await assert.rejects(
    f.pool.execute(
      "INSERT INTO sales_items(public_id,barcode,name,name_search,default_price) VALUES(?,'Ab','duplicate','duplicate',1)",
      [randomUUID()],
    ),
  );
});
