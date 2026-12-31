import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createErpFixture } from "./helpers/erp.mjs";
import { assertExcelSchema, migrateExcel } from "../dist/erp/excel-jobs/schema.js";
import { assertLease, claim, getJob, openJob } from "../dist/erp/excel-jobs/store.js";

test("giữ nguyên schema ERP9", async (t) => {
  const f = await createErpFixture(t);
  const c = await f.pool.getConnection();
  try {
    const status = async () => ({
      content: await f.schema.verifyContentSchema(f.pool, f.assets, f.contentCapability),
    });
    const before = await status();
    await assert.rejects(assertExcelSchema(c));
    await migrateExcel(c);
    await migrateExcel(c);
    const after = await status();
    assert.deepEqual(after.content, before.content);
    await f.seed("masters");
    assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_items"), "1");
    await c.query("UPDATE excel_schema SET checksum='x'");
    await assert.rejects(migrateExcel(c));
    await c.query("DROP TABLE excel_errors");
    await assert.rejects(assertExcelSchema(c));
  } finally {
    c.release();
  }
});
test("separate draft snapshots, idempotency and lease fencing", async (t) => {
  const f = await createErpFixture(t);
  const c = await f.pool.getConnection();
  try {
    await migrateExcel(c);
    const input = {
      actor: f.actor.principal.id,
      key: randomUUID(),
      kind: "stock",
      size: 10,
      sha256: "b".repeat(64),
      target: { draft: "a" },
    };
    const jobForDraftA = await openJob(c, input);
    const alias = { ...input, key: randomUUID() };
    assert.equal((await openJob(c, alias)).id, jobForDraftA.id);
    await assert.rejects(openJob(c, { ...alias, target: { draft: "b" } }), { status: 409 });
    const jobForDraftB = await openJob(c, {
      ...input,
      key: randomUUID(),
      target: { draft: "b" },
      repeat: true,
    });
    assert.notEqual(jobForDraftA.id, jobForDraftB.id);
    const { id, actor, version } = jobForDraftA;
    await assert.rejects(getJob(c, id, randomUUID()), { status: 404 });
    await assert.rejects(claim(c, id, version), { status: 409 });
    await c.query("UPDATE excel_jobs SET state='uploaded' WHERE id=?", [id]);
    const first = await claim(c, id, version);
    await assert.rejects(claim(c, id, first.version), { status: 409 });
    await c.query(
      "UPDATE excel_jobs SET lease_until=UTC_TIMESTAMP()-INTERVAL 1 MINUTE WHERE id=?",
      [id],
    );
    const next = await claim(c, id, first.version);
    await assert.rejects(assertLease(c, first), { status: 409 });
    await assertLease(c, next);
    assert.equal((await getJob(c, id, actor)).version, next.version);
  } finally {
    c.release();
  }
});
