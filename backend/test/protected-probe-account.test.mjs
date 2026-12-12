import test from "node:test";
import assert from "node:assert/strict";
import { createProfileFixture } from "./helpers/profiles.mjs";
import { seedProbeIdentity, assertProbeIdentity } from "../dist/db/probe-identity.js";

const password = "Only-test-Probe!777";

test("reserved probe names cannot be created or assigned to ordinary accounts", async (t) => {
  const f = await createProfileFixture(t);
  const [[user]] = await f.pool.query("SELECT * FROM users WHERE username='user01'");
  for (const username of ["bibi_release_probe", " BIBI_RELEASE_PROBE "]) {
    const created = await f.request("/api/accounts", "POST", {
      username,
      displayName: "Reserved",
      password,
    });
    assert.equal(created.status, 403);
    assert.equal((await created.json()).error.code, "PROTECTED_ACCOUNT");
    const renamed = await f.request(`/api/accounts/${user.id}`, "PUT", {
      username,
      revision: user.revision,
    });
    assert.equal(renamed.status, 403);
    assert.equal((await renamed.json()).error.code, "PROTECTED_ACCOUNT");
  }
  const [[after]] = await f.pool.query("SELECT * FROM users WHERE id=?", [user.id]);
  assert.deepEqual(after, user);
  const [[count]] = await f.pool.query(
    "SELECT COUNT(*) n FROM users WHERE username='bibi_release_probe'",
  );
  assert.equal(count.n, 0);
});

test("even the master cannot mutate the probe via accounts, roles or avatar APIs", async (t) => {
  const f = await createProfileFixture(t);
  await seedProbeIdentity(f.pool, password);
  const id = await assertProbeIdentity(f.pool);
  const [[before]] = await f.pool.query("SELECT * FROM users WHERE id=?", [id]);
  const [auditBefore] = await f.pool.query("SELECT * FROM audit_logs WHERE target_id=?", [id]);
  const paths = [
    ["PUT", "", { displayName: "Changed", phone: "0901234567" }],
    ["PUT", "", { username: "renamed-probe" }],
    ["PUT", "", { password: "Only-test-New!888" }],
    ["PATCH", "/deactivate", {}],
    ["PATCH", "/activate", {}],
    ["PATCH", "/roles", { roleIds: ["system-admin"] }],
    ["PATCH", "/roles", { roleIds: [] }],
    ["DELETE", "", {}],
  ];
  for (const [method, path, input] of paths) {
    const response = await f.request(`/api/accounts/${id}${path}`, method, {
      revision: before.revision,
      ...input,
    });
    assert.equal(response.status, 403, `${method} ${path}`);
    const body = await response.json();
    assert.equal(body.error.code, "PROTECTED_ACCOUNT");
    assert.match(body.error.message, /Tài khoản kiểm tra phát hành được bảo vệ/);
  }
  for (const method of ["PUT", "DELETE"]) {
    const response = await fetch(`${f.base}/api/accounts/${id}/avatar`, {
      method,
      headers: {
        Origin: f.config.allowedOrigins[0],
        "X-Bibi-Request": "1",
        Authorization: `Bearer ${f.master.accessToken}`,
        "If-Match": `"${before.revision}"`,
        "Content-Type": "image/png",
      },
      ...(method === "PUT" ? { body: Buffer.from("not decoded for a protected account") } : {}),
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error.code, "PROTECTED_ACCOUNT");
  }
  const masterGrant = await f.request(`/api/accounts/${id}`, "PUT", {
    revision: before.revision,
    isMaster: true,
  });
  assert.equal(masterGrant.status, 400);
  const [[after]] = await f.pool.query("SELECT * FROM users WHERE id=?", [id]);
  assert.deepEqual(after, before);
  const [auditAfter] = await f.pool.query("SELECT * FROM audit_logs WHERE target_id=?", [id]);
  assert.deepEqual(auditAfter, auditBefore);
  assert.equal(await assertProbeIdentity(f.pool), id);
  assert.equal((await f.request(`/api/accounts/${id}`)).status, 200);
});

test("probe login works but normal profile edits and password changes are forbidden", async (t) => {
  const f = await createProfileFixture(t);
  await seedProbeIdentity(f.pool, password);
  const grant = await f.auth.login({ username: "bibi_release_probe", password });
  const id = grant.profile.id;
  const [[before]] = await f.pool.query("SELECT * FROM users WHERE id=?", [id]);
  for (const [path, method, input] of [
    ["/api/profile", "PATCH", { revision: before.revision, displayName: "Changed" }],
    [
      "/api/profile/password",
      "POST",
      {
        currentPassword: password,
        newPassword: "Only-test-New!888",
      },
    ],
  ]) {
    const response = await f.request(path, method, input, grant.accessToken);
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error.code, "PROTECTED_ACCOUNT");
  }
  const [[after]] = await f.pool.query("SELECT * FROM users WHERE id=?", [id]);
  assert.deepEqual(after, before);
  await f.auth.authenticate(grant.accessToken);
  assert.equal(await assertProbeIdentity(f.pool), id);
});

test("an admin can still clear a probe login lock so release checks recover", async (t) => {
  const f = await createProfileFixture(t);
  await seedProbeIdentity(f.pool, password);
  const id = await assertProbeIdentity(f.pool);
  await f.pool.execute(
    "INSERT INTO user_login_security(user_id,failed_attempts,admin_unlock_required) VALUES (?,5,1) ON DUPLICATE KEY UPDATE failed_attempts=5, admin_unlock_required=1",
    [id],
  );
  const [[before]] = await f.pool.query("SELECT * FROM users WHERE id=?", [id]);
  const response = await f.request(`/api/accounts/${id}/unlock`, "PATCH", {
    revision: before.revision,
  });
  assert.equal(response.status, 200);
  const [[state]] = await f.pool.query(
    "SELECT failed_attempts,admin_unlock_required FROM user_login_security WHERE user_id=?",
    [id],
  );
  assert.deepEqual([state.failed_attempts, state.admin_unlock_required], [0, 0]);
  assert.equal(await assertProbeIdentity(f.pool), id);
});
