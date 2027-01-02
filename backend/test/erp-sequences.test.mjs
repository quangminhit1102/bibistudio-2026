import { randomUUID } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";

import { createErpFixture } from "./helpers/erp.mjs";
import { reserveMasterCodes } from "../dist/erp/business-code.js";
import { reserveSaleCodes } from "../dist/erp/sale-number.js";
import { templates } from "../dist/erp/sheet-import/sheet.js";
import { xlsx } from "../dist/erp/reports/excel.js";

test("three independent counters serialize competing ranges, rollback and cross calendar boundaries", async (t) => {
  const f = await createErpFixture(t);
  async function reserve(prefix, rollback = false) {
    const c = await f.pool.getConnection();
    try {
      await c.beginTransaction();
      let codes;
      if (prefix === "PMH") {
        const r = await reserveSaleCodes(c, 2);
        codes = r.codes;
        await r.advance();
      } else codes = await reserveMasterCodes(c, prefix, ["A", "B"]);
      if (rollback) await c.rollback();
      else await c.commit();
      return codes;
    } finally {
      await c.rollback();
      c.release();
    }
  }
  for (const prefix of ["KH", "SP", "PMH"]) {
    assert.deepEqual(await reserve(prefix, true), [prefix + "-1", prefix + "-2"]);
    const result = await Promise.all(Array.from({ length: 4 }, () => reserve(prefix)));
    assert.deepEqual(
      result.flat().sort(),
      Array.from({ length: 8 }, (_, i) => prefix + "-" + (i + 1)),
    );
    f.clock.advance(366 * 86400000);
    assert.deepEqual(await reserve(prefix), [prefix + "-9", prefix + "-10"]);
  }
});
test("legacy codes, Excel aliases in later rows, deletion of highest and replay across all three series", async (t) => {
  const f = await createErpFixture(t);
  const { admin } = await f.http();
  const batch = async (kind, rows) => {
    const { headers, sheet } = templates[kind];
    const file = xlsx({ [sheet]: [headers, ...rows] }).toString("base64");
    const path = "/api/erp/sheet-import/" + kind + "/";
    const { errors, token } = await admin(path + "preview", { body: { file } });
    assert.deepEqual(errors, []);
    return () => admin(path + "commit", { body: { file, token } });
  };
  const del = async (rows) => {
    const path = "/api/erp/records/direct";
    const { token, details } = await admin(path, { body: { rows } });
    assert.ok(details.every((x) => !x.block));
    await admin(path, { body: { rows, token } });
  };
  const kh = (key) => [key, "Nhà sách " + key, "Nhà sách", "Có"];
  const sp = (key) => [key, "Sổ " + key, "Cuốn", "1000", "00" + key, "Sổ"];
  const pm = (key) => [key, "2026-12-31", "KH-1", "Có", "SP-1", "1", "1000", ""];
  const load = async (kind, rows) => {
    const fn = await batch(kind, rows);
    await fn();
    return fn;
  };
  const run = async (sql) => (await f.pool.query(sql))[0];
  await run(
    "INSERT INTO sales_items(public_id,code,name,name_search,barcode,unit,default_price,active) VALUES(UUID(),'SP-000004','Old','old','000123','Cái',10,1),(UUID(),'SP-12345678','Old2','old2','000124','Cái',10,1)",
  );
  const a = await load("customers", [kh("KH-5"), kh("KH-1"), kh("A")]);
  const b = await load("items", [sp("SP-5"), sp("SP-1"), sp("A")]);
  assert.equal(await f.scalar("SELECT name FROM customers WHERE code='KH-1'"), "Nhà sách KH-1");
  assert.equal(await f.scalar("SELECT name FROM sales_items WHERE code='SP-1'"), "Sổ SP-1");
  const c = await load("sales", [pm("A"), pm("B")]);
  const latest = async () =>
    [
      ...(await run("SELECT 'customers' kind,id,revision FROM customers WHERE code='KH-3'")),
      ...(await run(
        "SELECT 'items' kind,public_id id,revision FROM sales_items WHERE code='SP-3'",
      )),
    ].map((x) => ({ ...x, revision: Number(x.revision) }));
  const targets = await latest();
  assert.equal(targets.length, 2);
  const order = (await admin("/api/erp/sales-orders?q=PMH-2")).rows[0];
  assert.equal(order.code, "PMH-2");
  await del([{ kind: "orders", id: order.id, revision: order.revision }]);
  for (const target of targets) await del([target]);
  assert.deepEqual(await latest(), []);
  await load("customers", [kh("C")]);
  await load("items", [sp("C")]);
  await load("customers", [kh("D")]);
  await load("items", [sp("D")]);
  await load("sales", [pm("C")]);
  for (const fn of [a, b, c]) assert.ok((await fn()).replayed);
  assert.deepEqual(
    (await run("SELECT code FROM customers WHERE deleted_at IS NULL ORDER BY code")).map(
      (r) => r.code,
    ),
    ["KH-1", "KH-2", "KH-4", "KH-6"],
  );
  assert.deepEqual(
    (await run("SELECT code FROM sales_items WHERE deleted_at IS NULL ORDER BY code")).map(
      (r) => r.code,
    ),
    ["SP-000004", "SP-1", "SP-12345678", "SP-2", "SP-4", "SP-6"],
  );
  assert.deepEqual(
    (await run("SELECT code FROM sales_orders ORDER BY code")).map((r) => r.code),
    ["PMH-1", "PMH-3"],
  );
});

