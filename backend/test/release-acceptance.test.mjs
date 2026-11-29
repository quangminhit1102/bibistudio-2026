import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAuthFixture } from "./helpers/auth.mjs";
import { serve } from "./helpers/http.mjs";
import { createApp } from "../dist/app.js";
import { createCatalogue } from "../dist/visitors/catalogue.js";

test("legacy probe changes its own password before using the updated maintenance secret", async (t) => {
  const { hashPassword } = await import("../dist/auth/password.js");
  const { readPrivateEnvironment } = await import("../dist/db/private-env.js");
  const { rotateLegacyReleaseProbe, verifyReleaseProbe } = await import("../dist/db/release-probe.js");
  const f = await createAuthFixture(t);
  f.clock.set(new Date());
  const id = "adf92109-e744-4078-9c1e-e7714e0841b1";
  const oldPassword = "legacy-only";
  const nextPassword = "T3st-only-next!password";
  await f.pool.execute(
    "INSERT INTO users(id,username,display_name,password_hash) VALUES (?,'bibi_release_probe','Release probe',?)",
    [id, await hashPassword(oldPassword)],
  );
  const secret = randomBytes(32).toString("hex");
  const catalogue = createCatalogue({
    version: 1,
    routes: [{ path: "/products/test-notebook", label: "Test" }],
    products: [{ slug: "test-notebook", name: "Test" }],
  });
  const release = { releaseId: "a".repeat(40) + "-123", sourceSha: "a".repeat(40) };
  const baseUrl = await serve(t, createApp(release, {
    db: f.pool, config: f.config, clock: { now: () => new Date() },
    analytics: { pool: f.pool, catalogue, cookieSecure: false, idSecret: randomBytes(32).toString("hex"), probeSecret: secret },
  }));
  const dir = await realpath(await mkdtemp(join(tmpdir(), "bibi-probe-rotation-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const maintenance = join(dir, "maintenance.env");
  const staged = join(dir, "maintenance.next.env");
  const writeConfig = (path, password) =>
    writeFile(path, `RELEASE_PROBE_PASSWORD=${password}\nRELEASE_PROBE_SECRET=${secret}\n`, { mode: 0o600, flag: "wx" });
  await writeConfig(maintenance, oldPassword);
  await writeConfig(staged, nextPassword);
  const options = {
    pool: f.pool, baseUrl, origin: f.config.allowedOrigins[0], release, catalogue, allowLocal: true,
  };
  const fromConfig = () => ({
    ...options,
    password: readPrivateEnvironment(maintenance).RELEASE_PROBE_PASSWORD,
    secret: readPrivateEnvironment(maintenance).RELEASE_PROBE_SECRET,
  });
  await assert.rejects(verifyReleaseProbe(fromConfig()), { step: "login" });
  await rotateLegacyReleaseProbe(fromConfig(), readPrivateEnvironment(staged).RELEASE_PROBE_PASSWORD);
  await rename(staged, maintenance);
  assert.equal((await verifyReleaseProbe(fromConfig())).ok, true);
  assert.equal((await f.auth.login({ username: "bibi_release_probe", password: nextPassword })).profile.id, id);
  await assert.rejects(f.auth.login({ username: "bibi_release_probe", password: oldPassword }));
});

test("fresh release probes require a compliant password", async (t) => {
  const { seedProbeIdentity } = await import("../dist/db/probe-identity.js");
  const { pool } = await createAuthFixture(t);
  await assert.rejects(seedProbeIdentity(pool, "only-test-probe-777"), { code: "INVALID_INPUT" });
  const [[row]] = await pool.query("SELECT COUNT(*) n FROM users WHERE username='bibi_release_probe'");
  assert.equal(row.n, 0);
});

test("release-only identity is idempotent, unprivileged and refuses changed grants", async (t) => {
  const { seedProbeIdentity } = await import("../dist/db/probe-identity.js");
  const f = await createAuthFixture(t);
  const password = "Only-test-Probe!777";
  await seedProbeIdentity(f.pool, password);
  const first = await f.auth.login({ username: "bibi_release_probe", password });
  assert.equal(first.profile.isMaster, false);
  assert.equal(first.profile.fullAccess, false);
  assert.deepEqual(first.profile.permissions, []);
  await seedProbeIdentity(f.pool, "Only-test-Changed!888");
  await f.auth.login({ username: "bibi_release_probe", password });
  await f.pool.execute("INSERT INTO user_roles(user_id,role_id) VALUES (?,'system-user')", [first.profile.id]);
  await assert.rejects(seedProbeIdentity(f.pool, password), /probe/i);
});
test("real HTTP release acceptance checks restricted login, refresh/logout and tagged product interest", async (t) => {
  const { seedProbeIdentity } = await import("../dist/db/probe-identity.js");
  const { verifyReleaseProbe } = await import("../dist/db/release-probe.js");
  const f = await createAuthFixture(t);
  f.clock.set(new Date());
  const secret = randomBytes(32).toString("hex");
  const password = "Only-test-Probe!777";
  await seedProbeIdentity(f.pool, password);
  const catalogue = createCatalogue({ version: 1, routes: [{ path: "/products/test-notebook", label: "Test" }], products: [{ slug: "test-notebook", name: "Test" }] });
  const release = { releaseId: "a".repeat(40) + "-123", sourceSha: "a".repeat(40) };
  const baseUrl = await serve(t, createApp(release, {
    db: f.pool, config: f.config, clock: { now: () => new Date() },
    analytics: { pool: f.pool, catalogue, cookieSecure: false, idSecret: randomBytes(32).toString("hex"), probeSecret: secret },
  }));
  const options = { pool: f.pool, baseUrl, origin: f.config.allowedOrigins[0], secret, password, release, catalogue, allowLocal: true };
  const receipt = await verifyReleaseProbe(options);
  assert.equal(receipt.ok, true);
  assert.equal(receipt.auth, true);
  assert.equal(receipt.rbac, true);
  assert.equal(receipt.analytics, true);
  const [[row]] = await f.pool.query("SELECT COUNT(*) n FROM refresh_token_sessions s JOIN users u ON u.id=s.user_id WHERE u.username='bibi_release_probe' AND s.revoked_at IS NULL");
  assert.equal(row.n, 0);
  await assert.rejects(verifyReleaseProbe({ ...options, release: { ...release, releaseId: "wrong-release" } }), {
    step: "version",
    reason: "unexpected result, after GET /api/version HTTP 200",
  });
  await assert.rejects(verifyReleaseProbe({ ...options, password: "Wrong-test-Probe!777" }), {
    step: "login",
    reason: "unexpected result, after POST /api/auth/login HTTP 401",
  });
  const empty = createServer((_req, res) => res.writeHead(200).end());
  await new Promise((resolve) => empty.listen(0, "127.0.0.1", resolve));
  t.after(() => empty.close());
  await assert.rejects(verifyReleaseProbe({ ...options, baseUrl: `http://127.0.0.1:${empty.address().port}` }), {
    step: "version",
    reason: "SyntaxError, after GET /api/version HTTP 200",
  });
  const closed = `http://127.0.0.1:${empty.address().port}`;
  await new Promise((resolve) => empty.close(resolve));
  await assert.rejects(verifyReleaseProbe({ ...options, baseUrl: closed }), {
    step: "version",
    reason: "TypeError ECONNREFUSED, GET /api/version got no response",
  });
  await f.pool.query("UPDATE users SET active=0 WHERE username='bibi_release_probe'");
  await assert.rejects(verifyReleaseProbe(options), { step: "probe account", reason: /^Error, no request sent$/ });
});
test("an error is named by its class and code, never by its message", async () => {
  const { errorKind } = await import("../dist/db/release-probe.js");
  assert.equal(errorKind(Object.assign(new Error("Access denied for user 'bibi'@'10.0.0.5'"), { code: "ER_ACCESS_DENIED_ERROR" })), "Error ER_ACCESS_DENIED_ERROR");
  assert.equal(errorKind(new TypeError("fetch failed", { cause: Object.assign(new Error("x"), { code: "ECONNRESET" }) })), "TypeError ECONNRESET");
  assert.equal(errorKind(Object.assign(new Error("x"), { code: "secret value", name: "p@ss word" })), "Error");
  assert.equal(errorKind("p@ss"), "unknown error");
});
