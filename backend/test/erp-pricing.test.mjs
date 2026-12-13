import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createErpFixture } from "./helpers/erp.mjs";
import { withTransaction } from "../dist/db/transaction.js";
import { resolvePrices, setPrice, normalizeSearchName } from "../dist/erp/pricing.js";

async function withConnection(f, work) {
  const c = await f.pool.getConnection();
  try {
    return await work(c);
  } finally {
    c.release();
  }
}
const quote = (f, ids = [f.ids.sku], customer = f.ids.customer) =>
  withConnection(f, (c) => resolvePrices(c, customer, ids));
const update = (f, price, generation, sku = f.ids.sku) =>
  withTransaction(f.pool, (c) =>
    setPrice(c, { customerId: f.ids.customer, salesItemId: sku }, price, generation),
  );

function contendedUpdates(f, prices, generation) {
  let arrived = 0;
  let release;
  const ready = new Promise((resolve) => {
    release = resolve;
  });
  return Promise.allSettled(
    prices.map((price) =>
      withTransaction(f.pool, async (c) => {
        const execute = c.execute.bind(c);
        c.execute = async (sql, ...args) => {
          if (/^(INSERT INTO|UPDATE) price_cells/.test(sql)) {
            if (++arrived === prices.length) release();
            await ready;
          }
          return execute(sql, ...args);
        };
        try {
          return {
            price,
            generation: await setPrice(
              c,
              { customerId: f.ids.customer, salesItemId: f.ids.sku },
              price,
              generation,
            ),
          };
        } finally {
          c.execute = execute;
        }
      }),
    ),
  );
}

test("deleted active customer cannot quote or mutate prices", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  await f.pool.execute("UPDATE customers SET deleted_at=NOW(3) WHERE id=?", [f.ids.customer]);
  await assert.rejects(quote(f), { status: 404 });
  await assert.rejects(update(f, "4", 0), { status: 404 });
  for (const table of ["price_cells", "customer_prices", "customer_price_versions"])
    assert.equal(await f.scalar(`SELECT COUNT(*) FROM ${table}`), "0");
});

test("READ COMMITTED master locks prevent deactivation between validation and CAS", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  await update(f, "2", 0);
  await withConnection(f, async (c) => {
    await c.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
    await c.beginTransaction();
    let reached;
    let resume;
    const atCas = new Promise((resolve) => {
      reached = resolve;
    });
    const proceed = new Promise((resolve) => {
      resume = resolve;
    });
    const execute = c.execute.bind(c);
    c.execute = async (sql, ...args) => {
      if (sql.startsWith("UPDATE price_cells")) {
        reached();
        await proceed;
      }
      return execute(sql, ...args);
    };
    const writing = setPrice(c, { customerId: f.ids.customer, salesItemId: "1" }, "4", 1);
    try {
      await atCas;
      await withConnection(f, async (other) => {
        await other.query("SET SESSION innodb_lock_wait_timeout=1");
        await assert.rejects(other.execute("UPDATE sales_items SET active=0 WHERE id=1"), {
          code: "ER_LOCK_WAIT_TIMEOUT",
        });
      });
    } finally {
      resume();
      await writing;
      await c.rollback();
      c.execute = execute;
    }
  });
  assert.equal((await quote(f))[0].cellGeneration, 1);
  await f.pool.execute("UPDATE sales_items SET active=0 WHERE id=1");
  await assert.rejects(update(f, "4", 1), { status: 404 });
  assert.equal(await f.scalar("SELECT COUNT(*) FROM customer_price_versions"), "1");
});

test("reset keeps durable generation and absent-cell CAS", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  assert.deepEqual(await quote(f), [
    { salesItemId: "1", price: "19", source: "default", defaultRevision: 1, cellGeneration: 0 },
  ]);
  const oldGeneration = await update(f, "3.5000", 0);
  assert.equal(oldGeneration, 1);
  assert.deepEqual(await quote(f), [
    { salesItemId: "1", price: "3.5", source: "custom", defaultRevision: 1, cellGeneration: 1 },
  ]);
  const resetGeneration = await update(f, null, oldGeneration);
  assert.equal(resetGeneration, oldGeneration + 1);
  await assert.rejects(update(f, "4", 0), { status: 409, code: "PRICE_CONFLICT" });
  await assert.rejects(update(f, "4", oldGeneration), { status: 409 });
  assert.equal(await f.scalar("SELECT COUNT(*) FROM price_cells"), "1");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM customer_prices"), "0");
  await f.pool.execute("UPDATE sales_items SET default_price=23,default_revision=2 WHERE id=1");
  assert.deepEqual(await quote(f), [
    {
      salesItemId: "1",
      price: "23",
      source: "default",
      defaultRevision: 2,
      cellGeneration: resetGeneration,
    },
  ]);
  assert.equal(await update(f, null, 2), 3);
  assert.equal(await update(f, "4", 3), 4);
  assert.equal(await update(f, "5", 4), 5);
  assert.deepEqual(
    await f.rows(
      "SELECT CAST(generation AS CHAR) generation,before_state,after_state,before_price,after_price FROM customer_price_versions ORDER BY generation",
    ),
    [
      {
        generation: "1",
        before_state: 0,
        after_state: 1,
        before_price: null,
        after_price: "3.5000",
      },
      {
        generation: "2",
        before_state: 1,
        after_state: 0,
        before_price: "3.5000",
        after_price: null,
      },
      { generation: "3", before_state: 0, after_state: 0, before_price: null, after_price: null },
      {
        generation: "4",
        before_state: 0,
        after_state: 1,
        before_price: null,
        after_price: "4.0000",
      },
      {
        generation: "5",
        before_state: 1,
        after_state: 1,
        before_price: "4.0000",
        after_price: "5.0000",
      },
    ],
  );
  assert.equal((await quote(f))[0].defaultRevision, 2);
});

