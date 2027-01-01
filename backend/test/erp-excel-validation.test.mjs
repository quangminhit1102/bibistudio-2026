import assert from "node:assert/strict";
import test from "node:test";
import { unzipSync, zipSync, strToU8, strFromU8 } from "fflate";
import { xlsx } from "../dist/erp/reports/excel.js";
import { templates, priceTemplate, parseSheet } from "../dist/erp/sheet-import/sheet.js";
import { readJob } from "../dist/erp/excel-jobs/reader.js";
import { checkJob } from "../dist/erp/excel-jobs/validate.js";
import { createErpFixture } from "./helpers/erp.mjs";

const file = (kind, rows) => {
  const { sheet, headers } = kind === "prices" ? priceTemplate : templates[kind];
  return xlsx({ [sheet]: [headers, ...rows] });
};
const items = () =>
  Array.from({ length: 734 }, (_, i) => ["S" + i, "Sổ", "cuốn", 10, "00" + i, "Sổ tay"]);
test("cross-batch conflicts preserve coordinates, text and late errors", async (t) => {
  const f = await createErpFixture(t);
  const rows = items();
  rows[500] = rows[0];
  rows[700] = [];
  rows[733][3] = 0;
  const bytes = file("items", rows);
  await assert.rejects(parseSheet("items", bytes), { status: 413 });
  const grid = await readJob("items", bytes);
  const before = await f.counts();
  const { errors } = await checkJob(f.pool, "items", grid);
  for (const col of ["Mã SKU", "Mã vạch"])
    assert.deepEqual(
      errors.filter((e) => e.column === col).map((e) => e.row),
      [2, 502],
    );
  assert.equal(errors[0].relatedRow, 502);
  assert.equal(grid.rows[0].values[4], "000");
  assert.equal(errors.at(-1).row, 735);
  assert.deepEqual(await f.counts(), before);
});
test("reject oversized groups even with interleaved records", async () => {
  const sale = ["G", "2026-12-20", "K", "Có", "S", "1", "2"];
  const rows = Array(1001).fill(sale);
  rows.splice(50, 0, ["H", ...sale.slice(1)]);
  const grid = await readJob("sales", file("sales", rows));
  assert.equal(grid.errors.length, 1001);
  assert.equal(grid.errors.at(-1).row, 1003);
});
test("reject macro, inflated archive and cached formula", async () => {
  const parts = unzipSync(file("items", items()));
  await assert.rejects(
    readJob("items", zipSync({ ...parts, "xl/vbaProject.bin": strToU8("macro") })),
  );
  await assert.rejects(
    readJob("items", zipSync({ ...parts, junk: new Uint8Array(65 * 1024 * 1024) })),
    { status: 413 },
  );
  const name = "xl/worksheets/sheet1.xml";
  parts[name] = strToU8(strFromU8(parts[name]).replace("<v>10", "<f>9+1</f><v>10"));
  assert.equal((await readJob("items", zipSync(parts))).errors[0].value, "=9+1");
});
test("price aliases match the same ERP pair across batches", async (t) => {
  const f = await createErpFixture(t);
  const { admin } = await f.http();
  const body = { file: file("items", [items()[0]]).toString("base64") };
  const path = "/api/erp/sheet-import/items/";
  const { token } = await admin(path + "preview", { body });
  await admin(path + "commit", { body: { ...body, token } });
  const code = await f.scalar("SELECT code FROM sales_items LIMIT 1");
  const rows = [["S0", "", "10"], ...Array(499).fill(["unknown", "", "10"]), [code, "", "20"]];
  const { errors } = await checkJob(
    f.pool,
    "prices",
    await readJob("prices", file("prices", rows)),
  );
  assert.deepEqual(
    errors.filter((e) => e.relatedRow).map((e) => e.row),
    [2, 502],
  );
  const same = await checkJob(f.pool, "prices", await readJob("prices", file("prices", [rows[0]])));
  assert.equal(same.changed, 0);
  assert.equal(same.unchanged, 1);
});
