import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { buffer } from "node:stream/consumers";
import { createErpFixture } from "./helpers/erp.mjs";
import { migrateExcel } from "../dist/erp/excel-jobs/schema.js";
import { getJob, openJob } from "../dist/erp/excel-jobs/store.js";
import { openWorkbook, savePart } from "../dist/erp/excel-jobs/parts.js";
import { cleanupJobs } from "../dist/erp/excel-jobs/cleanup.js";
const hash = (b) => createHash("sha256").update(b).digest("hex");
test("gửi lại một phần", async (t) => {
  const f = await createErpFixture(t);
  const c = await f.pool.getConnection();
  try {
    await migrateExcel(c);
    const data = Buffer.alloc(524289),
      part = data.subarray(0, -1);
    const input = {
      actor: f.actor.principal.id,
      key: randomUUID(),
      kind: "items",
      size: data.length,
      sha256: hash(data),
    };
    const { id, actor } = await openJob(c, input);
    const put = (b = part) => savePart(c, id, actor, 0, b, hash(b));
    await assert.rejects(put(data), { status: 413 });
    await put();
    const saved = await put();
    assert.equal(saved.bytes, 524288);
    await assert.rejects(openWorkbook(saved), { status: 409 });
    await assert.rejects(put(Buffer.alloc(part.length, 1)), { status: 409 });
    await c.query("DELETE FROM excel_parts");
    await put();
    const complete = await savePart(c, id, actor, 1, data.subarray(-1), hash(data.subarray(-1)));
    assert.deepEqual(await buffer(await openWorkbook(complete)), data);
    await c.query(
      "UPDATE excel_jobs SET state='writing',expires_at=UTC_TIMESTAMP()-INTERVAL 1 DAY",
    );
    await cleanupJobs(c);
    assert.equal(await f.scalar("SELECT COUNT(*) FROM excel_parts"), "2");
    await c.query("UPDATE excel_jobs SET state='uploaded'");
    await cleanupJobs(c);
    assert.equal(await f.scalar("SELECT COUNT(*) FROM excel_parts"), "0");
    await assert.rejects(getJob(c, id, actor), { status: 410 });
    for (let i = 0; i < 5; i++)
      await openJob(c, { ...input, key: randomUUID(), size: 20000000, sha256: hash(String(i)) });
    await assert.rejects(openJob(c, { ...input, key: randomUUID() }), { status: 413 });
  } finally {
    c.release();
  }
});