test("concurrent absent-cell initialization has exactly one winner", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const results = await contendedUpdates(f, ["2", "3"], 0);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.find((r) => r.status === "rejected").reason.status, 409);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM customer_price_versions"), "1");
  assert.equal((await quote(f))[0].cellGeneration, 1);
  const winner = await f.rows("SELECT after_price FROM customer_price_versions");
  assert.equal((await quote(f))[0].price, winner[0].after_price.replace(/\.0+$/, ""));
});

test("reset/write race preserves a durable generation and rejects stale attempts", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  await update(f, "2", 0);
  const results = await contendedUpdates(f, [null, "4"], 1);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.find((r) => r.status === "rejected").reason.status, 409);
  const winner = results.find((r) => r.status === "fulfilled").value;
  const [resolved] = await quote(f);
  assert.equal(resolved.cellGeneration, 2);
  assert.equal(resolved.price, winner.price ?? "19");
  assert.equal(resolved.source, winner.price === null ? "default" : "custom");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM customer_price_versions"), "2");
  await assert.rejects(update(f, "8", 1), { status: 409 });
});

test("history uses the current locked price rather than an older repeatable-read snapshot", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  await update(f, "2", 0);
  await withConnection(f, async (c) => {
    await c.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await c.beginTransaction();
    try {
      await resolvePrices(c, f.ids.customer, ["1"]);
      await update(f, "3", 1);
      assert.equal((await resolvePrices(c, f.ids.customer, ["1"]))[0].price, "2");
      assert.equal(await setPrice(c, { customerId: f.ids.customer, salesItemId: "1" }, "4", 2), 3);
      await c.commit();
    } catch (error) {
      await c.rollback();
      throw error;
    }
  });
  assert.deepEqual(
    await f.rows("SELECT before_price,after_price FROM customer_price_versions WHERE generation=3"),
    [{ before_price: "3.0000", after_price: "4.0000" }],
  );
});

test("reset of an absent override is versioned and caller rollback is atomic", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  await assert.rejects(
    withTransaction(f.pool, async (c) => {
      await setPrice(c, { customerId: f.ids.customer, salesItemId: "1" }, "4", 0);
      throw new Error("cancel caller transaction");
    }),
    /cancel caller transaction/,
  );
  for (const table of ["price_cells", "customer_prices", "customer_price_versions"])
    assert.equal(await f.scalar(`SELECT COUNT(*) FROM ${table}`), "0");
  assert.equal(await update(f, null, 0), 1);
  const [resolved] = await quote(f);
  assert.equal(resolved.source, "default");
  assert.equal(resolved.cellGeneration, 1);
  await assert.rejects(update(f, null, 0), { status: 409 });
});

test("native price writes reject zero malformed excessive and stale inputs without mutations", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  for (const price of ["0", "-1"])
    await assert.rejects(update(f, price, 0), { code: "POSITIVE_PRICE_REQUIRED" });
  for (const price of ["", " ", "1e3", "1.00000", "1000000000.0001", 1])
    await assert.rejects(update(f, price, 0), { code: "NUMERIC_RANGE" });
  for (const generation of [-1, 0.1, NaN, Number.MAX_SAFE_INTEGER])
    await assert.rejects(update(f, "1", generation), { code: "NUMERIC_RANGE" });
  await assert.rejects(update(f, "1", 1), { status: 409 });
  for (const table of ["price_cells", "customer_prices", "customer_price_versions"])
    assert.equal(await f.scalar(`SELECT COUNT(*) FROM ${table}`), "0");
});

