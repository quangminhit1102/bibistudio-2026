import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { domainFixture, domainSheets as s } from "./fixtures/erp-workbooks.mjs";
import { mapWorkbook } from "../dist/erp/import/mapping.js";
import { stageWorkbook } from "../dist/erp/import/staging.js";
test("aggregate expansion is bounded before mapping or database acquisition", async () => {
  const i = domainFixture();
  for (let r = 200; r < 1200; r++)
    i.workbook.cells.push({
      sheet: s.orders,
      address: `D${r}`,
      type: "inlineStr",
      value: "001234,1,0|".repeat(100),
      rawPartHash: "a".repeat(64),
    });
  assert.throws(() => mapWorkbook(i.workbook, i.approval), { code: "IMPORT_EXPANSION_LIMIT" });
  await assert.rejects(
    stageWorkbook(
      {
        pool: {
          getConnection() {
            assert.fail("database acquired before expansion budget");
          },
        },
      },
      { sid: randomUUID(), authVersion: 1, principal: { id: randomUUID() } },
      {
        workbook: i.workbook,
        preflight: { ok: true },
        get approval() {
          assert.fail("mapping approval touched before expansion budget");
        },
      },
    ),
    { code: "IMPORT_EXPANSION_LIMIT" },
  );
});
test("expanded source bytes are bounded independently of token count", () => {
  const i = domainFixture();
  for (let r = 200; r < 1200; r++)
    i.workbook.cells.push({
      sheet: s.orders,
      address: `D${r}`,
      type: "inlineStr",
      value: "x".repeat(9000) + ",1,0|",
      rawPartHash: "a".repeat(64),
    });
  assert.throws(() => mapWorkbook(i.workbook, i.approval), { code: "IMPORT_EXPANSION_LIMIT" });
});
