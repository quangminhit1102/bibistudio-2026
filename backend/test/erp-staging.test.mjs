import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createErpFixture } from "./helpers/erp.mjs";
import { domainFixture, domainSheets as s } from "./fixtures/erp-workbooks.mjs";
import { mapWorkbook } from "../dist/erp/import/mapping.js";
import { preflightWorkbook } from "../dist/erp/import/preflight.js";
import { identityCandidates } from "../dist/erp/import/identity.js";
import { stageWorkbook } from "../dist/erp/import/staging.js";
function input() {
  const f = domainFixture(),
    mapped = mapWorkbook(f.workbook, f.approval);
  assert.deepEqual(mapped.issues, []);
  return {
    approval: f.approval,
    mapped,
    workbook: f.workbook,
    preflight: preflightWorkbook(f.workbook),
    manifest: {
      datasetId: randomUUID(),
      sourceSha256: f.workbook.sha256,
      sourceVersion: "approved-v1",
      mappingVersion: mapped.provenance.mappingVersion,
      importerVersion: "i1",
      approvalRef: "Minh/manifest/v1",
      rows: identityCandidates(mapped).map((r) => ({
        ...r,
        businessId: r.businessId ?? randomUUID(),
      })),
    },
  };
}
const run = (f, i, options) => stageWorkbook(f, f.actor, i, options);
test("raw cell payloads remain frozen when a caller mutates input between checkpoints", async (t) => {
  const f = await createErpFixture(t),
    i = input(),
    cell = {
      sheet: "zzz",
      address: "A1",
      type: "inlineStr",
      value: "original",
      rawPartHash: "a".repeat(64),
    };
  i.workbook.cells.push(cell);
  await run(f, i, {
    onCheckpoint() {
      cell.value = "mutated";
    },
  });
  assert.equal(
    await f.scalar(
      "SELECT JSON_UNQUOTE(JSON_EXTRACT(payload,'$.value')) FROM import_rows WHERE sheet='zzz'",
    ),
    "original",
  );
});
test("reused lineage cannot carry visible evidence into a newly hidden source file", async (t) => {
  const f = await createErpFixture(t),
    i = input();
  await run(f, i);
  const next = structuredClone(i);
  next.workbook.sha256 = "c".repeat(64);
  next.workbook.cells.find((c) => c.sheet === s.orders && c.address === "E2").value = "0";
  next.mapped = mapWorkbook(next.workbook, next.approval);
  assert.deepEqual(next.mapped.issues, []);
  next.preflight = preflightWorkbook(next.workbook);
  next.manifest.sourceSha256 = next.workbook.sha256;
  const previous = new Map(next.manifest.rows.map((r) => [JSON.stringify(r.source), r.businessId]));
  next.manifest.rows = identityCandidates(next.mapped).map((r) => ({
    ...r,
    businessId: r.businessId ?? previous.get(JSON.stringify(r.source)),
  }));
  await assert.rejects(run(f, next), { code: "IMPORT_BATCH_CONFLICT" });
});
test("staging crash resumes unique cells/tokens and checkpoints without any canonical effects", async (t) => {
  const f = await createErpFixture(t),
    i = input(),
    before = await f.counts();
  let checkpoints = 0;
  await assert.rejects(
    run(f, i, {
      chunkSize: 200,
      onCheckpoint: () => {
        checkpoints++;
        throw new Error("checkpoint crash");
      },
    }),
    /checkpoint crash/,
  );
  assert.equal(checkpoints, 1);
  assert.equal(await f.scalar("SELECT checkpoint FROM import_batches"), "200");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM import_rows"), "200");
  const resumed = await run(f, i);
  assert.equal(resumed.resumed, true);
  const retry = await run(f, i);
  assert.equal(retry.batchId, resumed.batchId);
  assert.equal(retry.rows, resumed.rows);
  assert.match(retry.batchId, /^[a-f0-9-]{36}$/);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM import_rows"), String(resumed.rows));
  assert.equal(
    await f.scalar(
      "SELECT COUNT(*) FROM import_rows WHERE sheet=? AND row_no=88 AND token_ordinal>0",
      [s.orders],
    ),
    "32",
  );
  assert.equal(
    await f.scalar(
      "SELECT COUNT(*) FROM import_rows WHERE sheet=? AND row_no=1 AND column_ref IN ('F','G','X')",
      [s.skus],
    ),
    "3",
  );
  for (const table of [
    "sales_orders",
    "sales_order_versions",
    "sales_items",
    "stock_receipts",
    "stock_movements",
    "erp_order_current",
    "erp_customer_month",
    "erp_product_month",
    "customers",
  ])
    assert.equal(await f.scalar(`SELECT COUNT(*) FROM ${table}`), String(before[table]), table);
  const after = await f.counts();
  assert.equal(after.erp_operations, before.erp_operations);
  assert.equal(after.import_rows, resumed.rows);
});
test("new file hash preserves approved business identities and prevents duplicate lineage", async (t) => {
  const f = await createErpFixture(t),
    i = input();
  await run(f, i);
  const count = await f.scalar("SELECT COUNT(*) FROM legacy_mappings");
  const next = structuredClone(i);
  next.workbook.sha256 = "c".repeat(64);
  next.preflight.sourceSha256 =
    next.manifest.sourceSha256 =
    next.mapped.provenance.sourceSha256 =
      next.workbook.sha256;
  const result = await run(f, next);
  assert.equal(result.resumed, false);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM import_batches"), "2");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM legacy_mappings"), count);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_orders"), "0");
});
test("invalid preflight/manifest/source or changed mapping blocks before business staging", async (t) => {
  const f = await createErpFixture(t),
    i = input();
  await assert.rejects(run(f, { ...i, preflight: { ...i.preflight, ok: false } }), {
    code: "IMPORT_PREFLIGHT_FAILED",
  });
  assert.equal(await f.scalar("SELECT COUNT(*) FROM import_batches"), "0");
  const forged = structuredClone(i);
  forged.workbook.cells.find((c) => c.sheet === s.skus && c.address === "E2").value = null;
  await assert.rejects(run(f, forged), { code: "IMPORT_PREFLIGHT_FAILED" });
  const bad = structuredClone(i);
  bad.manifest.rows[0].businessId = randomUUID();
  await assert.rejects(run(f, bad), { code: "IDENTITY_MANIFEST_INVALID" });
  await run(f, i);
  const changed = structuredClone(i);
  changed.manifest.mappingVersion = changed.mapped.provenance.mappingVersion = "new-mapping";
  changed.approval.mappingVersion = "new-mapping";
  await assert.rejects(run(f, changed), { code: "IMPORT_BATCH_CONFLICT" });
  const changedPayload = structuredClone(i);
  changedPayload.mapped.orders[0].lines[0].qty = "99";
  await assert.rejects(run(f, changedPayload), { code: "IDENTITY_MANIFEST_INVALID" });
});

