import { AsyncLocalStorage } from "node:async_hooks";
import { execFileSync, fork } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, open, rm, stat, statfs } from "node:fs/promises";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { createDbPool } from "../backend/dist/db/pool.js";
import { runNativeTool } from "../backend/dist/db/backup.js";
import { createContentPublicService } from "../backend/dist/content/public-service.js";
import { stageWorkbook } from "../backend/dist/erp/import/staging.js";
import { resolvePrices } from "../backend/dist/erp/pricing.js";
import { withErpRead } from "../backend/dist/erp/read/context.js";
import { listHistory } from "../backend/dist/erp/read/history.js";
import { readMonthly } from "../backend/dist/erp/read/reports.js";
import { searchSkus } from "../backend/dist/erp/read/search.js";
import { scrubErpQuery } from "../backend/dist/erp/telemetry.js";
import { applyTransition, transitionPayloadHash } from "../backend/dist/erp/transitions.js";
import { createErpFixture } from "../backend/test/helpers/erp.mjs";
import { source } from "../backend/test/helpers/erp-import-source.mjs";
import { assertTestDatabaseTarget } from "./test-database.mjs";
import { withErpP1RunLock } from "./erp-p1-run-lock.mjs";

const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const to = "2026-01-01";
const fixturePrice = 19;
const budgets = {
  search: [300, 1000],
  price: [300, 1000],
  history: [300],
  monthly: [800, 2000],
  confirm: [1000, 3000],
  writeTx: [200],
};

export function describeSeed(scale, years, seed) {
  if (![10, 100].includes(scale) || ![1, 5].includes(years) || !Number.isSafeInteger(seed))
    throw new Error("Invalid ERP load seed options");
  return seedShape(389 * scale * years, 4216 * scale * years, 67 * scale, 29 * scale, years, seed);
}

function seedShape(orders, lines, skus, customers, years, seed) {
  const shape = {
    orders,
    lines,
    skus,
    customers,
    years,
    seed,
    lineVersions: lines * 3,
    hotCustomerOrders: orders / 2,
    hotSkuLines: lines / 5,
  };
  return { ...shape, seedHash: hash(["erp-load-v1", shape]) };
}

function random(seed) {
  let state = seed >>> 0;
  return (length) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * length);
  };
}

// Stable, compact, distinct fixture identities. No source-workbook values are used.
function identity(namespace, sequence, seedHash) {
  return `${seedHash.slice(0, 8)}-${seedHash.slice(8, 12)}-4${seedHash.slice(12, 15)}-8${namespace.toString(16).padStart(3, "0")}-${sequence.toString(16).padStart(12, "0")}`;
}

async function insert(pool, table, columns, rows) {
  for (let i = 0; i < rows.length; i += 400)
    await pool.query(`INSERT INTO ${table}(${columns}) VALUES ?`, [rows.slice(i, i + 400)]);
}

