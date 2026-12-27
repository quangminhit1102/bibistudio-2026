import test from "node:test";
import assert from "node:assert/strict";
import { TOTP } from "otpauth";
import { createAuthFixture } from "./helpers/auth.mjs";
import { serve } from "./helpers/http.mjs";
import { createApp } from "../dist/app.js";
import { createAuthService } from "../dist/auth/service.js";
import { readMfaConfig, validOtp } from "../dist/auth/admin-mfa.js";

// Public RFC 6238 test vector, SHA1.
const seed = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const other = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const code = (clock, secret = seed) => new TOTP({ secret }).generate({ timestamp: +clock.now() });
async function setup(t, username = "user01") {
  const f = await createAuthFixture(t);
  const [[{ id }]] = await f.pool.execute("SELECT id FROM users WHERE username=?", [username]);
  const credentials = {
    username,
    password: username === "admin" ? f.secrets.masterPassword : f.secrets.userPassword,
  };
  const configure = (key) => ({
    ...f.config,
    mfa: readMfaConfig({
      AUTH_REQUIRE_PRIVILEGED_MFA: "true",
      ...(key && { AUTH_TOTP_SEEDS: id + ":" + key }),
    }),
  });
  const service = (key) => createAuthService({ ...f, config: configure(key) });
  return { ...f, id, credentials, configure, service };
}

