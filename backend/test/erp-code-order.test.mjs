import test from "node:test";
import assert from "node:assert/strict";
import { createErpFixture } from "./helpers/erp.mjs";
import { templates } from "../dist/erp/sheet-import/sheet.js";
import { xlsx } from "../dist/erp/reports/excel.js";

test("natural code order across 9/10 in all three ERP lists, both directions", async (t) => {
  const f = await createErpFixture(t);
  const { admin } = await f.http();
  const numbers = Array.from({ length: 11 }, (_, i) => i + 1);
  for (const [kind, prefix, route, field, row] of [
    [
      "customers",
      "KH",
      "customers",
      "customers",
      (i) => ["C" + i, "Nhà sách " + i, "Nhà sách", "Có"],
    ],
    [
      "items",
      "SP",
      "items",
      "items",
      (i) => ["S" + i, "Sổ " + i, "Cuốn", "12000", "0000" + i, "Sổ"],
    ],
    [
      "sales",
      "PMH",
      "sales-orders",
      "rows",
      (i) => ["G" + i, "2026-12-31", "C1", "Có", "S1", "1", "12000", ""],
    ],
  ]) {
    const { sheet, headers } = templates[kind];
    const file = xlsx({ [sheet]: [headers, ...numbers.map(row)] }).toString("base64");
    const base = "/api/erp/sheet-import/" + kind + "/";
    const { errors, token } = await admin(base + "preview", { body: { file } });
    assert.deepEqual(errors, []);
    await admin(base + "commit", { body: { file, token } });
    for (const direction of ["asc", "desc"]) {
      const data = await admin("/api/erp/" + route + "?sort=code&direction=" + direction);
      const expected = numbers.map((i) => prefix + "-" + i);
      if (direction === "desc") expected.reverse();
      assert.deepEqual(
        data[field].map((x) => x.code),
        expected,
      );
    }
  }
});
