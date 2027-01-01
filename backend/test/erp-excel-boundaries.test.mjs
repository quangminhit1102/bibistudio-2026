import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { createErpFixture } from "./helpers/erp.mjs";
import { allow, limits, maxBytes } from "../dist/erp/excel-jobs/policy.js";
import { readJob } from "../dist/erp/excel-jobs/reader.js";
import { migrateExcel } from "../dist/erp/excel-jobs/schema.js";
import { openJob, partSize } from "../dist/erp/excel-jobs/store.js";
import { xlsx } from "../dist/erp/reports/excel.js";
import { templates } from "../dist/erp/sheet-import/sheet.js";

const sha = (s) => createHash("sha256").update(s).digest("hex");

test("trần theo loại và tắt cờ", (t) => {
  const old = process.env.ERP_EXCEL_LIMITS;
  t.after(() => {
    if (old === undefined) delete process.env.ERP_EXCEL_LIMITS;
    else process.env.ERP_EXCEL_LIMITS = old;
  });
  delete process.env.ERP_EXCEL_LIMITS;
  assert.deepEqual(limits(), {});
  const caps = { customers: 500, items: 1000, sales: 2000, prices: 15000, stock: 50000 };
  process.env.ERP_EXCEL_LIMITS = JSON.stringify(caps);
  for (const [kind, limit] of Object.entries(caps)) {
    allow(kind, limit - 1);
    allow(kind, limit);
    assert.throws(() => allow(kind, limit + 1), { status: 413, code: "EXCEL_ROW_LIMIT" });
  }
  process.env.ERP_EXCEL_LIMITS = JSON.stringify({
    customers: 50001,
    items: 0,
    prices: 1.5,
    sales: "500",
  });
  assert.deepEqual(limits(), {});
  for (const kind of Object.keys(caps))
    assert.throws(() => allow(kind), { status: 404, code: "EXCEL_DISABLED" });
});

test("quota reservations at 20 MB ±1 byte", async (t) => {
  assert.equal(maxBytes, 20_000_000);
  assert.equal(partSize, 524288);
  const f = await createErpFixture(t);
  const c = await f.pool.getConnection();
  try {
    await migrateExcel(c);
    const reserve = (size) =>
      openJob(c, {
        actor: f.actor.principal.id,
        kind: "customers",
        size,
        key: randomUUID(),
        sha256: sha(String(size)),
      });
    for (const n of [maxBytes - 1, maxBytes]) {
      const job = await reserve(n);
      assert.equal(job.size, n);
      assert.equal(job.missingParts.length, Math.ceil(n / partSize));
    }
    await assert.rejects(reserve(maxBytes + 1), { status: 413, code: "EXCEL_TOO_LARGE" });
    assert.equal(await f.scalar("SELECT COUNT(*) FROM excel_jobs"), "2");
  } finally {
    c.release();
  }
});

test("original row numbers across batch boundaries and a workbook over 1 MiB", async () => {
  const { sheet, headers } = templates.customers;
  for (const count of [499, 500, 501, 999, 1000, 1001, 1999, 2000, 2001, 15000, 50000]) {
    const rows = Array.from({ length: count }, (_, i) => [
      "K" + i,
      "Lan " + sha(String(i)).slice(0, 24),
      "Cá nhân",
      "Có",
    ]);
    const bytes = xlsx({ [sheet]: [headers, ...rows] });
    if (count === 50000) assert.ok(bytes.length > 1048576);
    const grid = await readJob("customers", bytes);
    assert.equal(grid.errors.length, 0);
    assert.equal(grid.rows.length, count);
    assert.equal(grid.rows.at(-1).row, count + 1);
    assert.equal(grid.rows.at(-1).values[0], "K" + (count - 1));
  }
});
