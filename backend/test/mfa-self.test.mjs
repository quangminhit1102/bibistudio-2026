import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { TOTP } from "otpauth";
import { createAuthFixture } from "./helpers/auth.mjs";
import { serve } from "./helpers/http.mjs";
import { createApp } from "../dist/app.js";
import { readMfaConfig, validOtp } from "../dist/auth/admin-mfa.js";

async function setup(t, username = "user01") {
  const f = await createAuthFixture(t);
  f.config.mfa = readMfaConfig({ AUTH_MFA_ENCRYPTION_KEY: randomBytes(32).toString("hex") });
  const base = await serve(
    t,
    createApp(
      { releaseId: "test", sourceSha: "test" },
      { db: f.pool, config: f.config, clock: f.clock },
    ),
  );
  const credentials = {
    username,
    password: username === "admin" ? f.secrets.masterPassword : f.secrets.userPassword,
  };
  const login = (otp) => f.auth.login({ ...credentials, otp });
  const session = await login();
  const request = async (body, token = session.accessToken) => {
    const res = await fetch(base + "/api/auth/mfa", {
      method: body ? "POST" : "GET",
      headers: {
        Origin: f.config.allowedOrigins[0],
        "Content-Type": "application/json",
        "X-Bibi-Request": "1",
        Authorization: "Bearer " + token,
      },
      body: JSON.stringify(body),
    });
    const result = await res.json();
    if (res.ok) assert.equal(res.headers.get("cache-control"), "no-store");
    return result;
  };
  const password = credentials.password;
  const start = () => request({ action: "start", password });
  const confirm = ({ ticket, seed }) => ({
    action: "confirm",
    ticket,
    otp: new TOTP({ secret: seed }).generate({ timestamp: +f.clock.now() }),
  });
  return { ...f, request, start, confirm, login, password, session };
}
test("self enrollment, encrypted storage, single-use recovery, verified disable and revocation", async (t) => {
  const f = await setup(t);
  assert.equal((await f.request()).enabled, false);
  assert.equal(
    (await f.request({ action: "start", password: "wrong" })).error.code,
    "PASSWORD_INVALID",
  );
  const pending = await f.start();
  assert.equal(new Set(pending.codes).size, 8);
  const command = f.confirm(pending);
  const invalid = ["123456", "654321", "888888", "000000"].find(
    (value) => !validOtp(pending.seed, value, f.clock.now()),
  );
  assert.equal((await f.request({ ...command, otp: invalid })).error.code, "MFA_INVALID");
  assert.equal((await f.request()).enabled, false);
  assert.equal((await f.request(command)).changed, true);
  await assert.rejects(f.auth.refresh(f.session.refreshToken), { code: "UNAUTHENTICATED" });
  await assert.rejects(f.login(), { code: "MFA_REQUIRED" });
  await assert.rejects(f.login(command.otp), { code: "MFA_INVALID" });
  const [rows] = await f.pool.query("SELECT * FROM user_authenticators");
  const [audit] = await f.pool.query("SELECT * FROM audit_logs");
  for (const secret of [pending.seed, ...pending.codes])
    assert.ok(!JSON.stringify([rows, audit]).includes(secret));
  const pair = await Promise.allSettled([f.login(pending.codes[0]), f.login(pending.codes[0])]);
  assert.equal(pair.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(pair.find((x) => x.status === "rejected").reason.code, "MFA_INVALID");
  const token = pair.find((x) => x.status === "fulfilled").value.accessToken;
  assert.equal((await f.request(undefined, token)).remaining, 7);
  const disable = { action: "disable", password: f.password, otp: pending.codes[1] };
  assert.equal(
    (await f.request({ ...disable, password: "wrong" }, token)).error.code,
    "PASSWORD_INVALID",
  );
  assert.equal((await f.request(disable, token)).changed, true);
  await assert.rejects(f.auth.authenticate(token), { code: "UNAUTHENTICATED" });
  assert.ok((await f.login()).accessToken);
});
test("setup is session bound, time limited, tamper resistant and rate limited", async (t) => {
  const f = await setup(t);
  const pending = await f.start();
  const command = f.confirm(pending);
  const token = (await f.login()).accessToken;
  assert.equal((await f.request(command, token)).error.code, "MFA_EXPIRED");
  assert.equal(
    (await f.request({ ...command, ticket: command.ticket.slice(0, -6) })).error.code,
    "MFA_EXPIRED",
  );
  f.clock.advance(600001);
  assert.equal((await f.request(command)).error.code, "MFA_EXPIRED");
  for (let i = 0; i < 7; i++) await f.request(command);
  assert.equal((await f.request(command)).error.code, "RATE_LIMITED");
});
test("mandatory enrollment cannot be disabled and missing key cannot bypass MFA", async (t) => {
  const f = await setup(t, "admin");
  const pending = await f.start();
  assert.equal((await f.request(f.confirm(pending))).changed, true);
  f.config.mfa.requirePrivileged = true;
  const token = (await f.login(pending.codes[0])).accessToken;
  assert.equal(
    (await f.request({ action: "disable", otp: pending.codes[1], password: f.password }, token))
      .error.code,
    "MFA_DENIED",
  );
  f.config.mfa.key = undefined;
  await assert.rejects(f.login(), { code: "MFA_UNAVAILABLE" });
});

test("legacy enrollment remains operator managed and cannot be overwritten", async (t) => {
  const f = await setup(t);
  const seed = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  f.config.mfa.seeds.set(f.session.profile.id, seed);
  const session = await f.login(new TOTP({ secret: seed }).generate({ timestamp: +f.clock.now() }));
  const status = await f.request(undefined, session.accessToken);
  assert.equal(status.managed, true);
  assert.equal(status.enabled, true);
  assert.equal(
    (await f.request({ action: "start", password: f.password }, session.accessToken)).error.code,
    "MFA_DENIED",
  );
});
