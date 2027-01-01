import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { createErpFixture } from "../backend/test/helpers/erp.mjs";
import { xlsx } from "../backend/dist/erp/reports/excel.js";
import { templates, priceTemplate } from "../backend/dist/erp/sheet-import/sheet.js";
import { readJob } from "../backend/dist/erp/excel-jobs/reader.js";
import { migrateExcel } from "../backend/dist/erp/excel-jobs/schema.js";
import { partSize } from "../backend/dist/erp/excel-jobs/store.js";

assert.deepEqual(process.argv.slice(2), ["--fixture", "isolated"]);
assert.equal(process.env.BIBI_TEST_DB_HOST || "127.0.0.1", "127.0.0.1");
assert.equal(process.env.BIBI_TEST_DB_PORT || "33384", "33384");
const sha = (b) => createHash("sha256").update(b).digest("hex");
const now = () => performance.now();
const elapsed = (start) => Math.round(now() - start);
const report = (data) =>
  console.log(JSON.stringify({ ...data, maxRssKiB: process.resourceUsage().maxRSS }));
const sizes = { customers: 500, items: 500, prices: 500, sales: 50, stock: 500 };
const make = (n, row) => Array.from({ length: n }, (_, i) => row(i));
function workbook(kind, rows) {
  const { sheet, headers } =
    templates[kind] ??
    (kind === "prices" ? priceTemplate : { sheet: "Nhập kho", headers: ["Mã SKU", "Số lượng"] });
  return xlsx({ [sheet]: [headers, ...rows] });
}
const customer = (i) => ["K" + i, "Lan " + sha(String(i)).slice(0, 24), "Cá nhân", "Có"];
const after = [];
async function run() {
  process.env.ERP_EXCEL_LIMITS = JSON.stringify(sizes);
  const directory = await mkdtemp(join(tmpdir(), "excel-bench-"));
  process.env.ERP_EXCEL_DIRECTORY = directory;
  after.push(() => rm(directory, { recursive: true, force: true }));
  const f = await createErpFixture({ after: (fn) => after.push(fn) });
  const c = await f.pool.getConnection();
  try {
    await migrateExcel(c);
  } finally {
    c.release();
  }
  const { admin, anonymous } = await f.http();
  const base = "/api/erp/excel-jobs";
  const locks = [];
  const connect = f.pool.getConnection.bind(f.pool);
  f.pool.getConnection = async () => {
    const db = await connect();
    const query = db.query.bind(db);
    let acquired, transaction;
    db.query = async (sql, ...args) => {
      const start = now();
      const result = await query(sql, ...args);
      if (String(sql).includes("GET_LOCK(CONCAT('bibi-rbac:")) {
        assert.equal(Number(result[0][0].acquired), 1);
        acquired = now();
        transaction = { waitMs: elapsed(start) };
        locks.push(transaction);
      }
      if (acquired && String(sql).includes("RELEASE_LOCK")) transaction.holdMs = elapsed(acquired);
      return result;
    };
    let begin;
    for (const method of ["beginTransaction", "commit", "rollback"]) {
      const call = db[method].bind(db);
      db[method] = async () => {
        if (method === "beginTransaction") begin = now();
        const result = await call();
        if (transaction && method !== "beginTransaction")
          Object.assign(transaction, { method, transactionMs: elapsed(begin) });
        return result;
      };
    }
    return db;
  };
  const lengths = [];
  async function sample() {
    const measure = async (call) => {
      const start = now();
      await call();
      return elapsed(start);
    };
    lengths.push(
      await Promise.all([
        measure(() => admin("/api/erp/customers")),
        measure(() => anonymous("/api/public/posts")),
      ]),
    );
    await pause(10);
  }
  function p95() {
    const n = lengths.length;
    const quantile = (i) => lengths.map((x) => x[i]).sort((a, b) => a - b)[Math.ceil(0.95 * n) - 1];
    const stats = { n, erp: quantile(0), public: quantile(1) };
    lengths.length = 0;
    return stats;
  }
  async function stage(kind, rows, target) {
    const bytes = workbook(kind, rows);
    const start = now();
    let job = await admin(base, {
      body: { key: randomUUID(), kind, size: bytes.length, sha256: sha(bytes), target },
    });
    const url = base + "/" + job.id;
    for (const i of job.missingParts) {
      const rawBody = bytes.subarray(i * partSize, (i + 1) * partSize);
      await admin(url + "/parts/" + i + "?sha256=" + sha(rawBody), {
        method: "PUT",
        contentType: "application/octet-stream",
        rawBody,
      });
    }
    const uploadMs = elapsed(start),
      check = now();
    do {
      job = await admin(url + "/validate", { body: {} });
    } while (job.state === "validating");
    assert.equal(job.state, "ready");
    const validateMs = elapsed(check);
    return async () => {
      const write = now();
      const { status, data } = await admin(url + "/commit", {
        status: null,
        body: { key: randomUUID(), previewVersion: job.previewVersion },
      });
      report({
        kind,
        n: rows.length,
        uploadMs,
        validateMs,
        commitMs: elapsed(write),
        status,
        count: data.count,
      });
      if (status === 200) assert.equal(data.count, rows.length);
      return status;
    };
  }
  await sample();
  p95();
  for (const [kind, n] of Object.entries(sizes)) {
    const skus = kind === "stock" ? await f.rows("SELECT code FROM sales_items ORDER BY id") : [];
    const row = {
      customers: customer,
      items: (i) => ["S" + i, "Sổ", "Cuốn", "12345", "000" + i],
      prices: (i) => ["S" + i, "K0", "11000"],
      sales: (i) => ["B" + i, "2026-12-31", "K0", "Có", "S" + i, "2", "11000", ""],
      stock: (i) => [skus[i].code, "7"],
    }[kind];
    const target =
      kind === "stock"
        ? {
            action: "create",
            day: "2026-12-31",
            formId: randomUUID(),
            notes: "",
            reason: "Nhập kho",
            lines: [],
          }
        : null;
    for (let i = 0; i < 40; i++) await sample();
    const baseline = p95();
    locks.length = 0;
    let active = true;
    await Promise.all([
      (async () => {
        do {
          await sample();
        } while (active);
      })(),
      stage(kind, make(n, row), target)
        .then((commit) => commit())
        .then((status) => assert.equal(status, 200))
        .finally(() => (active = false)),
    ]);
    report({ kind, baseline, during: p95(), locks });
    assert.equal(locks.length, 1);
    assert.equal(locks[0].method, "commit");
  }
  const writers = await Promise.all(
    ["A", "B"].map((prefix) =>
      stage(
        "customers",
        make(100, (i) => customer(prefix + i)),
      ),
    ),
  );
  locks.length = 0;
  const statuses = await Promise.all(writers.map((commit) => commit()));
  report({ statuses, locks });
  assert.deepEqual(statuses.sort(), [200, 409]);
}
try {
  await run();
} finally {
  for (const cleanup of after.reverse()) await cleanup();
}
for (const n of [500, 1000, 2000, 15000, 50000]) {
  const bytes = workbook("customers", make(n, customer));
  const start = now();
  const grid = await readJob("customers", bytes);
  report({ parserRows: grid.rows.length, bytes: bytes.length, parseMs: elapsed(start) });
  assert.equal(grid.rows.length, n);
  assert.equal(grid.errors.length, 0);
  if (n === 50000) assert.ok(bytes.length > 1048576);
}