async function seedDatabase(pool, shape) {
  const { orders, lines, customers, skus, years, seed, seedHash } = shape;
  const pick = random(seed),
    id = (namespace, n) => identity(namespace, n, seedHash);
  const firstYear = 2026 - years,
    from = `${firstYear}-01-01`;
  const customerIds = Array.from({ length: customers }, (_, n) => id(1, n));
  const skusRows = Array.from({ length: skus }, (_, n) => [
    n + 1,
    id(2, n),
    String(n + 1).padStart(13, "0"),
    `Synthetic notebook ${n + 1}`,
    `synthetic notebook ${n + 1}`,
    fixturePrice,
    1,
  ]);
  await insert(
    pool,
    "customers",
    "id,code,name,kind,vat_enabled,created_at,updated_at",
    customerIds.map((customer, n) => [
      customer,
      `LOAD-${n}`,
      `Synthetic customer ${n}`,
      "individual",
      0,
      from,
      from,
    ]),
  );
  await insert(
    pool,
    "sales_items",
    "id,public_id,barcode,name,name_search,default_price,active",
    skusRows,
  );
  await insert(pool, "erp_report_keys", "id,public_id,raw_identity,sales_item_id", [
    ...skusRows.map(([sku]) => [sku, id(3, sku), `load-sku-${sku}`, sku]),
    [skus + 1, id(3, skus + 1), "a11", null],
  ]);
  await insert(
    pool,
    "price_cells",
    "customer_id,sales_item_id,generation",
    customerIds.map((customer) => [customer, 1, 2]),
  );
  await insert(
    pool,
    "customer_prices",
    "customer_id,sales_item_id,price",
    customerIds.filter((_, n) => n % 2 === 0).map((customer) => [customer, 1, 17]),
  );
  await insert(
    pool,
    "erp_stock_balances",
    "generation_id,sales_item_id,on_hand,data_revision",
    skusRows.map(([sku]) => [1, sku, 100000000, 0]),
  );
  let line = 0,
    exportLines = 0;
  const customerMonth = new Map(),
    productMonth = new Map();
  for (let offset = 0; offset < orders; offset += 200) {
    const headers = [],
      versions = [],
      pointers = [],
      details = [];
    for (let n = offset; n < Math.min(orders, offset + 200); n++) {
      const order = n + 1,
        year = firstYear + Math.floor((n * years) / orders);
      const month = String(1 + (Math.floor((n * years * 12) / orders) % 12)).padStart(2, "0");
      const mo = `${year}-${month}-01`;
      const date = `${year}-${month}-${String(1 + (n % 25)).padStart(2, "0")} 08:00:00.000`;
      const customer = customerIds[n % 2 === 0 ? 0 : 1 + pick(customers - 1)];
      const count = Math.floor(((n + 1) * lines) / orders) - Math.floor((n * lines) / orders);
      const subtotal = count * fixturePrice,
        visible = n % 11 === 0 ? 0 : 1;
      const status = n % 17 === 0 ? 2 : 1;
      const currentVersion = order * 3,
        products = new Map();
      if (year === firstYear) exportLines += count;
      headers.push([order, id(4, order), `LOAD-${order}`, 1, customer]);
      pointers.push([
        order,
        currentVersion,
        customer,
        status,
        visible,
        date,
        subtotal,
        subtotal,
        3,
        0,
      ]);
      for (let revision = 1; revision <= 3; revision++) {
        const version = currentVersion - 3 + revision;
        versions.push([
          version,
          id(5, version),
          order,
          revision,
          revision === 3 ? status : 1,
          revision === 3 ? visible : 1,
          revision === 1 ? customerIds[0] : customer,
          revision === 1 && n % 13 === 0 ? date.replace(/-\d\d 08:/, "-01 08:") : date,
          "{}",
          0,
          subtotal,
          subtotal,
          0,
          0,
          subtotal,
          0,
          "{}",
          "load-v1",
          "synthetic fixture",
        ]);
      }
      for (let item = 1; item <= count; item++, line++) {
        const sku = line % 5 === 0 ? 1 : line % 41 === 0 ? null : 2 + pick(skus - 1);
        const report = sku ?? skus + 1;
        for (let revision = 1; revision <= 3; revision++)
          details.push([
            id(6, line * 3 + revision),
            currentVersion - 3 + revision,
            order,
            item,
            sku,
            report,
            sku ? 0 : 1,
            1,
            fixturePrice,
            fixturePrice,
            "Synthetic item",
            "{}",
            0,
          ]);
        products.set(report, (products.get(report) ?? 0) + 1);
      }
      if (visible && status === 1) {
        const key = customer + mo;
        const c = customerMonth.get(key) ?? [1, customer, mo, 0, 0, 0];
        c[3] += subtotal;
        c[4]++;
        customerMonth.set(key, c);
        for (const [report, qty] of products) {
          const key = report + ":" + mo;
          const p = productMonth.get(key) ?? [1, report, mo, 0, 0, 0, 0];
          p[3] += qty * fixturePrice;
          p[4] += qty;
          p[5]++;
          productMonth.set(key, p);
        }
      }
    }
    await insert(pool, "sales_orders", "id,public_id,code,source,customer_id", headers);
    await insert(
      pool,
      "sales_order_versions",
      "id,public_id,order_id,revision,status,visible,customer_id,occurred_at,customer_snapshot,vat_enabled,line_subtotal,customer_subtotal,discrepancy,vat_amount,grand_total,calc_mode,field_provenance,calculation_version,reason",
      versions,
    );
    await insert(
      pool,
      "erp_order_current",
      "order_id,current_version_id,customer_id,status,visible,occurred_at,customer_subtotal,line_subtotal,revision,data_revision",
      pointers,
    );
    await pool.query(
      "UPDATE sales_orders h JOIN erp_order_current o ON o.order_id=h.id SET h.current_version_id=o.current_version_id,h.revision=o.revision WHERE h.id BETWEEN ? AND ?",
      [offset + 1, offset + headers.length],
    );
    await insert(
      pool,
      "sales_line_versions",
      "public_id,order_version_id,order_id,line_no,sales_item_id,report_key_id,stock_policy,qty,unit_price,line_total,name_snapshot,field_provenance,price_source",
      details,
    );
  }
  await insert(
    pool,
    "erp_customer_month",
    "generation_id,customer_id,month_start,customer_subtotal,order_count,data_revision",
    [...customerMonth.values()],
  );
  await insert(
    pool,
    "erp_product_month",
    "generation_id,report_key_id,month_start,line_subtotal,qty,order_count,data_revision",
    [...productMonth.values()],
  );
  return { from, customerIds, exportLines };
}

function histogram() {
  // Round upward to microseconds, then use 1% upper-bound buckets; memory is bounded by time range.
  const bins = new Map();
  let count = 0,
    max = 0;
  return {
    add(ms) {
      const bucket = Math.ceil(Math.log(Math.max(0.001, ms)) / Math.log(1.01));
      bins.set(bucket, (bins.get(bucket) ?? 0) + 1);
      count++;
      max = Math.max(ms, max);
    },
    summary() {
      const sorted = [...bins].sort(([a], [b]) => a - b);
      const percentile = (fraction) => {
        let cursor = Math.ceil(count * fraction);
        for (const [bucket, occurrences] of sorted)
          if ((cursor -= occurrences) <= 0) return Math.min(max, 1.01 ** bucket);
        return null;
      };
      return { count, p95: percentile(0.95), p99: percentile(0.99), max };
    },
  };
}

