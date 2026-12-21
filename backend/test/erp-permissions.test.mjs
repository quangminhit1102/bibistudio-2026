import test from "node:test";
import assert from "node:assert/strict";
import { createAccountFixture } from "./helpers/accounts.mjs";
import { createErpFixture } from "./helpers/erp.mjs";
import { seedIdentity } from "../dist/db/seed.js";
import { permissionDefinitions } from "../dist/authorization/registry.js";
import { hasPermission, assertPermission } from "../dist/authorization/permissions.js";

const contracts = {
  sales: [
    "export",
    "view",
    "import",
    "create",
    "clone",
    "print",
    "price_override",
    "vat_toggle",
    "confirm",
    "edit",
    "hide",
    "unhide",
    "void",
    "history",
  ],
  stock: [
    "export",
    "view",
    "receive",
    "update_receipt",
    "confirm",
    "void",
    "history",
    "adjust",
    "override",
  ],
  pricing: ["view", "update", "history", "export"],
  sales_items: ["view", "import", "create", "update", "deactivate", "activate", "delete", "export"],
  customers: [
    "export",
    "view",
    "import",
    "create",
    "update",
    "deactivate",
    "activate",
    "delete",
    "restore",
    "history",
  ],
  reports: ["view", "export"],
  imports: ["preview", "map", "commit", "reconcile"],
  catalogue_erp: ["read"],
};
const codes = Object.entries(contracts).flatMap(([resource, actions]) =>
  actions.map((action) => `${resource}.${action}`),
);

test("ERP registry defines exact isolated capabilities with Vietnamese labels", () => {
  const definitions = permissionDefinitions.filter((p) =>
    Object.keys(contracts).includes(p.code.split(".")[0]),
  );
  assert.deepEqual(definitions.map((p) => p.code).sort(), [...codes].sort());
  assert.equal(
    new Set(permissionDefinitions.map((p) => p.code)).size,
    permissionDefinitions.length,
  );
  for (const p of definitions) assert.ok(p.description && !p.description.includes("undefined"));
});

test("customer grants do not inherit Website or import privileges", async (t) => {
  const f = await createErpFixture(t);
  await f.pool.query(
    "DELETE FROM permissions WHERE code LIKE 'customers.%' AND code NOT IN ('customers.view','customers.import')",
  );
  await f.pool.query(
    "INSERT INTO role_permissions(role_id,permission_id) VALUES ('system-user','customer.update'),('system-user','customers.import')",
  );
  await seedIdentity(f.pool, f.secrets);
  await seedIdentity(f.pool, f.secrets);
  const customerActions = (
    await f.rows("SELECT code FROM permissions WHERE code LIKE 'customers.%'")
  ).map(({ code }) => code.split(".")[1]);
  assert.deepEqual(customerActions.sort(), [
    "activate",
    "create",
    "deactivate",
    "delete",
    "export",
    "history",
    "import",
    "restore",
    "update",
    "view",
  ]);
  const user = await f.auth.login({ username: "user01", password: f.secrets.userPassword });
  const { principal } = await f.auth.authenticate(user.accessToken);
  assert.deepEqual([...principal.permissions].sort(), [
    "customer.update",
    "customer_access.view",
    "customers.import",
  ]);
  for (const action of customerActions) {
    const code = `customers.${action}`;
    assert.equal(hasPermission(principal, code), action === "import", code);
    assert.equal(hasPermission(f.actor.principal, code), true, code);
  }
});

test("ERP foundation belongs only to Kinh doanh and grants no Website administration", async (t) => {
  const f = await createAccountFixture(t);
  const [permissions] = await f.pool.query("SELECT code FROM permissions");
  for (const code of codes)
    assert.ok(
      permissions.some((p) => p.code === code),
      code,
    );
  const initial = await f.auth.login({ username: "user01", password: f.secrets.userPassword });
  assert.deepEqual((await f.auth.authenticate(initial.accessToken)).principal.permissions, [
    "customer_access.view",
  ]);
  await f.pool.query("DELETE FROM role_permissions WHERE role_id='system-user'");
  for (const code of codes.filter((c) => !c.startsWith("catalogue_erp.")))
    await f.pool.execute(
      "INSERT INTO role_permissions(role_id,permission_id) VALUES('system-user',?)",
      [code],
    );
  const user = await f.auth.login({ username: "user01", password: f.secrets.userPassword });
  const { principal } = await f.auth.authenticate(user.accessToken);
  assert.equal(principal.fullAccess, false);
  assert.deepEqual(
    [...principal.permissions].sort(),
    codes.filter((c) => !c.startsWith("catalogue_erp.")).sort(),
  );
  for (const code of [
    "account.update",
    "role.assign_permission",
    "permission.view",
    "audit.view",
    "settings.update",
    "product.view",
    "post.view",
    "customer.view",
    "sales_slip.view",
  ]) {
    assert.equal(hasPermission(principal, code), false, code);
    assert.throws(
      () => assertPermission(principal, code),
      (e) => e.status === 403,
    );
  }
  assert.equal((await f.request("/api/accounts", "GET", undefined, user.accessToken)).status, 403);
  assert.equal((await f.request("/api/roles", "GET", undefined, user.accessToken)).status, 403);
  assert.deepEqual(
    (await f.request("/api/erp/availability", "GET", undefined, user.accessToken)).body,
    { ready: false },
  );
  for (const path of ["/api/erp/customers", "/api/erp/items", "/api/erp/prices"]) {
    assert.equal((await f.request(path, "GET", undefined, user.accessToken)).status, 503);
    assert.equal((await f.request(path, "GET", undefined, null)).status, 401);
  }
  for (const path of ["/api/erp/sales", "/api/erp/imports"])
    for (const method of ["GET", "POST"])
      assert.equal(
        (await f.request(path, method, method === "POST" ? {} : undefined, user.accessToken))
          .status,
        404,
      );
});

test("legacy grants do not imply ERP imports", async (t) => {
  const f = await createAccountFixture(t);
  await f.pool.query("DELETE FROM role_permissions WHERE role_id='system-user'");
  for (const code of ["sales_slip.view", "sales_slip.update", "customer.view", "product.export"])
    await f.pool.execute(
      "INSERT INTO role_permissions(role_id,permission_id) VALUES('system-user',?)",
      [code],
    );
  const user = await f.auth.login({ username: "user01", password: f.secrets.userPassword });
  const { principal } = await f.auth.authenticate(user.accessToken);
  assert.equal(hasPermission(principal, "sales_slip.view"), true);
  for (const code of codes) assert.equal(hasPermission(principal, code), false, code);
  for (const path of ["/api/erp/customers", "/api/erp/items", "/api/erp/prices"])
    assert.equal((await f.request(path, "GET", undefined, user.accessToken)).status, 403);
  assert.throws(
    () => assertPermission(principal, "imports.commit"),
    (e) => e.status === 403,
  );
});
