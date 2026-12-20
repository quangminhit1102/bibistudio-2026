import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createErpFixture } from "./helpers/erp.mjs";
import { createContentService } from "../dist/content/service.js";

test("website cannot enumerate ERP through counts import or direct reads", async (t) => {
  const f = await createErpFixture(t, { erp: false });
  const s = createContentService(f.pool, f.clock);
  const legacy = await s.createCustomer(
    { name: "Website", kind: "individual", vatRate: 0 },
    f.actor,
  );
  const fields = { name: "ERP customer", kind: "individual", vatRate: 0 };
  const preview = (targetId) =>
    s.importCustomers(
      {
        dryRun: true,
        rows: [
          {
            row: 1,
            fields,
            ...(targetId ? { action: "update", targetId, revision: 1 } : { action: "create" }),
          },
        ],
      },
      f.actor,
    );
  const assertWebsite = async () => {
    const page = await s.listCustomers({ sort: "name", pageSize: 1 }, f.actor);
    assert.deepEqual(
      page.items.map((row) => row.id),
      [legacy.id],
    );
    assert.equal(page.total, 1);
    assert.equal((await s.listCustomers({ search: "ERP" }, f.actor)).total, 0);
    assert.equal((await s.getCustomer(legacy.id, f.actor)).id, legacy.id);
    assert.deepEqual((await preview()).rows[0].matches, []);
  };
  await assertWebsite();
  await f.migrate();
  await f.seed("masters");
  const absent = await preview(randomUUID());
  for (const source of ["erp_native", "excel_import"]) {
    await f.pool.execute("UPDATE customers SET code_provenance=? WHERE id=?", [
      source,
      f.ids.customer,
    ]);
    await assertWebsite();
    await assert.rejects(s.getCustomer(f.ids.customer, f.actor), { status: 404 });
    assert.deepEqual(await preview(f.ids.customer), absent);
    await assert.rejects(s.updateCustomer(f.ids.customer, { active: false }, 1, f.actor), {
      status: 404,
    });
    await assert.rejects(s.deleteCustomer(f.ids.customer, 1, f.actor), { status: 404 });
  }
});

for (const action of ["edit", "archive"])
  test(`mixed-case imported customer UUID cannot bypass managed ${action}`, async (t) => {
    const f = await createErpFixture(t);
    f.ids.customer = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    await f.seed("masters");
    const s = createContentService(f.pool, f.clock),
      id = f.ids.customer.toUpperCase();
    await f.pool.execute("UPDATE customers SET code_provenance='excel_import' WHERE id=?", [id]);
    if (action === "edit") {
      await assert.rejects(s.updateCustomer(id, { notes: "must not change" }, 1, f.actor), {
        status: 404,
      });
      await assert.rejects(
        s.importCustomers(
          {
            dryRun: false,
            rows: [
              {
                row: 1,
                action: "update",
                targetId: id,
                revision: 1,
                fields: { notes: "must not change" },
              },
            ],
          },
          f.actor,
        ),
        { status: 400 },
      );
      assert.equal(await f.scalar("SELECT revision FROM customers WHERE id=?", [id]), "1");
    } else {
      await assert.rejects(s.deleteCustomer(id, 1, f.actor), { status: 404 });
      assert.equal(await f.scalar("SELECT COUNT(*) FROM customers WHERE id=?", [id]), "1");
      assert.equal(await f.scalar("SELECT active FROM customers WHERE id=?", [id]), "1");
    }
  });