test("RFC 6238 truncated to six digits, one step drift only", () => {
  for (const seconds of [29, 59, 89]) assert.ok(validOtp(seed, "287082", new Date(seconds * 1000)));
  for (const seconds of [90, 119]) assert.ok(!validOtp(seed, "287082", new Date(seconds * 1000)));
  assert.ok(!validOtp(seed, "94287082", new Date(59000)));
});
test("invalid settings and shared secrets fail closed without echoing them", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const item = id + ":" + seed;
  for (const value of [
    "",
    "admin:" + seed,
    id + ":BAD",
    item + "," + item,
    item + "," + item.replace("001:", "002:"),
  ]) {
    assert.throws(() => readMfaConfig({ AUTH_TOTP_SEEDS: value }), {
      message: "Invalid MFA configuration",
    });
  }
  assert.throws(() => readMfaConfig({ AUTH_REQUIRE_PRIVILEGED_MFA: "yes" }));
});
test("HTTP password check precedes OTP, no partial cookie, atomic use across workers and safe audit", async (t) => {
  const f = await setup(t);
  const base = await serve(
    t,
    createApp(
      { releaseId: "test", sourceSha: "test" },
      { db: f.pool, config: f.configure(seed), clock: f.clock },
    ),
  );
  const login = (body) =>
    fetch(base + "/api/auth/login", {
      method: "POST",
      headers: {
        Origin: f.config.allowedOrigins[0],
        "Content-Type": "application/json",
        "X-Bibi-Request": "1",
      },
      body: JSON.stringify(body),
    });
  const otp = code(f.clock);
  const invalid = otp === "111111" ? "222222" : "111111";
  for (const [extra, reason] of [
    [{ password: "wrong", otp }, "INVALID_CREDENTIALS"],
    [{}, "MFA_REQUIRED"],
    [{ otp: invalid }, "MFA_INVALID"],
  ]) {
    const res = await login({ ...f.credentials, ...extra });
    assert.equal(res.headers.get("set-cookie"), null);
    const body = await res.json();
    assert.equal(body.error.code, reason);
    assert.equal(body.accessToken, undefined);
  }
  const [[{ n }]] = await f.pool.query("SELECT COUNT(*) n FROM refresh_token_sessions");
  assert.equal(n, 0);
  const request = { ...f.credentials, otp };
  const both = await Promise.allSettled([
    f.service(seed).login(request),
    f.service(seed).login(request),
  ]);
  assert.deepEqual(both.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(both.find((r) => r.status === "rejected").reason.code, "MFA_INVALID");
  f.clock.advance(30000);
  assert.equal((await login(request)).status, 401);
  const ok = await login({ ...f.credentials, otp: code(f.clock) });
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("set-cookie"), /HttpOnly/);
  const [events] = await f.pool.query(
    "SELECT action,metadata FROM audit_logs WHERE action LIKE 'auth.mfa%'",
  );
  assert.ok(events.some((e) => e.action === "auth.mfa_failure"));
  assert.ok(events.some((e) => e.action === "auth.mfa_success"));
  for (const e of events)
    assert.deepEqual(typeof e.metadata === "string" ? JSON.parse(e.metadata) : e.metadata, {});
});
test("pre-enrollment and rotated sessions cannot authenticate or refresh", async (t) => {
  const f = await setup(t);
  const old = await f.auth.login(f.credentials);
  const enrolled = f.service(seed);
  const current = await enrolled.login({ ...f.credentials, otp: code(f.clock) });
  assert.ok(await enrolled.authenticate(current.accessToken));
  const refreshed = await enrolled.refresh(current.refreshToken);
  for (const [service, grant] of [
    [enrolled, old],
    [f.service(other), refreshed],
  ]) {
    await assert.rejects(service.authenticate(grant.accessToken), { code: "UNAUTHENTICATED" });
    await assert.rejects(service.refresh(grant.refreshToken), { code: "UNAUTHENTICATED" });
  }
  f.clock.advance(1800000);
  await assert.rejects(enrolled.refresh(refreshed.refreshToken), { code: "UNAUTHENTICATED" });
});
test("legacy password challenge is bound to the successful MFA configuration", async (t) => {
  const f = await setup(t);
  await f.pool.execute("UPDATE user_login_security SET password_policy_version=0 WHERE user_id=?", [
    f.id,
  ]);
  const old = await f.auth.login(f.credentials);
  const enrolled = f.service(seed);
  await assert.rejects(enrolled.checkChallenge(old.challengeToken), { code: "CHALLENGE_EXPIRED" });
  await assert.rejects(enrolled.login(f.credentials), { code: "MFA_REQUIRED" });
  const current = await enrolled.login({ ...f.credentials, otp: code(f.clock) });
  assert.equal(current.status, "password_change_required");
  await enrolled.checkChallenge(current.challengeToken);
  await assert.rejects(
    f.service(other).changeRequiredPassword(current.challengeToken, "Example-Test!2026"),
    { code: "CHALLENGE_EXPIRED" },
  );
  assert.deepEqual(
    await enrolled.changeRequiredPassword(current.challengeToken, "Example-Test!2026"),
    { changed: true },
  );
});
test("privileged enrollment gate, sliding 30m idle and hard eight hour expiry", async (t) => {
  const f = await setup(t, "admin");
  let grant = await f.auth.login(f.credentials);
  const enforced = f.service();
  await assert.rejects(enforced.login(f.credentials), { code: "MFA_ENROLLMENT_REQUIRED" });
  await assert.rejects(enforced.refresh(grant.refreshToken), { code: "UNAUTHENTICATED" });
  const [[{ n }]] = await f.pool.query(
    "SELECT COUNT(*) n FROM audit_logs WHERE action='auth.mfa_enrollment_required'",
  );
  assert.equal(n, 1);
  for (let i = 0; i < 16; i++) {
    f.clock.advance(1800000 - 1);
    grant = await f.auth.refresh(grant.refreshToken);
  }
  f.clock.advance(16);
  await assert.rejects(f.auth.refresh(grant.refreshToken), { code: "UNAUTHENTICATED" });
});

test("correct password alone cannot reset failed second factors", async (t) => {
  const f = await setup(t);
  const auth = f.service(seed);
  for (let i = 0; i < 5; i++) {
    await assert.rejects(auth.login(f.credentials), { code: "MFA_REQUIRED" });
    await assert.rejects(auth.login({ ...f.credentials, otp: "111111" }), { code: "MFA_INVALID" });
  }
  await assert.rejects(auth.login({ ...f.credentials, otp: code(f.clock) }), {
    code: "LOGIN_LOCKED",
  });
  f.clock.advance(60000);
  const grant = await auth.login({ ...f.credentials, otp: code(f.clock) });
  assert.ok(grant.accessToken);
});
