import { randomUUID } from "node:crypto";
import { createDbPool } from "../backend/dist/db/pool.js";
import { withErpRead } from "../backend/dist/erp/read/context.js";
import { captureExport, readExportChunk } from "../backend/dist/erp/read/export.js";
import { historyFilterHash } from "../backend/dist/erp/read/history.js";
import { withErpWrite } from "../backend/dist/erp/transaction.js";
import { assertTestDatabaseTarget } from "./test-database.mjs";

const started = performance.now();

async function run({ database, actor, cursorSecret, now, range }) {
  assertTestDatabaseTarget(database);
  const databaseWork = { queries: 0, sqlMs: 0, acquireMs: 0, retries: 0 };
  const pool = createDbPool(
    { ...database, connectionLimit: 1 },
    {
      observer(event) {
        if (event.kind === "query") {
          databaseWork.queries++;
          databaseWork.sqlMs += event.durationMs;
        }
        if (event.kind === "pool") databaseWork.acquireMs += event.durationMs;
        if (event.kind === "retry") databaseWork.retries++;
      },
    },
  );
  const ctx = {
    pool,
    clock: { now: () => new Date(now + performance.now() - started) },
    contentCapability: { requiredMin: 9, compatibleMax: 9, migrateTarget: 9, erpWrites: true },
  };
  const jobId = randomUUID();
  const pageLimit = 500;
  const pages = { count: 0, maxRows: 0, maxHeapGrowthBytes: 0, maxExternalGrowthBytes: 0 };
  let id,
    cursor = null,
    count = 0,
    bytes = 0,
    targetMs = null;
  try {
    const [insert] = await pool.execute(
      "INSERT INTO erp_jobs(public_id,kind,owner_id,filter_snapshot)VALUES(?,1,?,?)",
      [jobId, actor.principal.id, JSON.stringify(range)],
    );
    id = insert.insertId;
    await withErpWrite(ctx, actor, "reports.view", (c) =>
      captureExport(c, { jobId, filterHash: historyFilterHash(range) }),
    );
    do {
      const before = process.memoryUsage();
      const page = await withErpRead(ctx, actor, cursorSecret, (c) =>
        readExportChunk(c, jobId, cursor),
      );
      if (page.rows.length > pageLimit) throw new Error("Export page exceeds limit");
      for (const row of page.rows) bytes += Buffer.byteLength(JSON.stringify(row)) + 1;
      const after = process.memoryUsage();
      pages.count++;
      pages.maxRows = Math.max(pages.maxRows, page.rows.length);
      pages.maxHeapGrowthBytes = Math.max(
        pages.maxHeapGrowthBytes,
        after.heapUsed - before.heapUsed,
      );
      pages.maxExternalGrowthBytes = Math.max(
        pages.maxExternalGrowthBytes,
        after.external - before.external,
      );
      count += page.rows.length;
      if (count >= 42160 && targetMs === null) targetMs = performance.now() - started;
      cursor = page.nextCursor;
    } while (cursor !== null);
  } finally {
    try {
      if (id !== undefined) {
        await pool.execute("DELETE FROM export_order_refs WHERE job_id=?", [id]);
        await pool.execute("DELETE FROM erp_jobs WHERE id=?", [id]);
      }
    } finally {
      await pool.end();
    }
  }
  return {
    count,
    bytes,
    pid: process.pid,
    pageLimit,
    pages,
    targetMs,
    actualMs: performance.now() - started,
    peakRssBytes: process.resourceUsage().maxRSS * 1024,
    databaseWork,
  };
}

process.once("message", async (input) => {
  try {
    const result = await run(input);
    process.send(result, () => process.disconnect());
  } catch {
    process.exitCode = 1;
    process.disconnect();
  }
});
