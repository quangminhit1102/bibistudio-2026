import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, rm, readlink, readdir, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { tmpdir } from "node:os";
import deploy from "../ops/deploy.cjs";
const sha = "a".repeat(40),
  first = sha + "-1",
  second = sha + "-2";
test("failed auth database preparation never changes the current pointer or routing", async (t) => {
  const config = await fixture(t);
  const hooks = { install: async () => {}, restart: async () => {}, verify: async () => {} };
  await deploy.activateRelease(config, first, hooks);
  const file = join(config.root, "releases", second, "manifest.json");
  const manifest = JSON.parse(await readFile(file, "utf8"));
  manifest.schemaVersion = 2;
  manifest.database = {
    requiredMin: 1,
    compatibleMax: 1,
    migrationChecksums: { "001_identity.sql": "b".repeat(64) },
    catalogueChecksum: "c".repeat(64),
  };
  await writeFile(file, JSON.stringify(manifest));
  const rules = await readFile(join(config.site, ".htaccess"), "utf8");
  await assert.rejects(
    deploy.activateRelease(config, second, {
      ...hooks,
      prepareDatabase: async () => {
        throw new Error("isolated restore failed");
      },
    }),
    /isolated restore failed/,
  );
  assert.ok((await readlink(join(config.root, "current"))).endsWith(first));
  assert.equal(await readFile(join(config.site, ".htaccess"), "utf8"), rules);
});
test("production refuses first activation without a verified rollback target", async (t) => {
  const config = await fixture(t);
  config.environment = "production";
  await assert.rejects(
    deploy.activateRelease(config, first, {
      install: async () => {},
      restart: async () => {},
      verify: async () => {},
    }),
    /baseline|previous/i,
  );
  assert.equal(await readFile(join(config.site, ".htaccess"), "utf8"), "old-routing");
});
test(
  "public routing has Apache-readable permissions",
  { skip: process.platform === "win32" ? "POSIX permission bits verified on Linux CI" : false },
  async (t) => {
    const config = await fixture(t);
    await deploy.activateRelease(config, first, {
      install: async () => {},
      restart: async () => {},
      verify: async () => {},
    });
    assert.equal((await stat(join(config.site, ".htaccess"))).mode & 0o777, 0o644);
  },
);
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "bibi-deploy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const site = join(root, "site");
  await mkdir(site);
  await writeFile(join(site, ".htaccess"), "old-routing");
  const config = {
    root,
    site,
    environment: "staging",
    baseUrl: "http://127.0.0.1",
    maxManagedBytes: 2e9,
  };
  for (const [id, run] of [
    [first, "1"],
    [second, "2"],
  ]) {
    const dir = join(root, "releases", id);
    await mkdir(join(dir, "frontend/assets"), { recursive: true });
    await mkdir(join(dir, "backend"));
    await writeFile(
      join(dir, "manifest.json"),
      JSON.stringify({ schemaVersion: 1, releaseId: id, sourceSha: sha, ciRunId: run }),
    );
    await writeFile(join(dir, "frontend/index.html"), "test");
    await writeFile(join(dir, "frontend/assets/a.js"), "immutable");
  }
  return config;
}
test("activation selects release, rejects stale staging and rollback restores pointer", async (t) => {
  const config = await fixture(t);
  const hooks = { install: async () => {}, restart: async () => {}, verify: async () => {} };
  await deploy.activateRelease(config, first, hooks);
  await deploy.activateRelease(config, second, hooks);
  assert.ok((await readlink(join(config.root, "current"))).endsWith(second));
  await assert.rejects(deploy.activateRelease(config, first, hooks), /older/i);
  await deploy.rollbackRelease(config, first, hooks);
  assert.ok((await readlink(join(config.root, "current"))).endsWith(first));
});
test("failed health check restores previous release and reports failure", async (t) => {
  const config = await fixture(t);
  const hooks = { install: async () => {}, restart: async () => {}, verify: async () => {} };
  await deploy.activateRelease(config, first, hooks);
  const verify = async (_c, m) => {
    if (m.releaseId === second) throw new Error("health failure");
  };
  await assert.rejects(
    deploy.activateRelease(config, second, { ...hooks, verify }),
    /health failure/,
  );
  assert.ok((await readlink(join(config.root, "current"))).endsWith(first));
});
test("asset collision is rejected without replacing an existing hashed file", async (t) => {
  const config = await fixture(t);
  await mkdir(join(config.site, "assets"));
  await writeFile(join(config.site, "assets/a.js"), "old-content");
  await assert.rejects(
    deploy.activateRelease(config, first, {
      install: async () => {},
      restart: async () => {},
      verify: async () => {},
    }),
    /collision/i,
  );
  assert.equal(await readFile(join(config.site, "assets/a.js"), "utf8"), "old-content");
});