test("resolution batches 100 SKUs in bounded queries and rejects incomplete masters", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const ids = Array.from({ length: 100 }, (_, i) => String(i + 1));
  for (const id of ids.slice(1))
    await f.pool.execute(
      "INSERT INTO sales_items(id,public_id,name,name_search,default_price,active) VALUES(?,?,'Sổ tay','so tay',19,1)",
      [id, randomUUID()],
    );
  await withConnection(f, async (c) => {
    let queries = 0;
    const counted = {
      execute: async (...args) => {
        queries++;
        return c.execute(...args);
      },
      query: async (...args) => {
        queries++;
        return c.query(...args);
      },
    };
    const resolved = await resolvePrices(counted, f.ids.customer, ids);
    assert.equal(resolved.length, 100);
    assert.deepEqual(
      resolved.map((row) => row.salesItemId),
      ids,
    );
    assert.ok(resolved.every((row) => row.price === "19" && row.cellGeneration === 0));
    assert.ok(queries <= 3, `resolution issued ${queries} queries`);
    const initialQueries = queries;
    assert.deepEqual(await resolvePrices(counted, f.ids.customer, []), []);
    assert.equal(queries, initialQueries);
    await assert.rejects(resolvePrices(counted, f.ids.customer, [...ids, "101"]), {
      code: "NUMERIC_RANGE",
    });
    assert.equal(queries, initialQueries);
  });
  await assert.rejects(quote(f, ["1", "999"]), { status: 404 });
  await assert.rejects(quote(f, ["1"], randomUUID()), { status: 404 });
  await assert.rejects(quote(f, [randomUUID()]), { code: "INVALID_ID" });
  await assert.rejects(quote(f, ["1"], "1"), { code: "INVALID_ID" });
  await f.pool.execute("UPDATE sales_items SET active=0 WHERE id=1");
  await assert.rejects(quote(f), { status: 404 });
  await assert.rejects(update(f, "4", 0), { status: 404 });
});

test("invalid default fails closed even with an override and zero customer price falls back", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  await update(f, "2", 0);
  await withConnection(f, async (c) => {
    for (const defaultPrice of [null, "", "0", "-1"]) {
      const invalid = {
        execute: async (...args) => {
          const [rows, fields] = await c.execute(...args);
          return [rows.map((row) => ({ ...row, defaultPrice })), fields];
        },
      };
      await assert.rejects(resolvePrices(invalid, f.ids.customer, ["1"]), {
        code: "POSITIVE_PRICE_REQUIRED",
      });
    }
    const zero = {
      execute: async (...args) => {
        const [rows, fields] = await c.execute(...args);
        return [rows.map((row) => ({ ...row, customPrice: "0.0000" })), fields];
      },
    };
    assert.deepEqual(await resolvePrices(zero, f.ids.customer, ["1"]), [
      { salesItemId: "1", price: "19", source: "default", defaultRevision: 1, cellGeneration: 1 },
    ]);
  });
});

test("BIGINT keys stay exact and unsafe numeric revision tokens fail closed", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const sku = "9007199254740993";
  await f.pool.execute(
    "INSERT INTO sales_items(id,public_id,name,name_search,default_price,active) VALUES(?,?,'Large ID','large id',7,1)",
    [sku, randomUUID()],
  );
  assert.equal(await update(f, "1.2345", 0, sku), 1);
  assert.deepEqual(await quote(f, [sku]), [
    { salesItemId: sku, price: "1.2345", source: "custom", defaultRevision: 1, cellGeneration: 1 },
  ]);
  await f.pool.execute("UPDATE sales_items SET default_revision='9007199254740992' WHERE id=?", [
    sku,
  ]);
  await assert.rejects(quote(f, [sku]), { code: "NUMERIC_RANGE" });
  await f.pool.execute("UPDATE sales_items SET default_revision=1 WHERE id=?", [sku]);
  await f.pool.execute(
    "UPDATE price_cells SET generation='9007199254740992' WHERE sales_item_id=?",
    [sku],
  );
  await assert.rejects(quote(f, [sku]), { code: "NUMERIC_RANGE" });
});

test("normalized search never changes SKU identity", async (t) => {
  const f = await createErpFixture(t);
  await f.seed("masters");
  const rawName = "Sổ tay Đà Lạt ";
  await f.pool.execute("UPDATE sales_items SET name=?,barcode='00123' WHERE id=1", [rawName]);
  await f.pool.execute(
    "INSERT INTO sales_items(id,public_id,name,name_search,barcode,default_price,active) VALUES(2,?,'So tay Da Lat','so tay da lat','123',3,1)",
    [randomUUID()],
  );
  assert.equal(normalizeSearchName(rawName), "so tay da lat");
  assert.equal(normalizeSearchName("  SỔ\tTAY\nĐÀ  LẠT  ".normalize("NFD")), "so tay da lat");
  assert.equal(normalizeSearchName("00123"), "00123");
  assert.equal(normalizeSearchName(""), "");
  assert.deepEqual(
    (await quote(f, ["2", "1", "2"])).map((row) => row.salesItemId),
    ["2", "1"],
  );
  assert.deepEqual(await f.rows("SELECT name,barcode FROM sales_items ORDER BY id"), [
    { name: rawName, barcode: "00123" },
    { name: "So tay Da Lat", barcode: "123" },
  ]);
});