const interactiveConnections = 5;
const interactiveCaps = { read: 4, write: 2 };
const admissionQueueLimit = 20;

export function interactiveAdmission(observe = () => {}, timeoutMs = 5000) {
  const active = { read: 0, write: 0 };
  const queues = { read: [], write: [] };
  let total = 0;
  function dispatch() {
    for (const kind of ["write", "read"]) {
      while (
        total < interactiveConnections &&
        active[kind] < interactiveCaps[kind] &&
        queues[kind].length
      ) {
        const next = queues[kind].shift();
        clearTimeout(next.timer);
        total++;
        active[kind]++;
        observe(kind, active[kind], total, queues[kind].length);
        next.resolve(() => {
          active[kind]--;
          total--;
          dispatch();
        });
      }
    }
  }
  return async (kind, work) => {
    const release = await new Promise((resolve, reject) => {
      const queue = queues[kind];
      if (queue.length >= admissionQueueLimit) {
        reject(
          Object.assign(new Error("Interactive admission queue full"), { code: "POOL_QUEUE_FULL" }),
        );
        return;
      }
      const next = {
        resolve,
        timer: setTimeout(() => {
          queue.splice(queue.indexOf(next), 1);
          reject(
            Object.assign(new Error("Interactive admission timed out"), {
              code: "POOL_ACQUIRE_TIMEOUT",
            }),
          );
        }, timeoutMs),
      };
      queue.push(next);
      observe(kind, active[kind], total, queue.length);
      dispatch();
    });
    try {
      return await work();
    } finally {
      release();
    }
  };
}

function instrument(config) {
  const scope = new AsyncLocalStorage(),
    shapes = new Map(),
    metrics = new Map();
  const samples = (name) => {
    if (!metrics.has(name)) metrics.set(name, histogram());
    return metrics.get(name);
  };
  let retries = 0;
  const maxPending = { interactive: 0, jobs: 0 };
  const admission = { read: 0, write: 0, total: 0, queuedRead: 0, queuedWrite: 0 };
  const admit = interactiveAdmission((kind, active, total, queued) => {
    admission[kind] = Math.max(admission[kind], active);
    admission.total = Math.max(admission.total, total);
    const key = kind === "read" ? "queuedRead" : "queuedWrite";
    admission[key] = Math.max(admission[key], queued);
  });
  function lane(name, connectionLimit) {
    let pending = 0;
    const pool = createDbPool(
      { ...config, connectionLimit },
      {
        observer(event) {
          const request = scope.getStore();
          if (request && event.kind === "query") request.sqlMs += event.durationMs;
          if (request && event.kind === "pool") request.acquireMs += event.durationMs;
          if (event.kind === "retry") retries++;
          if (event.kind !== "query") {
            const phase =
              event.kind === "pool"
                ? name + "Acquire"
                : event.kind === "lock"
                  ? event.lockPhase === "acquire"
                    ? "lockAcquire"
                    : "lockRelease"
                  : event.kind;
            samples(phase).add(event.durationMs);
          }
          if (
            event.kind === "transaction" &&
            scope.getStore()?.op === "confirm" &&
            event.outcome === "ok"
          )
            scope.getStore().recordWriteTx(event.durationMs);
        },
      },
    );
    const acquire = pool.getConnection.bind(pool),
      wrapped = new WeakSet();
    pool.getConnection = async () => {
      maxPending[name] = Math.max(maxPending[name], ++pending);
      try {
        const conn = await acquire();
        if (!wrapped.has(conn)) {
          wrapped.add(conn);
          for (const method of ["query", "execute"]) {
            const execute = conn[method].bind(conn);
            conn[method] = async (sql, args) => {
              const request = scope.getStore(),
                start = performance.now();
              if (!request) return execute(sql, args);
              request.queries++;
              let rows = 0;
              try {
                const result = await execute(sql, args);
                rows = Array.isArray(result[0])
                  ? result[0].length
                  : Number(result[0].affectedRows ?? 0);
                return result;
              } finally {
                const event = scrubErpQuery({
                  fingerprint: typeof sql === "string" ? sql : sql.sql,
                  durationMs: performance.now() - start,
                  rows,
                  requestId: request.id,
                });
                const entry = shapes.get(event.fingerprint);
                if (entry) {
                  entry.count++;
                  entry.rows += event.rows;
                  entry.maxMs = Math.max(entry.maxMs, event.durationMs);
                } else if (shapes.size < 1024)
                  shapes.set(event.fingerprint, { count: 1, rows, maxMs: event.durationMs });
              }
            };
          }
        }
        return conn;
      } finally {
        pending--;
      }
    };
    return pool;
  }
  return {
    pool: lane("interactive", interactiveConnections),
    jobPool: lane("jobs", 1),
    admit(kind, work) {
      const start = performance.now();
      return admit(kind, () => {
        samples(kind + "Admission").add(performance.now() - start);
        return work();
      });
    },
    scope,
    samples,
    summary: () => ({
      metrics: Object.fromEntries([...metrics].map(([name, data]) => [name, data.summary()])),
      retries,
      maxPendingAcquisitions: maxPending,
      admission,
      fingerprints: Object.fromEntries(shapes),
    }),
  };
}