test("first deployment failure restores original routing and removes current", async (t) => {
  const config = await fixture(t);
  await assert.rejects(
    deploy.activateRelease(config, first, {
      install: async () => {},
      restart: async () => {},
      verify: async () => {
        throw new Error("unhealthy");
      },
    }),
    /unhealthy/,
  );
  assert.equal(await readFile(join(config.site, ".htaccess"), "utf8"), "old-routing");
  await assert.rejects(readlink(join(config.root, "current")), { code: "ENOENT" });
});

test("hashed assets are served as immutable for a year, outside any single release", async (t) => {
  const config = await fixture(t);
  const hooks = { install: async () => {}, restart: async () => {}, verify: async () => {} };
  const rules = join(config.site, "assets/.htaccess");
  await deploy.activateRelease(config, first, hooks);
  assert.match(
    await readFile(rules, "utf8"),
    /^\s*Header set Cache-Control "public, max-age=31536000, immutable"$/m,
  );
  if (process.platform !== "win32") assert.equal((await stat(rules)).mode & 0o777, 0o644);
  // The file belongs to the deploy tools: a release must not carry its own copy, which
  // the immutable-asset merge would then refuse to ever change.
  assert.deepEqual(await readdir(join(config.root, "releases", first, "frontend/assets")), [
    "a.js",
  ]);
  await deploy.activateRelease(config, second, hooks);
  assert.match(await readFile(rules, "utf8"), /immutable/);
});
test("baseline rollback restores original static routing", async (t) => {
  const config = await fixture(t);
  const baseline = join(config.root, "releases/baseline");
  await mkdir(join(baseline, "frontend"), { recursive: true });
  await writeFile(join(baseline, "frontend/index.html"), "baseline");
  await writeFile(
    join(baseline, "manifest.json"),
    JSON.stringify({ isBaseline: true, releaseId: "baseline" }),
  );
  await writeFile(join(config.root, "baseline.htaccess"), "baseline-routing");
  await mkdir(join(config.site, "assets"));
  await writeFile(join(config.site, "assets/.htaccess"), "from a managed release");
  await deploy.rollbackRelease(config, "baseline", {
    restart: async () => {},
    verify: async () => {},
  });
  assert.equal(await readFile(join(config.site, ".htaccess"), "utf8"), "baseline-routing");
  await assert.rejects(stat(join(config.site, "assets/.htaccess")), { code: "ENOENT" });
});

test("rollback verification failure is reported distinctly", async (t) => {
  const config = await fixture(t);
  const hooks = { install: async () => {}, restart: async () => {}, verify: async () => {} };
  await deploy.activateRelease(config, first, hooks);
  await assert.rejects(
    deploy.activateRelease(config, second, {
      ...hooks,
      verify: async () => {
        throw new Error("broken");
      },
    }),
    /ROLLBACK FAILED/,
  );
});