test("legacy customer import prefetches managed targets once for validation and writes", async (t) => {
  const f = await createErpFixture(t),
    s = createContentService(f.pool, f.clock),
    customers = [];
  for (const name of ["Batch A", "Batch B"])
    customers.push(await s.createCustomer({ name, kind: "individual", vatRate: 0 }, f.actor));
  const get = f.pool.getConnection.bind(f.pool);
  let reads = 0;
  f.pool.getConnection = async () => {
    const c = await get(),
      execute = c.execute.bind(c),
      release = c.release.bind(c);
    c.execute = async (sql, ...args) => {
      if (sql.includes("legacy_mappings") && sql.includes("SELECT")) reads++;
      return execute(sql, ...args);
    };
    c.release = () => {
      c.execute = execute;
      c.release = release;
      release();
    };
    return c;
  };
  let result;
  try {
    result = await s.importCustomers(
      {
        dryRun: false,
        rows: customers.map((c, i) => ({
          row: i + 1,
          action: "update",
          targetId: c.id,
          revision: 1,
          fields: { name: c.name, notes: "Imported notes" },
        })),
      },
      f.actor,
    );
  } finally {
    f.pool.getConnection = get;
  }
  assert.equal(result.updated, 2);
  assert.equal(reads, 1);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM customers WHERE notes='Imported notes'"), "2");
});
test("imported provenance protects a customer without dependent ERP rows", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const s = createContentService(f.pool, f.clock),
    id = f.ids.customer;
  await f.pool.execute("UPDATE customers SET code_provenance='excel_import' WHERE id=?", [id]);
  await assert.rejects(s.updateCustomer(id, { vatRate: 0 }, 1, f.actor), { status: 404 });
  await assert.rejects(
    s.importCustomers(
      {
        dryRun: false,
        rows: [
          { row: 1, action: "update", targetId: id, revision: 1, fields: { name: "ERP customer" } },
        ],
      },
      f.actor,
    ),
    { status: 400 },
  );
  await assert.rejects(s.deleteCustomer(id, 1, f.actor), { status: 404 });
  assert.equal(await f.scalar("SELECT COUNT(*) FROM customers WHERE id=?", [id]), "1");
  assert.equal(await f.scalar("SELECT active FROM customers WHERE id=?", [id]), "1");
});
test("a revision change during archival is a conflict, not a successful no-op", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters", "legacy_internal");
  await f.pool.execute(
    "INSERT INTO price_cells(customer_id,sales_item_id,generation)VALUES(?,?,1)",
    [f.ids.customer, f.ids.sku],
  );
  const getConnection = f.pool.getConnection.bind(f.pool);
  let raced = false;
  f.pool.getConnection = async () => {
    const c = await getConnection(),
      execute = c.execute.bind(c),
      release = c.release.bind(c);
    c.execute = async (sql, ...args) => {
      if (typeof sql === "string" && sql.startsWith("UPDATE customers SET active=0,deleted_at=")) {
        raced = true;
        await f.pool.execute("UPDATE customers SET revision=revision+1 WHERE id=?", [
          f.ids.customer,
        ]);
      }
      return execute(sql, ...args);
    };
    c.release = () => {
      c.execute = execute;
      c.release = release;
      release();
    };
    return c;
  };
  try {
    const s = createContentService(f.pool, f.clock);
    await assert.rejects(s.deleteCustomer(f.ids.customer, 1, f.actor), { status: 409 });
  } finally {
    f.pool.getConnection = getConnection;
  }
  assert.equal(raced, true);
  assert.equal(await f.scalar("SELECT active FROM customers WHERE id=?", [f.ids.customer]), "1");
  assert.equal(await f.scalar("SELECT revision FROM customers WHERE id=?", [f.ids.customer]), "2");
});
test("legacy customer create/import keep distinct internal codes and independent Website VAT", async (t) => {
  const f = await createErpFixture(t),
    s = createContentService(f.pool, f.clock);
  const a = await s.createCustomer({ name: "A", kind: "individual", vatRate: 8 }, f.actor);
  assert.equal(await f.scalar("SELECT vat_enabled FROM customers WHERE id=?", [a.id]), "0");
  const b = await s.createCustomer({ name: "B", kind: "individual", vatRate: 10 }, f.actor);
  assert.equal(b.vatRate, 10);
  const result = await s.importCustomers(
    {
      dryRun: false,
      rows: [{ row: 1, action: "create", fields: { name: "C", kind: "individual", vatRate: 0 } }],
    },
    f.actor,
  );
  assert.equal(result.committed, true);
  assert.equal(await f.scalar("SELECT COUNT(DISTINCT code) FROM customers"), "3");
  assert.equal(
    await f.scalar("SELECT COUNT(*) FROM customers WHERE code_provenance='legacy_internal'"),
    "3",
  );
  await s.updateCustomer(a.id, { vatRate: 5 }, 1, f.actor);
  assert.equal(await f.scalar("SELECT vat_enabled FROM customers WHERE id=?", [a.id]), "0");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_master_versions"), "0");
  assert.equal(await f.scalar("SELECT vat_rate FROM customers WHERE id=?", [a.id]), "5.00");
});
test("legacy paths cannot mutate ERP-managed identity/VAT; referenced customers archive rather than hard delete", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters", "legacy_internal");
  const id = f.ids.customer,
    s = createContentService(f.pool, f.clock);
  await f.pool.execute(
    "INSERT INTO erp_master_versions(public_id,entity_type,entity_identity,customer_id,revision,after_snapshot,reason)VALUES(?,0,?,?,1,'{}','import fixture')",
    [randomUUID(), id, id],
  );
  await assert.rejects(s.updateCustomer(id, { vatRate: 0 }, 1, f.actor), { status: 409 });
  await assert.rejects(
    s.importCustomers(
      {
        dryRun: false,
        rows: [
          { row: 1, action: "update", targetId: id, revision: 1, fields: { name: "ERP customer" } },
        ],
      },
      f.actor,
    ),
    { status: 400 },
  );
  await s.deleteCustomer(id, 1, f.actor);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM customers WHERE id=?", [id]), "1");
  assert.equal(await f.scalar("SELECT active FROM customers WHERE id=?", [id]), "0");
  assert.equal(await f.scalar("SELECT revision FROM customers WHERE id=?", [id]), "2");
  await assert.rejects(s.deleteCustomer(id, 1, f.actor), { status: 409 });
});