test("staging rejects empty caller mappings and source/mapped default disagreements", async (t) => {
  const f = await createErpFixture(t),
    i = input(),
    empty = structuredClone(i);
  for (const key of ["customers", "skus", "prices", "orders", "receipts"]) empty.mapped[key] = [];
  empty.manifest.rows = [];
  await assert.rejects(run(f, empty), { code: "IDENTITY_MANIFEST_INVALID" });
  const stale = structuredClone(i);
  stale.workbook.cells.find((c) => c.sheet === s.skus && c.address === "E2").value = "1234";
  await assert.rejects(run(f, stale), { code: "IDENTITY_MANIFEST_INVALID" });
  assert.equal(await f.scalar("SELECT COUNT(*) FROM import_batches"), "0");
});
test("complete approval and mapping provenance bind every resumed checkpoint; preflight is recomputed", async (t) => {
  const f = await createErpFixture(t),
    i = input();
  i.preflight.skuCount = 0;
  await assert.rejects(
    run(f, i, {
      chunkSize: 200,
      onCheckpoint: () => {
        throw Error("pause");
      },
    }),
    /pause/,
  );
  const preflight = await f.rows("SELECT preflight FROM import_batches");
  assert.equal(
    JSON.parse(
      typeof preflight[0].preflight === "string"
        ? preflight[0].preflight
        : JSON.stringify(preflight[0].preflight),
    ).skuCount,
    67,
  );
  const changed = structuredClone(i);
  changed.mapped.provenance.approvedBy = "different approver";
  await assert.rejects(run(f, changed));
  const approval = structuredClone(i);
  approval.approval.approvedBy = approval.mapped.provenance.approvedBy = "new approval";
  await assert.rejects(run(f, approval), { code: "IMPORT_BATCH_CONFLICT" });
});
test("staging keeps growing counts and lineage queries bounded per chunk rather than per business record", async (t) => {
  const f = await createErpFixture(t),
    i = input(),
    acquire = f.pool.getConnection.bind(f.pool);
  let counts = 0,
    lookups = 0,
    inserts = 0,
    chunks = 0;
  f.pool.getConnection = async () => {
    const c = await acquire(),
      execute = c.execute.bind(c);
    c.execute = (sql, values) => {
      if (sql.startsWith("SELECT COUNT(*) n FROM import_rows")) counts++;
      if (sql.includes("FROM legacy_mappings")) lookups++;
      if (sql.startsWith("INSERT INTO legacy_mappings")) inserts++;
      return execute(sql, values);
    };
    return c;
  };
  try {
    await run(f, i, { onCheckpoint: () => chunks++ });
  } finally {
    f.pool.getConnection = acquire;
  }
  assert.ok(counts <= 2, `counts=${counts}`);
  assert.ok(lookups <= chunks, `lookups=${lookups},chunks=${chunks}`);
  assert.ok(inserts <= chunks, `inserts=${inserts},chunks=${chunks}`);
});
test("2000 8KiB source cells do not allocate serialized workbook copies before connection acquisition", () => {
  const script = `import{domainFixture}from'./backend/test/fixtures/erp-workbooks.mjs';import{mapWorkbook}from'./backend/dist/erp/import/mapping.js';import{preflightWorkbook}from'./backend/dist/erp/import/preflight.js';import{identityCandidates}from'./backend/dist/erp/import/identity.js';import{stageWorkbook}from'./backend/dist/erp/import/staging.js';import{randomUUID}from'node:crypto';const f=domainFixture();for(let i=1;i<=2000;i++)f.workbook.cells.push({sheet:'Evidence',address:'A'+i,type:'inlineStr',value:'x'.repeat(8192)+i,formula:null,rawPartHash:'a'.repeat(64)});const mapped=mapWorkbook(f.workbook,f.approval),input={...f,mapped,preflight:preflightWorkbook(f.workbook),manifest:{datasetId:randomUUID(),sourceSha256:f.workbook.sha256,sourceVersion:'1',mappingVersion:f.approval.mappingVersion,importerVersion:'1',approvalRef:'approved',rows:identityCandidates(mapped).map(r=>({...r,businessId:r.businessId??randomUUID()}))}};global.gc();const before=process.memoryUsage().rss;let peak;try{await stageWorkbook({pool:{getConnection:async()=>{peak=process.resourceUsage().maxRSS*1024;throw Error('reached')}},clock:{now:()=>new Date()}},{sid:randomUUID(),authVersion:1,principal:{id:randomUUID()}},input)}catch(e){if(e.message!=='reached')throw e}console.log(peak-before);`;
  const bytes = Number(
    execFileSync(process.execPath, ["--expose-gc", "--input-type=module", "-e", script], {
      encoding: "utf8",
    }).trim(),
  );
  assert.ok(bytes < 100 * 1024 * 1024, `pre-connection extra peak RSS ${bytes}`);
});
test("cancellation between chunks is private and retryable", async (t) => {
  const f = await createErpFixture(t),
    i = input(),
    controller = new AbortController();
  await assert.rejects(
    run(f, i, { signal: controller.signal, onCheckpoint: () => controller.abort() }),
    { code: "IMPORT_CANCELLED" },
  );
  assert.equal(await f.scalar("SELECT state FROM import_batches"), "0");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_orders"), "0");
  assert.equal((await run(f, i)).resumed, true);
});
test("two same-batch workers return one batch and no duplicate cells or mappings", async (t) => {
  const f = await createErpFixture(t),
    i = input();
  const acquire = f.pool.getConnection.bind(f.pool);
  let arrivals = 0,
    release;
  const barrier = new Promise((resolve) => (release = resolve));
  f.pool.getConnection = async () => {
    const c = await acquire();
    if (arrivals < 2) {
      arrivals++;
      if (arrivals === 2) release();
      await barrier;
    }
    return c;
  };
  let results;
  try {
    results = await Promise.all([run(f, i), run(f, i)]);
  } finally {
    f.pool.getConnection = acquire;
  }
  assert.equal(arrivals, 2);
  assert.equal(new Set(results.map((r) => r.batchId)).size, 1);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM import_batches"), "1");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM import_rows"), String(results[0].rows));
  assert.equal(
    await f.scalar("SELECT COUNT(*) FROM legacy_mappings"),
    String(i.manifest.rows.length),
  );
});
test("current principal and owner ACL are checked on replay and no hidden actor is accepted", async (t) => {
  const f = await createErpFixture(t),
    i = input();
  await run(f, i);
  const user = await f.scalar("SELECT id FROM users WHERE username='user01'");
  await f.pool.execute("UPDATE import_batches SET owner_id=?", [user]);
  await assert.rejects(run(f, i), { status: 403 });
  await assert.rejects(stageWorkbook(f, { principal: { id: f.actor.principal.id } }, i), {
    status: 401,
  });
});
test("packet-limited staging adapts rows to one quarter of max_allowed_packet and never oversizes a packet", async (t) => {
  const f = await createErpFixture(t),
    i = input(),
    acquire = f.pool.getConnection.bind(f.pool);
  let largest = 0;
  f.pool.getConnection = async () => {
    const c = await acquire(),
      execute = c.execute.bind(c);
    c.execute = async (sql, params = []) => {
      if (sql === "SELECT @@max_allowed_packet packet") return [[{ packet: "1048576" }]];
      if (sql.startsWith("INSERT INTO import_rows")) {
        const bytes = Buffer.byteLength(sql) + Buffer.byteLength(JSON.stringify(params)) * 2;
        largest = Math.max(largest, bytes);
        assert.ok(bytes < 262144);
      }
      return execute(sql, params);
    };
    return c;
  };
  await run(f, i);
  assert.ok(largest > 0);
});

