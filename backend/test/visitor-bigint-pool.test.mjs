import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createAuthFixture } from "./helpers/auth.mjs";
import { createDbPool } from "../dist/db/pool.js";
import { createVisitorControlsService } from "../dist/visitors/controls-service.js";
import { cleanupAnalytics } from "../dist/visitors/cleanup.js";

async function fixture(t) {
  const f = await createAuthFixture(t, { visitorControls: true });
  const pool = createDbPool(f.dbConfig);
  t.after(() => pool.end());
  const login = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
  const actor = await f.auth.authenticate(login.accessToken);
  const id = randomUUID();
  await pool.execute(
    "INSERT INTO visitors(id,identity_hash,ip_prefix,device_type,operating_system,browser,first_seen_at,last_seen_at) VALUES(?,?,'8.8.8.*','desktop','Linux','Firefox',?,?)",
    [id, "a".repeat(64), f.clock.now(), f.clock.now()],
  );
  return { ...f, pool, actor, id };
}

test("production pool allows ordinary visitor deletion and protects probe associations", async (t) => {
  const f = await fixture(t);
  const service = createVisitorControlsService(f.pool, f.clock);
  const [[count]] = await f.pool.query("SELECT COUNT(*) n FROM release_probes");
  assert.equal(count.n, "0");
  await f.pool.execute(
    "INSERT INTO release_probes(id,release_id,marker_hash,visitor_id,expires_at) VALUES(?,'test',?,?,?)",
    [randomUUID(), "b".repeat(64), f.id, f.clock.now()],
  );
  await assert.rejects(service.deleteVisitors([f.id], f.actor), { code: "PROBE_PROTECTED" });
  await f.pool.query("DELETE FROM release_probes");
  assert.equal((await service.deleteVisitors([f.id], f.actor)).deletedVisitors, 1);
  assert.equal((await f.pool.query("SELECT COUNT(*) n FROM visitors"))[0][0].n, "0");
});

test("production cleanup preserves a probe renewed after candidate selection", async (t) => {
  const f = await fixture(t);
  await f.pool.execute("UPDATE visitors SET is_probe=1 WHERE id=?", [f.id]);
  await f.pool.execute(
    "INSERT INTO release_probes(id,release_id,marker_hash,visitor_id,expires_at) VALUES(?,'test',?,?,?)",
    [randomUUID(), "b".repeat(64), f.id, new Date(+f.clock.now() - 1)],
  );
  const execute = f.pool.execute.bind(f.pool);
  let selected = false;
  f.pool.execute = async (sql, values) => {
    const result = await execute(sql, values);
    if (sql.startsWith("SELECT DISTINCT v.id")) {
      assert.equal(result[0].length, 1);
      selected = true;
      await f.pool.query("UPDATE release_probes SET expires_at=?", [
        new Date(+f.clock.now() + 60000),
      ]);
    }
    return result;
  };
  assert.deepEqual(await cleanupAnalytics(f.pool, f.clock.now()), {
    sessions: 0,
    visitors: 0,
    pages: 0,
    products: 0,
  });
  assert.equal(selected, true);
  assert.equal((await f.pool.query("SELECT COUNT(*) n FROM visitors"))[0][0].n, "1");
  f.pool.execute = execute;
  f.clock.advance(60001);
  assert.equal((await cleanupAnalytics(f.pool, f.clock.now())).visitors, 1);
});