test("retention keeps active, previous, baseline and five recent successful releases", async (t) => {
  const config = await fixture(t);
  for (let i = 3; i <= 10; i++) {
    const dir = join(config.root, "releases", sha + "-" + i);
    await mkdir(join(dir, "frontend/assets"), { recursive: true });
    await writeFile(join(dir, ".successful"), new Date(2026, 0, i).toISOString());
  }
  await writeFile(join(config.root, "releases", first, ".successful"), "2025-01-01");
  await writeFile(join(config.root, "previous"), first);
  await deploy.pruneReleases(config, { activeId: second });
  const names = await readdir(join(config.root, "releases"));
  assert.ok(names.includes(first) && names.includes(second));
  for (let i = 6; i <= 10; i++) assert.ok(names.includes(sha + "-" + i));
  assert.ok(!names.includes(sha + "-3"));
});
test("retention never prunes the pinned verified R0 rollback floor", async (t) => {
  const config = await fixture(t);
  for (let i = 3; i <= 10; i++) {
    const dir = join(config.root, "releases", sha + "-" + i);
    await mkdir(dir);
    await writeFile(join(dir, ".successful"), new Date(2026, 0, i).toISOString());
  }
  await writeFile(
    join(config.root, "erp-rollback-floor.json"),
    JSON.stringify({ version: 1, releaseId: sha + "-3" }),
  );
  await deploy.pruneReleases(config, { activeId: second });
  assert.ok((await readdir(join(config.root, "releases"))).includes(sha + "-3"));
});
test("failed explicit rollback verification restores current release and routing", async (t) => {
  const config = await fixture(t),
    hooks = { install: async () => {}, restart: async () => {}, verify: async () => {} };
  await deploy.activateRelease(config, first, hooks);
  await deploy.activateRelease(config, second, hooks);
  const before = await readFile(join(config.site, ".htaccess"), "utf8");
  await assert.rejects(
    deploy.rollbackRelease(config, first, {
      ...hooks,
      verify: async (_c, m) => {
        if (m.releaseId === first) throw new Error("controlled rollback probe failure");
      },
    }),
    /previous|restored|probe/i,
  );
  assert.ok((await readlink(join(config.root, "current"))).endsWith(second));
  assert.equal(await readFile(join(config.site, ".htaccess"), "utf8"), before);
});

async function fakeNpm(t, script) {
  const dir = await mkdtemp(join(tmpdir(), "bibi-npm-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "release/backend"), { recursive: true });
  const npmBin = join(dir, "npm");
  await writeFile(npmBin, "#!/bin/sh\n" + script, { mode: 0o755 });
  return { config: { npmBin, runtimeBin: dir }, dir: join(dir, "release") };
}
test(
  "a failed npm install reports its exit code and last lines",
  { skip: process.platform === "win32" },
  async (t) => {
    const { config, dir } = await fakeNpm(
      t,
      'echo "args: $*" >&2\necho "npm error code EDQUOT" >&2\necho "npm http fetch GET https://user:token@registry.test/x" >&2\nexit 7\n',
    );
    await assert.rejects(deploy.install(config, dir), (error) => {
      assert.match(error.message, /^npm ci failed: exit code 7; its last lines:\n/);
      assert.match(
        error.message,
        /args: ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=verbose/,
      );
      assert.match(error.message, /npm error code EDQUOT/);
      assert.match(error.message, /https:\/\/\*\*\*@registry\.test/);
      assert.doesNotMatch(error.message, /token/);
      return true;
    });
  },
);
test(
  "an npm install stopped at its time limit says so and keeps what npm printed",
  { skip: process.platform === "win32" },
  async (t) => {
    const { config, dir } = await fakeNpm(
      t,
      'echo "npm verbose reify waiting" >&2\nexec sleep 30\n',
    );
    await assert.rejects(deploy.install(config, dir, { timeout: 500 }), {
      message:
        "npm ci failed: stopped at the 0.5 s limit; its last lines:\n  npm verbose reify waiting",
    });
    const silent = await fakeNpm(t, "exec sleep 30\n");
    await assert.rejects(deploy.install(silent.config, silent.dir, { timeout: 500 }), {
      message: "npm ci failed: stopped at the 0.5 s limit; it printed nothing",
    });
  },
);
test("a failed private tool reports how it ended and only a plain probe step", () => {
  const { failureDetail } = createRequire(import.meta.url)("../ops/database-lifecycle.cjs");
  const report = (extra) =>
    JSON.stringify({ ok: false, error: "Release DB/auth/analytics probe failed", ...extra });
  assert.equal(
    failureDetail({
      code: 1,
      stderr:
        report({ step: "version", reason: "SyntaxError, after GET /api/version HTTP 200" }) + "\n",
    }),
    ' (exit code 1; step "version"; SyntaxError, after GET /api/version HTTP 200)',
  );
  assert.equal(failureDetail({ code: 1, stderr: report({}) }), " (exit code 1)");
  assert.equal(
    failureDetail({
      killed: true,
      code: null,
      stderr: "Access denied for user x using password y",
    }),
    " (stopped at its time limit)",
  );
  assert.equal(
    failureDetail({
      code: 1,
      stderr: report({ step: "login", reason: "password=hunter2 'quoted'" }),
    }),
    ' (exit code 1; step "login")',
  );
  assert.equal(
    failureDetail({ code: 1, stderr: report({ step: "x\ny", reason: "ok" }) }),
    " (exit code 1)",
  );
  assert.equal(failureDetail({}), "");
});
