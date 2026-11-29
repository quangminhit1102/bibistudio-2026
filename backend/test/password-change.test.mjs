import assert from "node:assert/strict";
import test from "node:test";
import { createProfileFixture } from "./helpers/profiles.mjs";

test("legacy login issues only a restricted challenge, rotates once and revokes previous sessions", async (t) => {
  const f = await createProfileFixture(t);
  await f.pool.execute("DELETE FROM user_login_security WHERE user_id=?", [f.user.profile.id]);
  const headers = {
    Origin: f.config.allowedOrigins[0],
    "Content-Type": "application/json",
    "X-Bibi-Request": "1",
  };
  const post = (path, body, cookie) =>
    fetch(f.base + "/api/auth/" + path, {
      method: "POST",
      headers: { ...headers, ...(cookie && { Cookie: cookie }) },
      body: JSON.stringify(body),
    });
  const login = () => post("login", { username: "user01", password: f.secrets.userPassword });
  const response = await login();
  assert.deepEqual(await response.json(), { status: "password_change_required" });
  const cookie = response.headers.getSetCookie().find((v) => v.startsWith("bibi_password_change="));
  assert.match(cookie, /HttpOnly/);
  const pair = cookie.split(";")[0];
  const status = () =>
    fetch(f.base + "/api/auth/password-change-status", { headers: { Cookie: pair } });
  assert.equal((await status()).status, 200);
  await assert.rejects(f.auth.authenticate(f.user.accessToken));
  await assert.rejects(f.auth.refresh(f.user.refreshToken));
  const payload = { newPassword: "Lovely-Lantern!148", confirmPassword: "Lovely-Lantern!148" };
  const changes = await Promise.all([
    post("change-password", payload, pair),
    post("change-password", payload, pair),
  ]);
  assert.deepEqual(changes.map((r) => r.status).sort(), [204, 401]);
  assert.equal((await status()).status, 401);
  assert.equal((await login()).status, 401);
  assert.ok(
    (await f.auth.login({ username: "user01", password: payload.newPassword })).accessToken,
  );
});

test("password challenge expires at its exact ten-minute boundary", async (t) => {
  const f = await createProfileFixture(t);
  await f.pool.execute("DELETE FROM user_login_security WHERE user_id=?", [f.master.profile.id]);
  const login = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
  f.clock.advance(600000);
  await assert.rejects(f.auth.checkChallenge(login.challengeToken), { status: 401 });
});
test("legacy short password is accepted for a challenge; logout, state changes and account locks invalidate it", async (t) => {
  const f = await createProfileFixture(t);
  const { hashPassword } = await import("../dist/auth/password.js");
  const id = f.user.profile.id;
  const legacy = "old123";
  await f.pool.execute("UPDATE users SET password_hash=? WHERE id=?", [
    await hashPassword(legacy),
    id,
  ]);
  await f.pool.execute("UPDATE user_login_security SET password_policy_version=0 WHERE user_id=?", [
    id,
  ]);
  const login = () => f.auth.login({ username: "user01", password: legacy });
  const token = (await login()).challengeToken;
  assert.equal(typeof token, "string");
  const [[stored]] = await f.pool.execute(
    "SELECT token_hash FROM password_change_challenges WHERE user_id=?",
    [id],
  );
  assert.match(stored.token_hash, /^[a-f0-9]{64}$/);
  assert.notEqual(stored.token_hash, token);
  await f.auth.discardChallenge(token);
  await assert.rejects(f.auth.checkChallenge(token), { status: 401 });
  const next = (await login()).challengeToken;
  await f.pool.execute("UPDATE users SET auth_version=auth_version+1 WHERE id=?", [id]);
  await assert.rejects(f.auth.checkChallenge(next), { status: 401 });
  const final = (await login()).challengeToken;
  await f.pool.execute("UPDATE user_login_security SET admin_unlock_required=1 WHERE user_id=?", [
    id,
  ]);
  await assert.rejects(f.auth.changeRequiredPassword(final, "Lovely-Lantern!148"), { status: 401 });
  await f.pool.execute("UPDATE user_login_security SET admin_unlock_required=0 WHERE user_id=?", [
    id,
  ]);
  await f.pool.execute("UPDATE users SET active=0 WHERE id=?", [id]);
  await assert.rejects(f.auth.checkChallenge(final), { status: 401 });
});