function exportInWorker(input) {
  return new Promise((resolve, reject) => {
    const child = fork(new URL("./erp-p1-load-export.mjs", import.meta.url), {
      env: {},
      execArgv: ["--max-old-space-size=64", "--max-semi-space-size=2"],
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    let result;
    child.once("message", (message) => {
      result = message;
    });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0 && result) resolve(result);
      else reject(new Error("ERP export worker failed"));
    });
    child.send(input, (error) => {
      if (error) {
        child.kill();
        reject(error);
      }
    });
  });
}

async function inspect(pool, path) {
  const [[{ version, packet, serverMaxConnections }]] = await pool.query(
    "SELECT VERSION() version, @@max_allowed_packet packet, @@max_connections serverMaxConnections",
  );
  const [[sizes]] = await pool.query(
    "SELECT SUM(data_length) dataBytes,SUM(index_length) indexBytes FROM information_schema.tables WHERE table_schema=DATABASE()",
  );
  const [rows] = await pool.query(
    "SHOW GLOBAL STATUS WHERE Variable_name IN ('Innodb_buffer_pool_reads','Innodb_data_read','Innodb_data_written','Innodb_row_lock_waits','Innodb_deadlocks','Innodb_history_list_length')",
  );
  let undo = null;
  try {
    const [[row]] = await pool.query(
      "SELECT COUNT count FROM information_schema.innodb_metrics WHERE NAME='trx_rseg_history_len'",
    );
    undo = Number(row?.count ?? 0);
  } catch (error) {
    if (
      ![
        "ER_TABLEACCESS_DENIED_ERROR",
        "ER_SPECIFIC_ACCESS_DENIED_ERROR",
        "ER_UNKNOWN_TABLE",
      ].includes(error.code)
    )
      throw error;
  }
  const { blocks, bavail } = await statfs(path);
  return {
    version,
    packet: Number(packet),
    serverMaxConnections: Number(serverMaxConnections),
    dataBytes: Number(sizes.dataBytes),
    indexBytes: Number(sizes.indexBytes),
    runnerDiskUsed: 1 - bavail / blocks,
    undoHistoryLength: undo,
    instanceCounters: Object.fromEntries(rows.map((row) => [row.Variable_name, Number(row.Value)])),
  };
}

async function checkedEvidence(pool) {
  const current =
    "erp_order_current o JOIN sales_orders h ON h.id=o.order_id JOIN sales_order_versions v ON v.id=h.current_version_id";
  const monthly = "DATE_FORMAT(DATE_ADD(v.occurred_at,INTERVAL 7 HOUR),'%Y-%m-01')";
  const active = "v.visible=1 AND v.status=1";
  const statements = [
    `SELECT COUNT(*) count FROM ${current} WHERE NOT (o.customer_id <=> v.customer_id) OR o.current_version_id<>v.id OR o.status<>v.status OR o.visible<>v.visible OR o.occurred_at<>v.occurred_at OR o.revision<>v.revision OR o.customer_subtotal<>v.customer_subtotal OR o.line_subtotal<>v.line_subtotal`,
    `SELECT ABS((SELECT COUNT(*) FROM sales_orders)-(SELECT COUNT(*) FROM erp_order_current)) count`,
    `WITH expected AS (SELECT v.customer_id id,${monthly} month,SUM(v.customer_subtotal) amount,COUNT(*) orders FROM ${current} WHERE ${active} GROUP BY v.customer_id,month)
     SELECT (SELECT COUNT(*) FROM expected e LEFT JOIN erp_customer_month m ON m.generation_id=1 AND m.customer_id=e.id AND m.month_start=e.month WHERE m.customer_id IS NULL OR m.customer_subtotal<>e.amount OR m.order_count<>e.orders)
          +(SELECT COUNT(*) FROM erp_customer_month m LEFT JOIN expected e ON e.id=m.customer_id AND e.month=m.month_start WHERE m.generation_id=1 AND e.id IS NULL AND (m.order_count<>0 OR m.customer_subtotal<>0)) count`,
    `WITH expected AS (SELECT l.report_key_id id,${monthly} month,SUM(l.line_total) amount,SUM(l.qty) qty,COUNT(DISTINCT o.order_id) orders FROM ${current} JOIN sales_line_versions l ON l.order_version_id=v.id WHERE ${active} GROUP BY l.report_key_id,month)
     SELECT (SELECT COUNT(*) FROM expected e LEFT JOIN erp_product_month m ON m.generation_id=1 AND m.report_key_id=e.id AND m.month_start=e.month WHERE m.report_key_id IS NULL OR m.line_subtotal<>e.amount OR m.qty<>e.qty OR m.order_count<>e.orders)
          +(SELECT COUNT(*) FROM erp_product_month m LEFT JOIN expected e ON e.id=m.report_key_id AND e.month=m.month_start WHERE m.generation_id=1 AND e.id IS NULL AND (m.order_count<>0 OR m.line_subtotal<>0 OR m.qty<>0)) count`,
    `SELECT COUNT(*) count FROM erp_stock_balances b LEFT JOIN
       (SELECT sales_item_id,SUM(delta) delta FROM stock_movements WHERE sales_item_id IS NOT NULL GROUP BY sales_item_id) l
       ON l.sales_item_id=b.sales_item_id WHERE b.generation_id=1 AND b.on_hand<>100000000+COALESCE(l.delta,0)`,
  ];
  let mismatches = 0;
  for (const sql of statements) {
    const [[row]] = await pool.query(sql);
    mismatches += Number(row.count);
  }
  return mismatches;
}

