import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { createAuthFixture } from "./helpers/auth.mjs";
import { serve } from "./helpers/http.mjs";
import { contentSchemaStatus } from "../dist/content/schema.js";

async function fixture(t, { legacy = true } = {}) {
  const f = await createAuthFixture(t, { visitorHistory: false, content: true });
  const { createApp } = await import("../dist/app.js");
  const base = await serve(
    t,
    createApp(
      { releaseId: "test", sourceSha: "test" },
      {
        db: f.pool,
        config: f.config,
        clock: f.clock,
        content: { schemaDirectory: resolve("backend/content-migrations") },
      },
    ),
  );
  const admin = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
  const request = (path, method = "GET", body, token = admin.accessToken) =>
    fetch(base + "/api" + path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "X-Bibi-Request": "1",
        Origin: f.config.allowedOrigins[0],
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const productIds = [randomUUID(), randomUUID()];
  for (const [index, id] of productIds.entries()) {
    await f.pool.execute(
      "INSERT INTO products (id,product_code,name,slug,description,product_type,collection,stock,reserved,image_ids,tags,created_at,updated_at) VALUES (?,?,?,?,'','test','test',10,3,'[]','[]',?,?)",
      [id, String(100 + index), `Product ${index}`, id, f.clock.now(), f.clock.now()],
    );
    if (legacy) {
      const response = await request(`/products/${id}/stock-adjustments`, "POST", {
        revision: 1,
        delta: index + 1,
        reason: `Legacy ${index}`,
      });
      assert.equal(response.status, 200);
    }
    f.clock.advance(1000);
  }
  await f.pool.query(
    "ALTER TABLE stock_movements MODIFY product_id VARCHAR(36) NULL, ADD sales_item_id BIGINT UNSIGNED NULL, MODIFY delta DECIMAL(38,4) NOT NULL, MODIFY stock_before DECIMAL(38,4) NOT NULL, MODIFY stock_after DECIMAL(38,4) NOT NULL",
  );
  assert.equal((await contentSchemaStatus(f.pool, resolve("backend/content-migrations"))).state, "dirty");
  const [[syntheticDdl]] = await f.pool.query("SHOW CREATE TABLE stock_movements");
  await f.pool.execute(
    "UPDATE content_schema_migrations SET ddl_hashes=JSON_SET(ddl_hashes,'$.stock_movements',?) WHERE version=4",
    [createHash("sha256").update(syntheticDdl["Create Table"]).digest("hex")],
  );
  assert.equal((await contentSchemaStatus(f.pool, resolve("backend/content-migrations"))).state, "complete");
  const erpIds = [];
  for (const [index, delta] of ["0.5000", "2147483648.0000", "-0.5000"].entries()) {
    const id = randomUUID();
    erpIds.push(id);
    await f.pool.execute(
      "INSERT INTO stock_movements (id,product_id,sales_item_id,product_name,delta,stock_before,stock_after,reason,source,created_at) VALUES (?,NULL,?,'ERP SKU',?,0,?,'ERP only','sale',?)",
      [id, String(index + 1), delta, delta, f.clock.now()],
    );
    f.clock.advance(1000);
  }
  await f.pool.query("DELETE FROM role_permissions WHERE role_id='system-user'");
  await f.pool.query("INSERT INTO role_permissions VALUES ('system-user','product.view')");
  const [grants] = await f.pool.query(
    "SELECT permission_id FROM role_permissions WHERE role_id='system-user'",
  );
  assert.deepEqual(grants.map((grant) => grant.permission_id), ["product.view"]);
  const viewer = await f.auth.login({ username: "user01", password: f.secrets.userPassword });
  const history = async (query = "") => {
    const response = await request(
      "/stock-movements" + query,
      "GET",
      undefined,
      viewer.accessToken,
    );
    assert.equal(response.status, 200);
    return response.json();
  };
  return { ...f, request, history, productIds, erpIds, viewer };
}

test("legacy list count and export exclude ERP owners without product filter", async (t) => {
  const f = await fixture(t);
  const [before] = await f.pool.query("SELECT id,stock,reserved FROM products ORDER BY id");
  const page = await f.history();
  assert.equal(page.total, 2);
  assert.deepEqual(page.items.map((item) => item.productId).sort(), [...f.productIds].sort());
  assert.ok(page.items.every((item) => !f.erpIds.includes(item.id)));
  for (const item of page.items) {
    for (const value of [item.delta, item.stockBefore, item.stockAfter]) {
      assert.equal(typeof value, "number");
      assert.equal(Number.isInteger(value), true);
      assert.ok(value >= -2147483648 && value <= 2147483647);
    }
  }
  const exportedRows = [];
  for (let index = 1; ; index++) {
    const result = await f.history(`?page=${index}&pageSize=1`);
    assert.equal(result.total, 2);
    exportedRows.push(...result.items);
    if (index * result.pageSize >= result.total) break;
  }
  assert.equal(exportedRows.length, 2);
  assert.deepEqual(
    exportedRows.map((item) => item.reason),
    ["Legacy 1", "Legacy 0"],
  );
  assert.deepEqual((await f.history("?page=3&pageSize=1")).items, []);
  for (const id of f.productIds) {
    const result = await f.history(`?productId=${id}`);
    assert.equal(result.total, 1);
    assert.equal(result.items[0].productId, id);
  }
  assert.equal((await f.history(`?productId=${randomUUID()}`)).total, 0);
  for (const query of ["?search=ERP", "?source=sale", "?productId=bad"])
    assert.equal((await f.request("/stock-movements" + query)).status, 400);
  const [after] = await f.pool.query("SELECT id,stock,reserved FROM products ORDER BY id");
  assert.deepEqual(after, before);
});

test("ERP-only ledger gives legacy readers empty counts and pages", async (t) => {
  const f = await fixture(t, { legacy: false });
  for (const query of ["", "?page=2&pageSize=1", `?productId=${f.productIds[0]}`]) {
    const page = await f.history(query);
    assert.equal(page.total, 0);
    assert.deepEqual(page.items, []);
  }
  const [[count]] = await f.pool.query("SELECT COUNT(*) AS n FROM stock_movements");
  assert.equal(Number(count.n), 3);
});

test("legacy orphan snapshots remain visible without joining current products", async (t) => {
  const f = await fixture(t, { legacy: false });
  const deletedProductId = randomUUID();
  await f.pool.execute(
    "INSERT INTO stock_movements (id,product_id,product_name,delta,stock_before,stock_after,reason,source,created_at) VALUES (?,?,'Deleted product',1,0,1,'Old snapshot','manual',?)",
    [randomUUID(), deletedProductId, f.clock.now()],
  );
  const page = await f.history(`?productId=${deletedProductId}`);
  assert.equal(page.total, 1);
  assert.equal(page.items[0].productName, "Deleted product");
  assert.equal((await f.history()).total, 1);
});

test("product delete preserves referenced movements and still deletes unreferenced products", async (t) => {
  const f = await fixture(t);
  const id = f.productIds[0];
  const [before] = await f.pool.query("SELECT * FROM stock_movements ORDER BY id");
  const stale = await f.request(`/products/${id}`, "DELETE", { revision: 1 });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).error.code, "CONFLICT");
  const referenced = await f.request(`/products/${id}`, "DELETE", { revision: 2 });
  assert.equal(referenced.status, 409);
  assert.equal((await referenced.json()).error.code, "REFERENCE_CONFLICT");
  assert.equal((await f.request(`/products/${id}`)).status, 200);
  const denied = await f.request(
    `/products/${id}`,
    "DELETE",
    { revision: 2 },
    f.viewer.accessToken,
  );
  assert.equal(denied.status, 403);
  const emptyId = randomUUID();
  await f.pool.execute(
    "INSERT INTO products (id,product_code,name,slug,description,product_type,collection,stock,reserved,image_ids,tags,created_at,updated_at) VALUES (?,'102','No movement',?,'','test','test',0,0,'[]','[]',?,?)",
    [emptyId, emptyId, f.clock.now(), f.clock.now()],
  );
  assert.equal((await f.request(`/products/${emptyId}`, "DELETE", { revision: 1 })).status, 200);
  assert.equal((await f.request(`/products/${emptyId}`, "DELETE", { revision: 1 })).status, 404);
  const [after] = await f.pool.query("SELECT * FROM stock_movements ORDER BY id");
  assert.deepEqual(after, before);
  const [[audit]] = await f.pool.query(
    "SELECT COUNT(*) AS n FROM audit_logs WHERE action='product.delete' AND target_id=?",
    [id],
  );
  assert.equal(Number(audit.n), 0);
});