test("short pre-existing numbers continue, preview is read-only, failed requests and replay consume no codes", async (t) => {
  const f = await createErpFixture(t);
  const { admin, user } = await f.http();
  await f.pool.query(
    "INSERT INTO sales_items(public_id,code,name,name_search,barcode,unit,default_price,active) VALUES(UUID(),'SP-29','Old','old','0001','Cái',10,1)",
  );
  const base = "/api/erp/items";
  const create = () => ({
    action: "create",
    key: randomUUID(),
    itemType: "Sổ",
    name: "Sổ",
    barcode: "0002",
    unit: "cuốn",
    defaultPrice: "1000",
  });
  const first = create();
  await user(base, { body: first, status: 403 });
  assert.equal(Number(await f.scalar("SELECT COUNT(*) FROM erp_sequences")), 0);
  const saved = await admin(base, { body: first });
  assert.deepEqual(await admin(base, { body: first }), saved);
  await admin(base, { body: create(), status: 409 });
  await admin(base, { body: { ...create(), barcode: "0003" } });
  const [items] = await f.pool.query("SELECT code FROM sales_items ORDER BY id");
  assert.deepEqual(
    items.map((x) => x.code),
    ["SP-29", "SP-30", "SP-31"],
  );
  const intent = { action: "create", changes: { name: "Mây", kind: "company", vat: false } };
  const path = "/api/erp/customers";
  const { token } = await admin(path + "/preview", { body: intent });
  assert.equal(
    Number(await f.scalar("SELECT COUNT(*) FROM erp_sequences WHERE document_type=1")),
    0,
  );
  const result = await admin(path, { body: { key: randomUUID(), intent, token }, status: 201 });
  assert.equal(result.code, "KH-1");
});

test("exact integers beyond JavaScript safe integer and batches larger than 500", async (t) => {
  const f = await createErpFixture(t);
  const c = await f.pool.getConnection();
  try {
    await c.beginTransaction();
    await c.query(
      "INSERT INTO erp_sequences VALUES (0,'000000',9007199254740993),(1,'000000',9007199254740993),(2,'000000',9007199254740993)",
    );
    for (const prefix of ["KH", "SP", "PMH"]) {
      const codes =
        prefix === "PMH"
          ? (await reserveSaleCodes(c, 501)).codes
          : await reserveMasterCodes(c, prefix, Array(501).fill("external"));
      assert.equal(codes[0], prefix + "-9007199254740993");
      assert.equal(codes[500], prefix + "-9007199254741493");
      assert.equal(new Set(codes).size, 501);
    }
  } finally {
    await c.rollback();
    c.release();
  }
});

test("a reversed 102-product sheet assigns SP-1 through SP-102 to their own rows", async (t) => {
  const f = await createErpFixture(t);
  const c = await f.pool.getConnection();
  try {
    await c.beginTransaction();
    const keys = Array.from({ length: 102 }, (_, i) => "SP-" + (102 - i));
    assert.deepEqual(await reserveMasterCodes(c, "SP", keys), keys);
    assert.deepEqual(await reserveMasterCodes(c, "SP"), ["SP-103"]);
  } finally {
    await c.rollback();
    c.release();
  }
});