async function planEvidence(pool, from, to) {
  const patterns = {
    search: [
      "SELECT id FROM sales_items WHERE active=1 AND name_search LIKE ? ORDER BY name_search,id LIMIT 50",
      ["synthetic notebook%"],
    ],
    history: [
      "SELECT order_id FROM erp_order_current WHERE visible=1 AND occurred_at>=? AND occurred_at<? ORDER BY occurred_at DESC,order_id DESC LIMIT 51",
      [from, to],
    ],
    monthly: [
      "SELECT customer_id,customer_subtotal FROM erp_customer_month WHERE generation_id=1 AND month_start=?",
      [from],
    ],
  };
  const summary = {};
  for (const [name, [sql, params]] of Object.entries(patterns)) {
    const [[row]] = await pool.execute("EXPLAIN FORMAT=JSON " + sql, params);
    const tables = [];
    function visit(value) {
      if (!value || typeof value !== "object") return;
      if (value.table_name)
        tables.push({
          key: value.key ?? null,
          access: value.access_type,
          estimatedRows: value.rows ?? value.rows_examined_per_scan ?? null,
          keyParts: value.used_key_parts ?? [],
        });
      for (const child of Object.values(value)) visit(child);
    }
    visit(JSON.parse(Object.values(row)[0]));
    summary[name] = tables;
  }
  return summary;
}

function beforeDatabase() {
  assertTestDatabaseTarget({
    host: process.env.BIBI_TEST_DB_HOST || "127.0.0.1",
    database: "bibi_test_0123456789abcdef",
  });
}

