import test from "node:test";
import assert from "node:assert/strict";
import { createErpFixture } from "./helpers/erp.mjs";
import { probeErpDatabase } from "../dist/erp/capabilities.js";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { withErpRead } from "../dist/erp/read/context.js";
import { searchSkus } from "../dist/erp/read/search.js";
import { listHistory } from "../dist/erp/read/history.js";
import { readMonthly } from "../dist/erp/read/reports.js";
import { resolvePrices } from "../dist/erp/pricing.js";
import { captureExport, readExportChunk } from "../dist/erp/read/export.js";
import { historyFilterHash } from "../dist/erp/read/history.js";
import { withErpWrite } from "../dist/erp/transaction.js";
test("shared-host probe identifies engine and leaves unavailable operational capabilities unverified", async (t) => {
  const f = await createErpFixture(t),
    p = await probeErpDatabase(f.pool);
  assert.ok(["mysql", "mariadb"].includes(p.engine));
  assert.equal(p.checksEnforced, true);
  assert.ok(p.maxPacket > 0);
  assert.ok(p.unverified.includes("slow_query_log"));
  assert.ok(p.unverified.includes("cron"));
  assert.ok(p.sqlMode.includes("STRICT"));
  const queries = [],
    denied = await probeErpDatabase({
      getConnection: async () => {
        const c = await f.pool.getConnection();
        return {
          query: async (sql, args) => {
            queries.push(sql);
            if (sql.startsWith("CREATE TEMPORARY TABLE"))
              throw Object.assign(new Error("CREATE TEMPORARY TABLE denied"), { errno: 1142 });
            return c.query(sql, args);
          },
          release: () => c.release(),
          destroy: () => c.destroy(),
        };
      },
    });
  assert.equal(denied.checksEnforced, false);
  assert.ok(denied.unverified.includes("check_probe_privilege"));
  assert.ok(denied.unverified.includes("slow_query_log"));
  assert.equal(
    queries.some((sql) => /SET GLOBAL|ALTER TABLE|CREATE TABLE /.test(sql)),
    false,
  );
});

test("the capability probe distinguishes ready, inconsistent and pre-migration SKU search data", async (t) => {
  const f = await createErpFixture(t, { erp: false });
  const before = await probeErpDatabase(f.pool);
  assert.equal(before.skuSearchEligibility, "unverified");
  assert.ok(before.unverified.includes("sku_search_eligibility"));
  await f.migrate();
  await f.seed("masters");
  assert.equal((await probeErpDatabase(f.pool)).skuSearchEligibility, "ready");
  for (const field of ["archived_at", "deleted_at"]) {
    await f.pool.execute(`UPDATE sales_items SET ${field}=CURRENT_TIMESTAMP(3) WHERE id=1`);
    assert.equal((await probeErpDatabase(f.pool)).skuSearchEligibility, "inconsistent");
    await f.pool.execute("UPDATE sales_items SET active=0 WHERE id=1");
    assert.equal((await probeErpDatabase(f.pool)).skuSearchEligibility, "ready");
    await f.pool.execute(`UPDATE sales_items SET ${field}=NULL,active=1 WHERE id=1`);
  }
});