test("empty sources and cancellation before staging create no private or canonical rows", async (t) => {
  const f = await createErpFixture(t),
    i = input();
  await assert.rejects(run(f, { ...i, workbook: { ...i.workbook, cells: [] } }), {
    code: "IMPORT_PREFLIGHT_FAILED",
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(run(f, i, { signal: controller.signal }), { code: "IMPORT_CANCELLED" });
  assert.equal(await f.scalar("SELECT COUNT(*) FROM import_batches"), "0");
});
test("in-chunk lineage failure rolls back header, cells and checkpoint together", async (t) => {
  const f = await createErpFixture(t),
    i = input(),
    acquire = f.pool.getConnection.bind(f.pool);
  f.pool.getConnection = async () => {
    const c = await acquire(),
      execute = c.execute.bind(c);
    c.execute = async (sql, params) => {
      if (sql.startsWith("INSERT INTO legacy_mappings")) throw new Error("lineage crash");
      return execute(sql, params);
    };
    return c;
  };
  try {
    await assert.rejects(run(f, i), /lineage crash/);
  } finally {
    f.pool.getConnection = acquire;
  }
  for (const table of ["import_batches", "import_rows", "legacy_mappings", "sales_orders"])
    assert.equal(await f.scalar(`SELECT COUNT(*) FROM ${table}`), "0");
  assert.equal((await run(f, i)).resumed, false);
});
test("session revocation between checkpoints stops further staging, without business visibility", async (t) => {
  const f = await createErpFixture(t),
    i = input();
  await assert.rejects(
    run(f, i, {
      onCheckpoint: async () => {
        await f.pool.execute("UPDATE refresh_token_sessions SET revoked_at=? WHERE id=?", [
          f.clock.now(),
          f.actor.sid,
        ]);
      },
    }),
    { status: 401 },
  );
  assert.equal(await f.scalar("SELECT state FROM import_batches"), "0");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_orders"), "0");
});
test("job-linked staging requires the current job owner even when replaying a complete batch", async (t) => {
  const f = await createErpFixture(t),
    i = { ...input(), jobId: randomUUID() };
  await f.pool.execute("INSERT INTO erp_jobs(public_id,kind,owner_id) VALUES(?,0,?)", [
    i.jobId,
    f.actor.principal.id,
  ]);
  await run(f, i);
  const user = await f.scalar("SELECT id FROM users WHERE username='user01'");
  await f.pool.execute("UPDATE erp_jobs SET owner_id=? WHERE public_id=?", [user, i.jobId]);
  await assert.rejects(run(f, i), { status: 403 });
});

test("a single oversized row fails privately and resumes once the packet limit is sufficient", async (t) => {
  const f = await createErpFixture(t),
    i = input(),
    acquire = f.pool.getConnection.bind(f.pool);
  i.workbook.cells.push({
    sheet: "Metadata",
    address: "A1",
    type: "inlineStr",
    value: "x".repeat(8192),
    rawPartHash: "a".repeat(64),
  });
  f.pool.getConnection = async () => {
    const c = await acquire(),
      execute = c.execute.bind(c);
    c.execute = (sql, values) =>
      sql === "SELECT @@max_allowed_packet packet"
        ? Promise.resolve([[{ packet: "65536" }]])
        : execute(sql, values);
    return c;
  };
  try {
    await assert.rejects(run(f, i), { code: "IMPORT_PACKET_LIMIT" });
  } finally {
    f.pool.getConnection = acquire;
  }
  assert.equal(await f.scalar("SELECT state FROM import_batches"), "0");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_orders"), "0");
  assert.equal((await run(f, i)).resumed, true);
});