async function backupMeasurement(fixture, output, version) {
  if (!output) return { status: "not-run" };
  const flavor = version.includes("MariaDB") ? "mariadb" : "mysql";
  // The repository's Docker bridge is pinned to each test container's native port.
  // Never use it for arbitrary loopback servers.
  const expected =
    flavor === "mysql"
      ? [33385, "bibi-erp-review-mysql8413"]
      : [33384, "bibi-auth-test-mariadb-20261104"];
  const container = process.env.BIBI_TEST_DB_CONTAINER || "bibi-auth-test-mariadb-20261104";
  if (
    fixture.dbConfig.port !== expected[0] ||
    container !== expected[1] ||
    (process.env.BIBI_TEST_DB_FLAVOR || "mariadb") !== flavor
  )
    return { status: "unverified" };
  const { host, database } = fixture.dbConfig;
  assertTestDatabaseTarget({ host, database });
  const directory = await mkdtemp(output + ".dump-"),
    dump = directory + "/fixture.sql";
  try {
    await runNativeTool(
      "docker",
      [
        "exec",
        container,
        "sh",
        "-c",
        'MYSQL_PWD="${MYSQL_ROOT_PASSWORD:?missing test credential}" exec "$@"',
        "load-dump",
        flavor === "mysql" ? "mysqldump" : "mariadb-dump",
        "--user=root",
        "--single-transaction",
        "--quick",
        "--skip-comments",
        database,
      ],
      { outputFile: dump, maxBytes: 2 * 1024 ** 3 },
    );
    return { status: "measured", bytes: (await stat(dump)).size };
  } catch {
    return { status: "unverified" };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function run(options, verify) {
  beforeDatabase();
  const shape = verify
    ? seedShape(60, 600, 20, 10, 1, 20261213)
    : describeSeed(options.scale, options.years, options.seed);
  if (!verify && (!Number.isSafeInteger(options.seconds) || options.seconds < 1 || !options.output))
    throw new Error("Positive seconds and a private output path are required");
  const cwd = new URL("../", import.meta.url);
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  if (!verify && git("status", "--porcelain", "--untracked-files=no"))
    throw new Error("ERP load evidence requires a clean tracked worktree");
  const measurement = verify
    ? null
    : { revision: git("rev-parse", "HEAD"), startedAt: new Date().toISOString() };
  const output = verify ? null : options.output,
    directory = output ? dirname(output) : ".";
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const receipt = output ? await open(output, "wx", 0o600) : null,
    cleanup = [];
  const after = (fn) => cleanup.push(fn);
  try {
    const fixture = await createErpFixture({ after });
    const startedSeed = performance.now();
    const seed = await seedDatabase(fixture.pool, shape);
    const seedMs = performance.now() - startedSeed;
    const endSetupPool = fixture.pool.end.bind(fixture.pool);
    let setupClosed;
    fixture.pool.end = () => (setupClosed ??= endSetupPool());
    await fixture.pool.end();
    const instrumented = instrument(fixture.dbConfig);
    const collector = createDbPool({ ...fixture.dbConfig, connectionLimit: 1 });
    after(() => collector.end());
    after(() => instrumented.pool.end());
    after(() => instrumented.jobPool.end());
    const ctx = { ...fixture, pool: instrumented.pool };
    const result = await exercise({
      ctx,
      fixture,
      seed,
      seedMs,
      shape,
      instrumented,
      collector,
      directory,
      output,
      seconds: verify ? 1 : options.seconds,
      verify,
    });
    if (measurement) {
      if (
        git("rev-parse", "HEAD") !== measurement.revision ||
        git("status", "--porcelain", "--untracked-files=no")
      )
        throw new Error("ERP load worktree changed during measurement");
      result.measurement = { ...measurement, finishedAt: new Date().toISOString() };
      await receipt.writeFile(JSON.stringify(result, null, 2) + "\n");
    }
    return result;
  } catch (error) {
    const code = /^[A-Z0-9_]+$/.test(error?.code ?? "") ? error.code : "LOAD_FAILED";
    await receipt?.writeFile(
      JSON.stringify(
        {
          ok: false,
          seed: shape,
          requestedSeconds: options.seconds,
          gates: { hostCapacity: "blocked" },
          error: code,
        },
        null,
        2,
      ) + "\n",
    );
    throw error;
  } finally {
    try {
      for (const close of cleanup.slice(1).reverse()) await close();
      await cleanup[0]?.();
    } finally {
      await receipt?.close();
    }
  }
}

async function exercise({
  ctx,
  fixture,
  seed,
  seedMs,
  shape,
  instrumented,
  collector,
  directory,
  output,
  seconds,
  verify,
}) {
  const { scope, samples } = instrumented;
  const monitorBefore = await inspect(collector, directory);
  const backup = await backupMeasurement(fixture, output, monitorBefore.version);
  const mismatchesBefore = await checkedEvidence(collector);
  const plans = await planEvidence(collector, seed.from, to);
  const read = (fn) =>
    instrumented.admit("read", () => withErpRead(ctx, ctx.actor, ctx.config.jwtSecret, fn));
  const pick = random(shape.seed ^ 0xe9),
    errors = {},
    concurrency = { import: 0, export: 0 };
  const max = { import: 0, export: 0 },
    queryCounts = new Map();
  let maxConcurrentJobs = 0;
  let requestId = 0,
    importChunks = 0,
    exportBytes = 0,
    exported = 0,
    mismatch = 0;
  let exportTargetMs = null,
    exportPeak = 0,
    exportWorker = null,
    writeChecks = 0;
  const cpu = process.cpuUsage(),
    peakRssStart = process.resourceUsage().maxRSS * 1024;
  const windows = new Map();
  let windowStart = null;
  const record = (op, start, elapsed) => {
    const baseline = windowStart === null;
    samples(baseline && budgets[op] ? op + "Baseline" : op).add(elapsed);
    if (!baseline && budgets[op]) {
      const name = `${op}:${Math.floor(Math.max(0, start - windowStart) / 300000)}`;
      if (!windows.has(name)) windows.set(name, histogram());
      windows.get(name).add(elapsed);
    }
  };
  const track = async (op, work, lines = 0) => {
    const start = performance.now();
    const request = {
      op,
      id: String(++requestId),
      queries: 0,
      sqlMs: 0,
      acquireMs: 0,
      recordWriteTx: (elapsed) => record("writeTx", start, elapsed),
    };
    try {
      const value = await scope.run(request, work);
      const elapsed = performance.now() - start;
      if (request.sqlMs > 0) {
        const baseline = windowStart === null;
        const name = op === "websiteBaseline" ? "website" : op;
        const phase = baseline ? "Baseline" : "Workload";
        samples(name + "Sql" + phase).add(request.sqlMs);
        samples(name + "Acquire" + phase).add(request.acquireMs);
      }
      record(op, start, elapsed);
      return value;
    } catch (error) {
      const candidate = error?.code;
      const code =
        typeof candidate === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(candidate)
          ? candidate
          : "UNCLASSIFIED";
      errors[op + ":" + code] = (errors[op + ":" + code] ?? 0) + 1;
      if (verify || code === "ECONNREFUSED" || code === "ENOSPC") throw error;
      return null;
    } finally {
      const key = op === "confirm" ? op + ":" + lines : op;
      if (!queryCounts.has(key)) queryCounts.set(key, histogram());
      queryCounts.get(key).add(request.queries);
    }
  };
  const website = createContentPublicService(ctx.pool, ctx.clock);
  const filter = { from: seed.from, to, visible: true };
  const window = { from: `${2026 - shape.years}-01-01`, to: `${2027 - shape.years}-01-01` };
  const doSearch = () => {
    const sku = pick(5) ? 1 + pick(shape.skus) : 1;
    return read((c) =>
      searchSkus(
        c,
        pick(2)
          ? { limit: 50, barcode: String(sku).padStart(13, "0") }
          : { limit: 50, prefix: "synthetic notebook" },
      ),
    );
  };
  const doPrice = () =>
    read((c) =>
      resolvePrices(c, seed.customerIds[pick(2) ? 0 : pick(shape.customers)], [
        "1",
        String(1 + pick(shape.skus)),
      ]),
    );
  const doHistory = () => read((c) => listHistory(c, { ...filter, limit: 50, cursor: null }));
  const doMonthly = () =>
    read((c) =>
      readMonthly(c, {
        ...window,
        basis: pick(2) ? "customer" : "product",
      }),
    );
  const confirm = async () => {
    const lines = Array.from({ length: [1, 10, 25][pick(3)] }, () => {
      const sku = String(pick(5) ? 2 + pick(shape.skus - 1) : 1);
      return {
        salesItemId: sku,
        reportKeyId: sku,
        qty: "1",
        unitPrice: String(fixturePrice),
        stockPolicy: "mapped",
      };
    });
    const next = {
      customerId: seed.customerIds[pick(2) ? 0 : pick(shape.customers)],
      occurredAt: "2026-01-02T08:00:00.000Z",
      status: "confirmed",
      visible: true,
      lines,
    };
    const request = {
      kind: "sale",
      key: randomUUID(),
      action: "confirm",
      documentId: randomUUID(),
      expectedRevision: 0,
      reason: "Synthetic load",
    };
    const result = await track(
      "confirm",
      () =>
        instrumented.admit("write", () =>
          applyTransition(
            ctx,
            ctx.actor,
            {
              ...request,
              payloadHash: transitionPayloadHash(request, next),
            },
            next,
          ),
        ),
      lines.length,
    );
    if (!result) return;
    const [[evidence]] = await collector.execute(
      `SELECT COUNT(*) count FROM erp_operations p JOIN erp_order_current c ON c.order_id=p.order_id
       JOIN erp_customer_month m ON m.generation_id=1 AND m.customer_id=c.customer_id AND m.month_start='2026-01-01'
       JOIN erp_aggregate_control a ON a.id=1
       WHERE p.public_id=? AND p.data_revision=c.data_revision AND m.data_revision>=p.data_revision AND a.data_revision>=p.data_revision`,
      [result.operationId],
    );
    writeChecks++;
    if (Number(evidence.count) !== 1) mismatch++;
  };
  const job = async (kind, work) => {
    if (concurrency.import + concurrency.export !== 0)
      throw new Error("Concurrent job limit exceeded");
    max[kind] = Math.max(max[kind], ++concurrency[kind]);
    maxConcurrentJobs = Math.max(maxConcurrentJobs, concurrency.import + concurrency.export);
    try {
      return await track(kind, work);
    } finally {
      concurrency[kind]--;
    }
  };
  const importBatch = () =>
    job("import", async () => {
      const workbook = source({ extraOrders: verify ? 20 : 100 });
      await stageWorkbook({ ...ctx, pool: instrumented.jobPool }, ctx.actor, workbook, {
        chunkSize: 250,
        onCheckpoint: () => {
          importChunks++;
        },
      });
    });
  const doExport = () =>
    job("export", async () => {
      const start = performance.now();
      const result = await exportInWorker({
        database: fixture.dbConfig,
        actor: ctx.actor,
        cursorSecret: ctx.config.jwtSecret,
        now: +ctx.clock.now(),
        range: window,
      });
      const wallMs = performance.now() - start;
      if (result.pid === process.pid) throw new Error("ERP export was not isolated");
      exportWorker = { ...result, wallMs };
      exportTargetMs =
        result.targetMs === null ? null : result.targetMs + Math.max(0, wallMs - result.actualMs);
      exportPeak = result.peakRssBytes;
      exportBytes = result.bytes;
      exported = result.count;
      if (exported !== seed.exportLines) mismatch++;
    });
  const ordinary = [
    ["search", doSearch],
    ["price", doPrice],
    ["history", doHistory],
    ["monthly", doMonthly],
  ];
  const publicRead = () => instrumented.admit("read", () => website.listProducts());
  const runLoop = async (work, end, pause) => {
    do {
      await work();
      if (performance.now() < end) await delay(pause);
    } while (performance.now() < end);
  };
  const phase = async (duration, withJobs) => {
    const start = performance.now(),
      end = start + duration * 1000;
    const check = () => performance.now() < end;
    const work = Array.from({ length: 20 }, (_, worker) => {
      let step = worker;
      return runLoop(
        async () => {
          const slot = step++ % 12;
          if (slot === 11 || (verify && withJobs && step === 1)) await confirm();
          else await track(...ordinary[slot % ordinary.length]);
        },
        end,
        25,
      );
    });
    work.push(runLoop(() => track(withJobs ? "website" : "websiteBaseline", publicRead), end, 50));
    if (withJobs) {
      work.push(
        (async () => {
          await doExport();
          do {
            await importBatch();
            if (check()) await delay(Math.min(5000, Math.max(0, end - performance.now())));
          } while (check());
        })(),
      );
    }
    const settled = await Promise.allSettled(work);
    const failure = settled.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
    return (performance.now() - start) / 1000;
  };
  const cold = {};
  for (const [op, work] of [...ordinary, ["website", publicRead]]) {
    const start = performance.now();
    await track(op + "Cold", work);
    cold[op] = performance.now() - start;
  }
  const baselineSeconds = await phase(verify ? 0 : Math.min(seconds, 60), false);
  windowStart = performance.now();
  const actualSeconds = await phase(seconds, true);
  const mismatches = mismatchesBefore + mismatch + (await checkedEvidence(collector));
  const monitorAfter = await inspect(collector, directory),
    metrics = instrumented.summary();
  const operations = Object.fromEntries(
    [...Object.keys(budgets), "website", "websiteBaseline", "import", "export"].map((kind) => [
      kind,
      samples(kind).summary(),
    ]),
  );
  const baselineOperations = Object.fromEntries(
    Object.keys(budgets).map((kind) => [kind, samples(kind + "Baseline").summary()]),
  );
  const p95 = Object.fromEntries(
    Object.entries(operations).map(([kind, data]) => [kind, data.p95]),
  );
  const operationBudgets = Object.fromEntries(
    Object.entries(budgets).map(([kind, [p95Limit, p99Limit]]) => {
      const { count, p95: p, p99 } = operations[kind];
      return [kind, count > 0 && p <= p95Limit && (p99Limit === undefined || p99 <= p99Limit)];
    }),
  );
  const websiteRegression = p95.websiteBaseline ? p95.website / p95.websiteBaseline - 1 : null;
  const gates = {
    duration: seconds >= 1800 && actualSeconds >= 1800,
    ...operationBudgets,
    website: p95.website !== null && websiteRegression !== null && websiteRegression <= 0.1,
    export: exportTargetMs !== null && exportTargetMs <= 30000 && exportPeak <= 128 * 1024 ** 2,
    aggregates: writeChecks > 0 && mismatches === 0,
    errors: Object.keys(errors).length === 0,
    jobs:
      maxConcurrentJobs === 1 &&
      max.import === 1 &&
      max.export === 1 &&
      importChunks > 0 &&
      exported > 0,
    backupEvidence: backup.status === "measured",
    hostCapacity: "blocked",
  };
  const verified = gates.aggregates && gates.jobs && gates.errors;
  const result = {
    ok: verify ? verified : Object.values(gates).every((gate) => gate === true),
    measurementBoundary: "service calls; not HTTP or UI",
    p95,
    mismatches,
    seed: shape,
    seedMs,
    requestedSeconds: seconds,
    actualSeconds,
    baselineSeconds,
    coldMs: cold,
    operations,
    baselineOperations,
    budgets,
    gates,
    errors,
    writeChecks,
    websiteRegression,
    maxConcurrentImportWriters: max.import,
    maxConcurrentExports: max.export,
    maxConcurrentJobs,
    poolLimits: {
      interactive: interactiveConnections,
      interactiveCaps,
      jobs: 1,
      collector: 1,
      dbQueuePerPool: admissionQueueLimit,
      verifiedHostQuota: null,
    },
    importChunks,
    exported,
    exportBytes,
    exportTargetMs,
    exportProcessPeakBytes: exportPeak,
    exportWorker,
    hostPlanning: {
      capacity: "blocked",
      cpuCores: 1,
      maxUserConnections: null,
      backupRestoreDiskHeadroom:
        shape.lineVersions > 5000000 ? "verification-required" : "not-assessed",
    },
    resource: {
      cpuMicros: process.cpuUsage(cpu),
      peakRssStart,
      peakRssBytes: process.resourceUsage().maxRSS * 1024,
      before: monitorBefore,
      after: monitorAfter,
      backup,
    },
    db: metrics,
    plans,
    queriesPerRequest: Object.fromEntries(
      [...queryCounts].map(([name, bins]) => [name, bins.summary()]),
    ),
    fiveMinuteWindows: Object.fromEntries(
      [...windows].map(([name, bins]) => [name, bins.summary()]),
    ),
    alerts: {
      p95OverBudgetThreeWindows: Object.keys(budgets).filter((op) => {
        const fullWindows = Math.floor(seconds / 300);
        let run = 0;
        for (let i = 0; i < fullWindows; i++) {
          const p95 = windows.get(`${op}:${i}`)?.summary().p95;
          run = p95 > budgets[op][0] ? run + 1 : 0;
          if (run >= 3) return true;
        }
        return false;
      }),
      indexDataRatioAboveTwo: monitorAfter.indexBytes > 2 * monitorAfter.dataBytes,
      runnerDiskAbove70Percent: monitorAfter.runnerDiskUsed > 0.7,
      archiveReview:
        shape.lineVersions > 5000000 || Object.values(gates).some((gate) => gate !== true),
    },
  };
  return result;
}

export function runErpLoad(options) {
  return withErpP1RunLock(() => run(options, false));
}

async function main() {
  const { values } = parseArgs({
    options: {
      scale: { type: "string" },
      years: { type: "string" },
      seconds: { type: "string" },
      seed: { type: "string" },
      output: { type: "string" },
      "verify-harness": { type: "boolean" },
    },
  });
  const verify = Boolean(values["verify-harness"]);
  if (verify && Object.keys(values).length !== 1)
    throw new Error("Harness verification takes no other options");
  const options = {
    scale: Number(values.scale),
    years: Number(values.years),
    seconds: Number(values.seconds),
    seed: Number(values.seed),
    output: values.output,
  };
  const result = await (verify ? withErpP1RunLock(() => run(options, true)) : runErpLoad(options));
  console.log(result.ok ? (verify ? "ERP_LOAD_HARNESS_OK" : "ERP_LOAD_OK") : "ERP_LOAD_BLOCKED");
  if (verify) console.log(JSON.stringify(result));
  else
    console.log(
      JSON.stringify({ p95: result.p95, mismatches: result.mismatches, gates: result.gates }),
    );
  if (!result.ok) process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.sql ? (error.code ?? "Database operation failed") : error.message);
    process.exitCode = 1;
  });
}
