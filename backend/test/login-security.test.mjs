import assert from "node:assert/strict";
import test from "node:test";
import { createAuthFixture } from "./helpers/auth.mjs";
import { createAuthService } from "../dist/auth/service.js";

test("parallel failures serialize, ordinary lock survives service restart and locked attempts", async (t) => {
  const fixture = await createAuthFixture(t);
  const { auth, secrets, pool, clock } = fixture;
  const wrong = { username: "user01", password: "incorrect" };
  const correct = { username: "user01", password: secrets.userPassword };
  const fail = () => assert.rejects(auth.login(wrong), { code: "INVALID_CREDENTIALS" });
  await Promise.all(Array.from({ length: 4 }, fail));
  await auth.login(correct);
  await Promise.all(Array.from({ length: 5 }, fail));
  const restarted = createAuthService(fixture);
  await assert.rejects(restarted.login(correct), {
    code: "LOGIN_LOCKED",
    details: { retryAt: new Date(+clock.now() + 60000).toISOString() },
  });
  const read = () =>
    pool
      .query(
        "SELECT s.* FROM user_login_security s JOIN users u ON u.id=s.user_id WHERE u.username='user01'",
      )
      .then(([rows]) => rows);
  const before = await read();
  assert.equal(before[0].failed_attempts, 5);
  await fail();
  await assert.rejects(auth.login(correct), { code: "LOGIN_LOCKED" });
  assert.deepEqual(await read(), before);
  clock.advance(60000);
  await restarted.login(correct);
  await pool.execute("UPDATE user_login_security SET admin_unlock_required=1 WHERE user_id=?", [
    before[0].user_id,
  ]);
  clock.advance(86400000);
  await assert.rejects(restarted.login(correct), {
    code: "LOGIN_LOCKED",
    details: { adminUnlockRequired: true },
  });
});

test("master delays escalate at exact expiry, cap and reset after successful login", async (t) => {
  const { auth, secrets, clock } = await createAuthFixture(t);
  const fail = () =>
    assert.rejects(auth.login({ username: "admin", password: "incorrect" }), {
      code: "INVALID_CREDENTIALS",
    });
  const correct = { username: "admin", password: secrets.masterPassword };
  await Promise.all(Array.from({ length: 4 }, fail));
  for (const seconds of [60, 300, 900, 3600, 3600]) {
    await fail();
    const retryAt = new Date(+clock.now() + seconds * 1000).toISOString();
    clock.advance(seconds * 1000 - 1);
    await fail();
    await assert.rejects(auth.login(correct), { code: "LOGIN_LOCKED", details: { retryAt } });
    clock.advance(1);
  }
  await auth.login(correct);
  await fail();
  await auth.login(correct);
});

test("overlapping correct and wrong attempts preserve one serialized outcome", async (t) => {
  const { auth, secrets, pool } = await createAuthFixture(t);
  const fail = () =>
    assert.rejects(auth.login({ username: "user01", password: "incorrect" }), {
      code: "INVALID_CREDENTIALS",
    });
  await Promise.all(Array.from({ length: 4 }, fail));
  const [correct, wrong] = await Promise.allSettled([
    auth.login({ username: "user01", password: secrets.userPassword }),
    fail(),
  ]);
  assert.equal(wrong.status, "fulfilled");
  const [[state]] = await pool.query(
    "SELECT s.failed_attempts,s.admin_unlock_required FROM user_login_security s JOIN users u ON u.id=s.user_id WHERE u.username='user01'",
  );
  if (correct.status === "rejected") {
    assert.equal(correct.reason.code, "LOGIN_LOCKED");
    assert.deepEqual([state.failed_attempts, state.admin_unlock_required], [5, 0]);
  } else {
    assert.deepEqual([state.failed_attempts, state.admin_unlock_required], [1, 0]);
  }
});

test("unknown, disabled and deleted accounts never allocate login state", async (t) => {
  const { auth, pool, secrets } = await createAuthFixture(t);
  await pool.query("UPDATE users SET active=0 WHERE username='user01'");
  await pool.query("UPDATE users SET deleted_at=CURRENT_TIMESTAMP(3) WHERE username='admin'");
  const [[{ n: before }]] = await pool.query("SELECT COUNT(*) n FROM user_login_security");
  for (const [username, password] of [
    ["missing", "incorrect"],
    ["user01", secrets.userPassword],
    ["admin", secrets.masterPassword],
  ]) {
    await assert.rejects(auth.login({ username, password }), {
      code: "INVALID_CREDENTIALS",
      details: undefined,
    });
  }
  const [[{ n }]] = await pool.query("SELECT COUNT(*) n FROM user_login_security");
  assert.equal(n, before);
});

test("auth cleanup removes expired challenges in bounded batches", async (t) => {
  const { pool, clock } = await createAuthFixture(t);
  const { cleanupAuthSessions } = await import("../dist/auth/cleanup.js");
  for (const [key, offset] of [
    ["a", -1],
    ["b", 0],
    ["c", 1],
  ]) {
    await pool.execute(
      "INSERT INTO password_change_challenges(token_hash,user_id,auth_version,expires_at) SELECT ?,id,auth_version,? FROM users WHERE username='user01'",
      [key.repeat(64), new Date(+clock.now() + offset)],
    );
  }
  const remaining = () =>
    pool.query("SELECT COUNT(*) n FROM password_change_challenges").then(([[row]]) => row.n);
  await cleanupAuthSessions(pool, clock.now(), 1);
  assert.equal(await remaining(), 2);
  await cleanupAuthSessions(pool, clock.now());
  assert.equal(await remaining(), 1);
});
