import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import { createErpFixture } from "./helpers/erp.mjs";
import { serve } from "./helpers/http.mjs";
import { erpRoutes } from "../dist/erp/routes.js";
import { changePrice } from "../dist/erp/workspace.js";
import { errorHandler } from "../dist/http/errors.js";
import { installSecurity } from "../dist/http/security.js";

async function setup(t, source = "erp_native") {
  const f = await createErpFixture(t);
  await f.seed("masters", source);
  const app = express();
  installSecurity(app, f.config);
  const base = await serve(t, app.use("/api", erpRoutes(f, f.auth, f.config)).use(errorHandler));
  const login = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
  const id = f.ids.customer;
  const post = async (path, body, status, accessToken = login.accessToken) => {
    const res = await fetch(base + "/api/erp/customers/" + path, {
      method: "POST",
      headers: {
        Origin: f.config.allowedOrigins[0],
        "Content-Type": "application/json",
        "X-Bibi-Request": "1",
        Authorization: "Bearer " + accessToken,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    assert.equal(res.status, status);
    assert.match(res.headers.get("cache-control"), /private, no-store/);
    return res.json();
  };
  const command = async (action, expectedRevision) => {
    const intent = { id, action, expectedRevision, reason: " lifecycle " };
    return { key: randomUUID(), intent, token: (await post("preview", intent, 200)).token };
  };
  const act = async (action, revision, status = 200) =>
    post(id + "/" + action, await command(action, revision), status);
  return { ...f, id, post, command, act };
}

test("only valid lifecycle edges commit; delete and restore record actor, history and replay once", async (t) => {
  const f = await setup(t);
  assert.equal((await f.act("delete", 1, 409)).error.code, "CUSTOMER_STATE");
  const stop = await f.command("deactivate", 1);
  await f.post(f.id + "/activate", stop, 400);
  await f.post(randomUUID() + "/deactivate", stop, 400);
  await f.post(f.id + "/deactivate", { ...stop, intent: { ...stop.intent, reason: " " } }, 400);
  const padded = JSON.stringify(stop).padEnd(32768);
  await f.post(f.id + "/deactivate", padded + " ", 413);
  assert.equal((await f.post(f.id + "/deactivate", padded, 200)).state, "inactive");
  const del = await f.command("delete", 2);
  const deleted = await f.post(f.id + "/delete", del, 200);
  assert.equal(deleted.state, "deleted");
  assert.equal(
    await f.scalar("SELECT deleted_by FROM customers WHERE active=0 AND deleted_at IS NOT NULL"),
    f.actor.principal.id,
  );
  assert.equal((await f.act("activate", 3, 409)).error.code, "CUSTOMER_STATE");
  const restored = await f.act("restore", 3);
  assert.equal(restored.state, "inactive");
  assert.equal(
    await f.scalar(
      "SELECT COUNT(*) FROM customers WHERE active=0 AND deleted_at IS NULL AND deleted_by IS NULL",
    ),
    "1",
  );
  assert.deepEqual(await f.post(f.id + "/delete", del, 200), deleted);
  assert.deepEqual(await f.act("activate", 4), {
    id: f.id,
    code: "TEST-" + f.id,
    state: "active",
    revision: 5,
  });
  assert.equal(
    await f.scalar(
      "SELECT COUNT(*) FROM erp_master_versions WHERE before_snapshot IS NOT NULL AND after_snapshot IS NOT NULL AND reason='lifecycle'",
    ),
    "4",
  );
  assert.equal(await f.scalar("SELECT COUNT(*) FROM audit_logs WHERE target_id=?", [f.id]), "4");
});

test("view alone grants no lifecycle action, even before parsing the body", async (t) => {
  const f = await setup(t);
  await f.pool.query("DELETE FROM role_permissions WHERE role_id='system-user'");
  await f.pool.query("INSERT INTO role_permissions VALUES('system-user','customers.view')");
  const { accessToken } = await f.auth.login({
    username: "user01",
    password: f.secrets.userPassword,
  });
  for (const action of ["activate", "deactivate", "delete", "restore"])
    await f.post(f.id + "/" + action, "{".padEnd(20000), 403, accessToken);
});

test("a header added after review invalidates deletion even without an order version", async (t) => {
  const f = await setup(t);
  await f.act("deactivate", 1);
  const cmd = await f.command("delete", 2);
  await f.pool.execute(
    "INSERT INTO sales_orders(public_id,code,customer_id,source) VALUES(?,'header',?,0)",
    [randomUUID(), f.id],
  );
  assert.equal((await f.post(f.id + "/delete", cmd, 409)).error.code, "CUSTOMER_PREVIEW_CHANGED");
  assert.equal((await f.act("delete", 2, 409)).error.code, "CUSTOMER_DEPENDENCIES");
});

test("Excel cannot be deleted or activated without verified source evidence", async (t) => {
  const f = await setup(t, "excel_import");
  await f.act("deactivate", 1);
  assert.equal((await f.act("delete", 2, 409)).error.code, "CUSTOMER_DEPENDENCIES");
  assert.equal((await f.act("activate", 2, 409)).error.code, "CUSTOMER_SOURCE");
});

test("a reset price cell still blocks deletion", async (t) => {
  const f = await setup(t);
  const itemId = await f.scalar("SELECT public_id FROM sales_items");
  for (const [generation, price] of [
    [0, "12"],
    [1, "0"],
  ])
    await changePrice(f, f.actor, {
      customerId: f.id,
      itemId,
      defaultRevision: 1,
      generation,
      price,
      key: randomUUID(),
      reason: "price",
    });
  await f.act("deactivate", 1);
  assert.equal((await f.act("delete", 2, 409)).error.code, "CUSTOMER_DEPENDENCIES");
});
