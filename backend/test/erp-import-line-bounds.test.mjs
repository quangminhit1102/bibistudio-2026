import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createErpFixture } from "./helpers/erp.mjs";
import { domainFixture, domainSheets as s } from "./fixtures/erp-workbooks.mjs";
import { mapWorkbook } from "../dist/erp/import/mapping.js";
import { preflightWorkbook } from "../dist/erp/import/preflight.js";
import { identityCandidates } from "../dist/erp/import/identity.js";
import { stageWorkbook } from "../dist/erp/import/staging.js";
test("a valid 1000-line order stages child rows without duplicated header lines", async (t) => {
  const f = await createErpFixture(t),
    i = domainFixture();
  i.set(s.orders, "D2", "001234,1,0|".repeat(1000));
  i.set(s.orders, "C2", "0", "n");
  for (let n = 1; n <= 1000; n++) i.approval.businessRows[`${s.orders}!2:4:${n}`] = randomUUID();
  const mapped = mapWorkbook(i.workbook, i.approval);
  assert.deepEqual(mapped.issues, []);
  const manifest = {
    datasetId: randomUUID(),
    sourceSha256: i.workbook.sha256,
    sourceVersion: "v1",
    mappingVersion: i.approval.mappingVersion,
    importerVersion: "i1",
    approvalRef: "approved",
    rows: identityCandidates(mapped).map((r) => ({
      ...r,
      businessId: r.businessId ?? randomUUID(),
    })),
  };
  await stageWorkbook(f, f.actor, {
    ...i,
    mapped,
    manifest,
    preflight: preflightWorkbook(i.workbook),
  });
  assert.equal(
    await f.scalar(
      "SELECT COUNT(*) FROM import_rows WHERE kind IN(3,4) AND JSON_EXTRACT(payload,'$.lines') IS NOT NULL",
    ),
    "0",
  );
  assert.equal(
    await f.scalar(
      "SELECT JSON_LENGTH(JSON_EXTRACT(payload,'$.lineDigests')) FROM import_rows WHERE kind=3 AND row_no=2",
    ),
    "1000",
  );
  assert.equal(
    await f.scalar("SELECT COUNT(*) FROM import_rows WHERE kind=5 AND row_no=2"),
    "1000",
  );
});