async function insertRows(f, table, keys, rows) {
  for (let n = 0; n < rows.length; n += 200)
    await f.pool.query(`INSERT INTO ${table}(${keys})VALUES ?`, [rows.slice(n, n + 200)]);
}
async function seedScale(f, scale) {
  await f.seed("masters");
  const skus = 67 * scale,
    orders = 100 * scale,
    customers = [f.ids.customer, ...Array.from({ length: 10 * scale - 1 }, () => randomUUID())];
  await f.pool.execute("UPDATE sales_items SET barcode='0000000000001' WHERE id=1");
  await insertRows(
    f,
    "sales_items",
    "id,public_id,barcode,name,name_search,default_price,active",
    Array.from({ length: skus - 1 }, (_, n) => [
      n + 2,
      randomUUID(),
      String(n + 2).padStart(13, "0"),
      `So item ${String(n + 2).padStart(6, "0")}`,
      `so item ${String(n + 2).padStart(6, "0")}`,
      "19",
      1,
    ]),
  );
  await insertRows(
    f,
    "customers",
    "id,code,name,kind,vat_enabled,created_at,updated_at",
    customers
      .slice(1)
      .map((id, n) => [
        id,
        `C${n}`,
        `Customer ${n}`,
        "individual",
        0,
        f.clock.now(),
        f.clock.now(),
      ]),
  );
  await insertRows(
    f,
    "erp_report_keys",
    "id,public_id,raw_identity,sales_item_id",
    Array.from({ length: skus - 1 }, (_, n) => [n + 2, randomUUID(), `SKU${n + 2}`, n + 2]),
  );
  await insertRows(
    f,
    "erp_stock_balances",
    "generation_id,sales_item_id,on_hand,data_revision",
    Array.from({ length: skus - 1 }, (_, n) => [1, n + 2, "10", 0]),
  );
  const at = (n) =>
      new Date(Date.UTC(2026, 6, 1, 0, 0, Math.floor(n / 3)))
        .toISOString()
        .slice(0, -1)
        .replace("T", " "),
    customer = (n) => customers[n % 5 ? n % customers.length : 0];
  await insertRows(
    f,
    "sales_orders",
    "id,public_id,code,source,customer_id",
    Array.from({ length: orders }, (_, n) => [n + 1, randomUUID(), `S${n + 1}`, 0, customer(n)]),
  );
  await insertRows(
    f,
    "sales_order_versions",
    "id,public_id,order_id,revision,status,visible,customer_id,occurred_at,customer_snapshot,vat_enabled,line_subtotal,customer_subtotal,discrepancy,vat_amount,grand_total,calc_mode,field_provenance,calculation_version,reason",
    Array.from({ length: orders }, (_, n) => [
      n + 1,
      randomUUID(),
      n + 1,
      1,
      n % 3,
      n % 10 ? 1 : 0,
      customer(n),
      at(n),
      "{}",
      0,
      "19",
      "19",
      0,
      0,
      "19",
      0,
      "{}",
      "fixture",
      "query plan fixture",
    ]),
  );
  await insertRows(
    f,
    "erp_order_current",
    "order_id,current_version_id,customer_id,status,visible,occurred_at,customer_subtotal,line_subtotal,revision,data_revision",
    Array.from({ length: orders }, (_, n) => [
      n + 1,
      n + 1,
      customer(n),
      n % 3,
      n % 10 ? 1 : 0,
      at(n),
      "19",
      "19",
      1,
      1,
    ]),
  );
  await insertRows(
    f,
    "sales_line_versions",
    "public_id,order_version_id,order_id,line_no,sales_item_id,report_key_id,stock_policy,qty,unit_price,line_total,name_snapshot,field_provenance,price_source",
    Array.from({ length: orders }, (_, n) => [
      randomUUID(),
      n + 1,
      n + 1,
      1,
      (n % skus) + 1,
      (n % skus) + 1,
      0,
      1,
      19,
      19,
      "Fixture",
      "{}",
      0,
    ]),
  );
  await insertRows(
    f,
    "price_cells",
    "customer_id,sales_item_id,generation",
    customers.map((id, n) => [id, (n % skus) + 1, 1]),
  );
  await insertRows(
    f,
    "customer_prices",
    "customer_id,sales_item_id,price",
    customers.map((id, n) => [id, (n % skus) + 1, 17]),
  );
  await insertRows(
    f,
    "erp_operations",
    "id,public_id,actor_identity,client_key,action,target_type,payload_hash,state,order_id,to_order_version_id,from_revision,to_revision,data_revision,reason",
    Array.from({ length: orders }, (_, n) => [
      n + 1,
      randomUUID(),
      f.actor.principal.id,
      `fixture${n}`,
      "fixture.sale",
      0,
      "0".repeat(64),
      1,
      n + 1,
      n + 1,
      0,
      1,
      1,
      "query fixture",
    ]),
  );
  await insertRows(
    f,
    "stock_movements",
    "id,product_name,sales_item_id,order_id,operation_id,event_key,delta,stock_before,stock_after,source,actor_name,created_at,occurred_at,posted_at,reason",
    Array.from({ length: orders }, (_, n) => [
      randomUUID(),
      "Fixture",
      (n % skus) + 1,
      n + 1,
      n + 1,
      `fixture${n}`,
      -1,
      10,
      9,
      "sale",
      "Fixture",
      at(n),
      at(n),
      at(n),
      "query fixture",
    ]),
  );
  await insertRows(
    f,
    "stock_receipts",
    "id,public_id,code,source",
    Array.from({ length: orders }, (_, n) => [n + 1, randomUUID(), `R${n + 1}`, 0]),
  );
  await insertRows(
    f,
    "receipt_versions",
    "id,public_id,receipt_id,revision,status,occurred_at,field_provenance,reason",
    Array.from({ length: orders }, (_, n) => [
      n + 1,
      randomUUID(),
      n + 1,
      1,
      n % 3,
      at(n),
      "{}",
      "fixture",
    ]),
  );
  await insertRows(
    f,
    "erp_receipt_current",
    "receipt_id,current_version_id,status,occurred_at,revision,data_revision",
    Array.from({ length: orders }, (_, n) => [n + 1, n + 1, n % 3, at(n), 1, 1]),
  );
  await insertRows(
    f,
    "receipt_line_versions",
    "public_id,version_id,receipt_id,line_no,sales_item_id,qty,name_snapshot,field_provenance",
    Array.from({ length: orders }, (_, n) => [
      randomUUID(),
      n + 1,
      n + 1,
      1,
      (n % skus) + 1,
      1,
      "Fixture",
      "{}",
    ]),
  );
  const months = Array.from({ length: 12 }, (_, m) => `2026-${String(m + 1).padStart(2, "0")}-01`);
  await insertRows(
    f,
    "erp_customer_month",
    "generation_id,customer_id,month_start,customer_subtotal,order_count,data_revision",
    customers.flatMap((id) => months.map((month) => [1, id, month, 19, 1, 1])),
  );
  await insertRows(
    f,
    "erp_product_month",
    "generation_id,report_key_id,month_start,line_subtotal,qty,order_count,data_revision",
    Array.from({ length: skus }, (_, n) =>
      months.map((month) => [1, n + 1, month, 19, 1, 1, 1]),
    ).flat(),
  );
  await f.pool.query(
    "ANALYZE TABLE sales_items,erp_order_current,sales_orders,sales_order_versions,sales_line_versions,erp_customer_month,erp_product_month,erp_stock_balances,customer_prices,price_cells,stock_movements,erp_receipt_current,receipt_line_versions",
  );
  return { skus, orders, customers };
}
function tables(plan, result = []) {
  if (plan && typeof plan === "object") {
    if (plan.table_name) result.push(plan);
    for (const value of Object.values(plan)) tables(value, result);
  }
  return result;
}
function actualExamined(result, engine) {
  if (engine === "mariadb")
    return tables(JSON.parse(Object.values(result[0])[0]))
      .filter((t) => !t.table_name.startsWith("<"))
      .reduce(
        (sum, t) => sum + (t.r_rows ?? (t.access_type === "const" ? 1 : 0)) * (t.r_loops ?? 1),
        0,
      );
  const lines = String(Object.values(result[0])[0]).split("\n"),
    counts = [];
  for (let n = 0; n < lines.length; n++) {
    const match = lines[n].match(/^(\s*)->.*actual time=.*rows=([\d.e+-]+) loops=(\d+)/);
    if (!match) continue;
    const next = lines.slice(n + 1).find((line) => line.trim());
    if (next && next.indexOf("->") > lines[n].indexOf("->")) continue;
    counts.push(Number(match[2]) * Number(match[3]));
  }
  return counts.reduce((a, b) => a + b, 0);
}
for (const scale of [10, 100])
  test(`hot query shapes at ${scale}x use schema009 indexes and bounded actual rows`, async (t) => {
    const f = await createErpFixture(t),
      size = await seedScale(f, scale),
      probe = await probeErpDatabase(f.pool),
      evidence = [];
    let deepPages = 0,
      deepMaxPageExamined = 0;
    const run = async (label, fn, expected) =>
      withErpRead(f, f.actor, f.config.jwtSecret, async (c) => {
        const originalExecute = c.execute,
          originalQuery = c.query,
          execute = originalExecute.bind(c),
          query = originalQuery.bind(c),
          queries = [],
          historyRowsRead = async () =>
            Number((await query("SHOW SESSION STATUS LIKE 'Rows_read'"))[0][0].Value),
          capture = (run) => async (sql, args) => {
            const candidate =
              probe.engine === "mariadb" && sql.startsWith("SELECT o.occurred_at occurredAt");
            const before = candidate ? await historyRowsRead() : 0;
            const rows = await run(sql, args);
            queries.push({
              sql,
              args,
              run,
              actual: candidate ? (await historyRowsRead()) - before : null,
            });
            return rows;
          };
        c.execute = capture(execute);
        c.query = capture(query);
        let result;
        try {
          result = await fn(c);
        } finally {
          c.execute = originalExecute;
          c.query = originalQuery;
        }
        const data = queries.filter((q) => /^(?:SELECT|\(SELECT)/.test(q.sql));
        assert.ok(data.length > 0, `${label}: no query captured`);
        const exporting = label.startsWith("export-chunk");
        const productMonths = label === "product-month";
        const queryBudget = productMonths
          ? 1 + Math.ceil(new Set(result.map(({ key }) => key)).size / 500)
          : exporting
            ? 19
            : label.startsWith("history")
              ? 5
              : 3;
        assert.ok(data.length <= queryBudget, `${label} data query count ${data.length}`);
        const keys = new Set();
        let examinedTotal = 0;
        for (const { sql, args, run: send, actual } of data) {
          assert.equal(/\bOFFSET\b|SELECT\s+\*/i.test(sql), false);
          const keyLookup = productMonths && sql.includes("FROM JSON_TABLE(");
          const [rows] = await send("EXPLAIN FORMAT=JSON " + sql, args),
            plan = JSON.parse(Object.values(rows[0])[0]),
            nodes = tables(plan),
            text = JSON.stringify(plan);
          assert.equal(
            nodes.some(
              (n) =>
                n.access_type === "ALL" &&
                !(keyLookup && n.table_name === "requested") &&
                !n.table_name.startsWith("<") &&
                !n.materialized_from_subquery,
            ),
            false,
            `${label}: ${text}`,
          );
          if (!exporting) {
            const tempTables = text.match(/"temporary_table"\s*:|"using_temporary_table":true/g);
            const boundedInputTable =
              keyLookup &&
              nodes.some((n) => n.table_function === "json_table" && n.using_temporary_table);
            assert.equal(
              /"filesort"\s*:|"using_filesort":true/.test(text),
              false,
              `${label}: ${text}`,
            );
            assert.equal(tempTables?.length ?? 0, boundedInputTable ? 1 : 0, `${label}: ${text}`);
          }
          for (const n of nodes) if (n.key) keys.add(n.key);
          if (keyLookup) {
            const key = nodes.find((n) => n.table_name === "k");
            assert.equal(key?.key, "PRIMARY");
            assert.ok(["eq_ref", "ref"].includes(key?.access_type));
          }
          if (expected && sql.startsWith("SELECT o.occurred_at occurredAt")) {
            const used = nodes.find((n) => n.table_name === "o")?.key;
            assert.equal(used, expected, `${label}: wrong key for history candidate`);
          }
          const [analyzed] = await send(
              (probe.engine === "mariadb" ? "ANALYZE FORMAT=JSON " : "EXPLAIN ANALYZE ") + sql,
              args,
            ),
            examined = actualExamined(analyzed, probe.engine),
            returned = Array.isArray(result) ? result.length : result.items.length;
          let budget = 10 * (returned + 1);
          if (keyLookup) {
            const lookupCount = JSON.parse(args[0]).length;
            assert.ok(lookupCount > 0 && lookupCount <= 500);
            budget = 2 * lookupCount;
          } else if (label === "customer-month") budget = 12 * size.customers.length;
          else if (productMonths) budget = 12 * size.skus;
          else if (exporting) budget = 64 * 501;
          if (actual !== null)
            assert.ok(
              actual <= budget,
              `${label}: read ${actual} rows in production query, budget ${budget}`,
            );
          assert.ok(
            examined <= budget,
            `${label}: actual examined ${examined}, budget ${budget}; ${JSON.stringify({ sql, args, plan, analyzed })}`,
          );
          examinedTotal += Math.max(examined, actual ?? 0);
          evidence.push({
            label,
            sql,
            args,
            keys: nodes.map((n) => n.key),
            examined,
            actual,
            returned,
            budget,
            dataQueryCount: data.length,
            deliberateExport: exporting,
            plan,
            analyze: analyzed,
          });
        }
        if (label.startsWith("history"))
          assert.ok(
            examinedTotal <= 10 * (result.items.length + 1),
            `${label}: read ${examinedTotal} rows across the page`,
          );
        if (label === "history-deep") {
          deepPages++;
          deepMaxPageExamined = Math.max(deepMaxPageExamined, examinedTotal);
        }
        if (expected)
          assert.ok(
            (Array.isArray(expected) ? expected : [expected]).some((key) => keys.has(key)),
            `${label}: expected ${expected}; observed ${[...keys]}`,
          );
        return result;
      });
    for (const [label, input] of [
      ["barcode", { barcode: "0000000000001" }],
      ["barcode-miss", { barcode: "missing" }],
      ["name", { prefix: "so item 0000" }],
      ["name-skew", { prefix: "so" }],
      ["name-empty", { prefix: "zz" }],
    ])
      await run(
        label,
        (c) => searchSkus(c, { ...input, limit: 50 }),
        label === "barcode"
          ? "uq_si_barcode"
          : label === "barcode-miss"
            ? undefined
            : "ix_si_search",
      );
    await run("prices", (c) =>
      resolvePrices(
        c,
        f.ids.customer,
        Array.from({ length: 100 }, (_, n) => String(n + 1)),
      ),
    );
    const range = { from: "2026-01-01", to: "2027-01-01", limit: 50, cursor: null };
    for (const [label, filter, key] of [
      ["history", {}, "ix_oc_visible"],
      ["history-visible", { visible: true }, "ix_oc_visible"],
      ["history-state", { status: 1, visible: true }, "ix_oc_state"],
      ["history-state-any-visible", { status: 1 }, "ix_oc_state"],
      ["history-customer", { customerId: size.customers[0] }, "ix_oc_customer_visible"],
      [
        "history-customer-visible",
        { customerId: size.customers[0], visible: false },
        "ix_oc_customer_visible",
      ],
      ["history-miss", { customerId: randomUUID() }, undefined],
      ["history-empty", { from: "2027-01-01", to: "2028-01-01" }, undefined],
    ])
      await run(label, (c) => listHistory(c, { ...range, ...filter }), key);
    let cursor = null;
    const seen = new Set();
    for (let page = 0; page < Math.ceil(size.orders / 50); page++) {
      const result = await run(
        page ? "history-deep" : "history-first",
        (c) => listHistory(c, { ...range, cursor }),
        "ix_oc_visible",
      );
      for (const item of result.items) {
        assert.equal(seen.has(item.id), false);
        seen.add(item.id);
      }
      cursor = result.nextCursor;
      if (!cursor) break;
    }
    assert.equal(seen.size, size.orders);
    const failingAt = scale === 10 ? "2026-07-01 00:02:30" : "2026-07-01 00:52:30";
    const failingBranches = evidence.filter(
      (e) =>
        e.label === "history-deep" &&
        e.args.some((arg) => typeof arg === "string" && arg.replace(/\.000$/, "") === failingAt),
    );
    assert.equal(failingBranches.length, 4);
    assert.ok(
      failingBranches
        .filter((e) => e.sql.includes("o.order_id<?"))
        .every((e) => e.args.includes(String(size.orders - 549))),
    );
    for (const basis of ["customer", "product"])
      await run(
        `${basis}-month`,
        (c) => readMonthly(c, { basis, from: "2026-01-01", to: "2027-01-01" }),
        basis === "customer" ? "ix_cm_month" : "ix_pm_month",
      );
    const raw = async (label, sql, args, key) =>
      run(label, async (c) => (await c.execute(sql, args))[0], key);
    for (const basis of ["customer", "product"])
      await run(`${basis}-month-empty`, (c) =>
        readMonthly(c, { basis, from: "2025-01-01", to: "2026-01-01" }),
      );
    await raw(
      "price-primary",
      "SELECT sales_item_id,price FROM customer_prices WHERE customer_id=? AND sales_item_id IN (?,?)",
      [size.customers[0], 1, 2],
      "PRIMARY",
    );
    await raw(
      "price-reverse",
      "SELECT customer_id FROM customer_prices WHERE sales_item_id=? ORDER BY customer_id LIMIT 50",
      [2],
      "ix_cp_sku",
    );
    await raw(
      "stock-balance",
      "SELECT on_hand FROM erp_stock_balances WHERE generation_id=? AND sales_item_id=?",
      [1, 1],
      "PRIMARY",
    );
    await raw(
      "stock-ledger",
      "SELECT id,delta FROM stock_movements WHERE sales_item_id=? AND posted_at>=? AND posted_at<? ORDER BY posted_at DESC,id DESC LIMIT 50",
      [1, "2026-01-01", "2027-01-01"],
      "ix_sm_sku_post",
    );
    for (const status of [0, 1, 2])
      await raw(
        `receipt-history-${status}`,
        "SELECT receipt_id,occurred_at FROM erp_receipt_current WHERE status=? AND occurred_at>=? AND occurred_at<? ORDER BY occurred_at DESC,receipt_id DESC LIMIT 50",
        [status, "2026-01-01", "2027-01-01"],
        "ix_rc_state",
      );
    await raw(
      "receipt-pointers",
      `SELECT receipt_id,current_version_id FROM erp_receipt_current WHERE receipt_id IN (${Array(50).fill("?").join(",")})`,
      Array.from({ length: 50 }, (_, n) => String(n + 1)),
      "PRIMARY",
    );
    await raw(
      "receipt-state",
      "SELECT receipt_id,occurred_at FROM erp_receipt_current WHERE status=? AND occurred_at>=? AND occurred_at<? ORDER BY occurred_at DESC,receipt_id DESC LIMIT 50",
      [1, "2026-01-01", "2027-01-01"],
      ["ix_rc_state", "ix_rc_time"],
    );
    await raw(
      "receipt-lines",
      "SELECT line_no,qty FROM receipt_line_versions WHERE version_id=? ORDER BY line_no LIMIT 500",
      [1],
      "uq_rl_line",
    );
    await raw(
      "receipt-sku",
      "SELECT version_id,line_no FROM receipt_line_versions WHERE sales_item_id=? ORDER BY version_id,line_no LIMIT 50",
      [1],
      "ix_rl_sku",
    );
    await raw(
      "prices-empty",
      "SELECT sales_item_id,price FROM customer_prices WHERE customer_id=? AND sales_item_id IN (?,?)",
      [randomUUID(), 1, 2],
    );
    await raw(
      "price-reverse-miss",
      "SELECT customer_id FROM customer_prices WHERE sales_item_id=? ORDER BY customer_id LIMIT 50",
      [0],
    );
    await raw(
      "stock-balance-miss",
      "SELECT on_hand FROM erp_stock_balances WHERE generation_id=? AND sales_item_id=?",
      [1, 0],
    );
    await raw(
      "stock-ledger-empty",
      "SELECT id,delta FROM stock_movements WHERE sales_item_id=? AND posted_at>=? ORDER BY posted_at DESC,id DESC LIMIT 50",
      [1, "2027-01-01"],
    );
    await raw(
      "receipt-empty",
      "SELECT receipt_id,current_version_id FROM erp_receipt_current WHERE occurred_at>=? AND occurred_at<? ORDER BY occurred_at DESC,receipt_id DESC LIMIT 50",
      ["2027-01-01", "2028-01-01"],
    );
    await raw(
      "receipt-deep",
      "SELECT receipt_id,current_version_id FROM erp_receipt_current WHERE occurred_at>=? AND (occurred_at<? OR (occurred_at=? AND receipt_id<?)) ORDER BY occurred_at DESC,receipt_id DESC LIMIT 50",
      ["2026-01-01", "2026-07-01 00:00:00", "2026-07-01 00:00:00", 3],
    );
    const jobId = randomUUID(),
      filter = { from: "2026-01-01", to: "2027-01-01" };
    await f.pool.execute(
      "INSERT INTO erp_jobs(public_id,kind,owner_id,filter_snapshot)VALUES(?,1,?,?)",
      [jobId, f.actor.principal.id, JSON.stringify(filter)],
    );
    await withErpWrite(f, f.actor, "reports.view", (c) =>
      captureExport(c, { jobId, filterHash: historyFilterHash(filter) }),
    );
    const internal = await f.scalar("SELECT id FROM erp_jobs WHERE public_id=?", [jobId]);
    await f.pool.query("ANALYZE TABLE export_order_refs");
    await raw(
      "export-refs",
      "SELECT occurred_at,order_id,version_id FROM export_order_refs WHERE job_id=? ORDER BY occurred_at DESC,order_id DESC LIMIT 50",
      [internal],
      "PRIMARY",
    );
    await raw(
      "export-version-lines",
      "SELECT line_no,qty FROM sales_line_versions WHERE order_version_id=? AND line_no>? ORDER BY line_no LIMIT 500",
      [1, 0],
      "uq_sl_line",
    );
    const exportIds = new Set();
    let exportCursor = null,
      exportPages = 0;
    await run("export-chunk-first", async (c) => (await readExportChunk(c, jobId, null)).rows);
    do {
      const page = await withErpRead(f, f.actor, f.config.jwtSecret, (c) =>
        readExportChunk(c, jobId, exportCursor),
      );
      assert.ok(page.rows.length <= 500);
      if (page.nextCursor) assert.equal(page.rows.length, 500);
      for (const row of page.rows) {
        assert.equal(exportIds.has(row.lineId), false);
        exportIds.add(row.lineId);
      }
      exportPages++;
      exportCursor = page.nextCursor;
    } while (exportCursor);
    assert.equal(exportIds.size, size.orders);
    await raw(
      "export-refs-miss",
      "SELECT occurred_at,order_id,version_id FROM export_order_refs WHERE job_id=? ORDER BY occurred_at DESC,order_id DESC LIMIT 50",
      [0],
    );
    await raw(
      "export-refs-deep",
      "SELECT occurred_at,order_id,version_id FROM export_order_refs WHERE job_id=? AND (occurred_at<? OR (occurred_at=? AND order_id<?)) ORDER BY occurred_at DESC,order_id DESC LIMIT 50",
      [internal, "2026-07-01 00:00:00", "2026-07-01 00:00:00", 3],
    );
    await f.pool.execute(
      "UPDATE sales_items SET active=0,archived_at=IF(id<51,CURRENT_TIMESTAMP(3),NULL),deleted_at=IF(id>=51,CURRENT_TIMESTAMP(3),NULL) WHERE id BETWEEN 2 AND 99",
    );
    assert.equal((await probeErpDatabase(f.pool)).skuSearchEligibility, "ready");
    assert.deepEqual(
      await run("name-archived-skew", (c) => searchSkus(c, { prefix: "so item 0000", limit: 50 })),
      [],
    );
    await mkdir(".superpowers/sdd/2026-12-13-erp-p1/query-plans", { recursive: true });
    await writeFile(
      `.superpowers/sdd/2026-12-13-erp-p1/query-plans/${probe.engine}-${scale}x.json`,
      JSON.stringify(
        { engine: probe.engine, version: probe.version, scale, ...size, evidence },
        null,
        2,
      ),
    );
    console.log(
      "ERP indexed queries",
      JSON.stringify({
        engine: probe.engine,
        scale,
        skus: size.skus,
        orders: size.orders,
        fullFactScanCount: 0,
        measurements: evidence
          .filter((e) => !e.label.startsWith("history-deep"))
          .map(({ label, keys, examined, returned, budget }) => ({
            label,
            keys,
            examined,
            returned,
            budget,
          })),
        deepPages,
        deepMaxPageExamined,
        deepMaxExamined: Math.max(
          ...evidence.filter((e) => e.label === "history-deep").map((e) => e.examined),
        ),
        exportPages,
        exportRows: exportIds.size,
      }),
    );
  });
