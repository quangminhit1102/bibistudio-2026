import test from "node:test";
import assert from "node:assert/strict";
import { createAccountFixture } from "./helpers/accounts.mjs";

test("unlock is revision-checked, permission-gated and independent of activation", async (t) => {
  const { request, pool, admin, auth, secrets } = await createAccountFixture(t);
  const user = await auth.login({ username: "user01", password: secrets.userPassword });
  const { body: target } = await request("/api/accounts", "POST", {
    username: "locked-member", displayName: "Tài khoản thử nghiệm", password: "Meadow-Wind!392",
  });
  const inactive = await request(`/api/accounts/${target.id}/deactivate`, "PATCH", {revision: target.revision});
  await pool.execute("INSERT INTO user_login_security(user_id,failed_attempts,admin_unlock_required) VALUES (?,5,1) ON DUPLICATE KEY UPDATE failed_attempts=5, admin_unlock_required=1", [target.id]);
  const url = `/api/accounts/${target.id}/unlock`;
  const input = { revision: inactive.body.revision };
  assert.equal((await request(url, "PATCH", input, null)).status, 401);
  assert.equal((await request(url, "PATCH", input, user.accessToken)).status, 403);
  assert.equal((await request(url, "PATCH", {revision: target.revision})).status, 409);
  assert.equal((await request(`/api/accounts/${admin.profile.id}/unlock`, "PATCH", {revision: admin.profile.revision})).status, 403);
  await pool.query("INSERT INTO role_permissions(role_id,permission_id) VALUES ('system-user','account.unlock')");
  const unlocked = await request(url, "PATCH", input, user.accessToken);
  assert.equal(unlocked.status, 200);
  assert.equal(unlocked.body.active, false);
  assert.equal(unlocked.body.loginLock.adminUnlockRequired, false);
  const repeated = await request(url, "PATCH", {revision: unlocked.body.revision});
  assert.equal(repeated.status, 200);
  assert.equal(repeated.body.revision, unlocked.body.revision);
  const [[audit]] = await pool.execute("SELECT COUNT(*) n FROM audit_logs WHERE action='account.unlock' AND target_id=?", [target.id]);
  assert.equal(Number(audit.n), 1);
});
