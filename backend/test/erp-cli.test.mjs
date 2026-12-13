import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, statSync } from "node:fs";
import {
  mkdtemp,
  readFile,
  stat,
  writeFile,
  chmod,
  symlink,
  mkdir,
  rm,
  readdir,
} from "node:fs/promises";
import { resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createErpFixture } from "./helpers/erp.mjs";
import { runErpCommand, readOperatorSession, authenticateOperator } from "../dist/erp/cli.js";
import { withErpOperation } from "../dist/erp/operations.js";
import { source } from "./helpers/erp-import-source.mjs";
import { stageWorkbook } from "../dist/erp/import/staging.js";
import { verifyReconcileReceipt } from "../dist/erp/import/reconcile.js";
import { createDatabaseFixture } from "./helpers/database.mjs";
import { bridge } from "./helpers/native-backup.mjs";
import { runNativeTool } from "../dist/db/backup.js";
import { createContentBackup } from "../dist/content/backup-proof.js";
import { unzipSync, zipSync, strFromU8, strToU8 } from "fflate";
import { makeWorkbook, spreadsheetNamespace } from "./fixtures/erp-workbooks.mjs";
import { SOURCE_SHEETS } from "../dist/erp/import/preflight.js";

const root = resolve(".superpowers");
const original = process.env.BIBI_TEST_WORKBOOK || "/home/ubuntu/repos/erp-analysis/workbook.xlsm";
const digest = (b) => createHash("sha256").update(b).digest("hex");
const directory = () => mkdtemp(resolve(root, "erp-cli-test-"));
test("executable refuses production, actor impersonation and token argv with redacted output", () => {
  for (const args of [
    ["cleanup", "--target", "isolated", "--dry-run"],
    ["publish", "--actor-id", randomUUID()],
    ["rebuild", "--token", "canary-not-an-access-token"],
  ]) {
    const child = spawnSync(process.execPath, ["backend/dist/erp/cli.js", ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        NODE_ENV: "production",
        BIBI_PRIVATE_ENV_FILE: "/nonexistent-private-file",
      },
    });
    assert.equal(child.status, 1);
    assert.doesNotMatch(
      child.stdout + child.stderr,
      /canary-not-an-access-token|nonexistent-private-file/,
    );
    const receipt = JSON.parse(child.stdout);
    assert.equal(receipt.ok, false);
    assert.equal(statSync(receipt.receiptPath).mode & 0o777, 0o600);
  }
});
const jsonFile = async (dir, name, value) => {
  const path = resolve(dir, name);
  await writeFile(path, JSON.stringify(value), { mode: 0o600 });
  return path;
};
test("session file authentication uses the existing current AuthService session", async (t) => {
  const f = await createErpFixture(t),
    dir = await directory(),
    file = resolve(dir, "session");
  t.after(() => rm(dir, { recursive: true, force: true }));
  const login = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
  await writeFile(file, login.accessToken, { mode: 0o600 });
  const actor = await authenticateOperator(file, f.auth);
  assert.equal(actor.principal.id, f.actor.principal.id);
  await f.pool.execute("UPDATE refresh_token_sessions SET revoked_at=? WHERE id=?", [
    f.clock.now(),
    actor.sid,
  ]);
  await assert.rejects(authenticateOperator(file, f.auth), { status: 401 });
});
test("empty rebuild is unactivated and current authorization is rechecked", async (t) => {
  const f = await createErpFixture(t),
    outputDirectory = await directory();
  const r = await runErpCommand(["rebuild", "--target", "isolated"], {
    ctx: f,
    actor: f.actor,
    outputDirectory,
  });
  assert.equal(r.exitCode, 0);
  assert.equal(JSON.parse(await readFile(r.receiptPath, "utf8")).result.mismatches, 0);
  assert.equal(await f.scalar("SELECT active_generation_id FROM erp_aggregate_control"), "1");
  await f.seed("masters");
  const mismatch = await runErpCommand(["rebuild", "--target", "isolated"], {
    ctx: f,
    actor: f.actor,
    outputDirectory,
  });
  assert.equal(mismatch.exitCode, 2);
  assert.equal(JSON.parse(await readFile(mismatch.receiptPath, "utf8")).ok, false);
  assert.equal(await f.scalar("SELECT active_generation_id FROM erp_aggregate_control"), "1");
  await f.pool.execute("UPDATE users SET active=0 WHERE id=?", [f.actor.principal.id]);
  const denied = await runErpCommand(["cleanup", "--target", "isolated", "--dry-run"], {
    ctx: f,
    actor: f.actor,
    outputDirectory,
  });
  assert.equal(denied.exitCode, 1);
});
test("reconcile records an uncertified business refusal when cached totals differ", async (t) => {
  const f = await createErpFixture(t),
    i = source(),
    outputDirectory = await directory();
  i.workbook.cells.find((c) => c.sheet === "Lịch Sử Đơn Hàng" && c.address === "N4").value =
    "3060007";
  const batch = await stageWorkbook(f, f.actor, i),
    manifest = await jsonFile(outputDirectory, "manifest.json", i.manifest);
  const result = await runErpCommand(
    ["reconcile", "--target", "isolated", "--batch", batch.batchId, "--manifest", manifest],
    { ctx: f, actor: f.actor, outputDirectory },
  );
  assert.equal(result.exitCode, 2);
  const receipt = JSON.parse(await readFile(result.receiptPath, "utf8"));
  assert.equal(receipt.ok, false);
  assert.ok(receipt.result.pendingCount > 0);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_publications"), "0");
});
test("cleanup shares a 500 row budget and excludes open incidents and staging legal holds", async (t) => {
  const f = await createErpFixture(t),
    outputDirectory = await directory(),
    old = new Date(+f.clock.now() - 91 * 86400000);
  for (const [hold, closed] of [
    [0, old],
    [0, old],
    [1, old],
    [0, null],
  ])
    await f.pool.execute(
      "INSERT INTO import_batches(file_version_id,dataset_id,file_sha256,source_version,importer_version,mapping_version,manifest_sha256,state,owner_id,preflight,legal_hold,incident_closed_at)VALUES(?,?,?,'v1','test','v1',?,3,?,'{}',?,?)",
      [
        randomUUID(),
        randomUUID(),
        "b".repeat(64),
        "a".repeat(64),
        f.actor.principal.id,
        hold,
        closed,
      ],
    );
  let r = await runErpCommand(["cleanup", "--target", "isolated", "--dry-run"], {
    ctx: f,
    actor: f.actor,
    outputDirectory,
  });
  let receipt = JSON.parse(await readFile(r.receiptPath, "utf8"));
  assert.equal(r.exitCode, 0);
  assert.equal(receipt.result.staging.candidates, 2);
  const rows = Array.from({ length: 501 }, () => [
    randomUUID(),
    f.actor.principal.id,
    randomUUID(),
    "a".repeat(64),
    old,
  ]);
  await f.pool.query(
    `INSERT INTO erp_operations(public_id,actor_identity,client_key,payload_hash,result_expires_at,action,target_type,state,reason,result)VALUES ${rows.map(() => "(?,?,?,?,?,'test.retention',4,1,'fixture','{}')").join(",")}`,
    rows.flat(),
  );
  const before = await f.counts();
  r = await runErpCommand(["cleanup", "--target", "isolated", "--dry-run"], {
    ctx: f,
    actor: f.actor,
    outputDirectory,
  });
  receipt = JSON.parse(await readFile(r.receiptPath, "utf8"));
  assert.equal(r.exitCode, 0);
  assert.equal(receipt.result.operations.candidates, 500);
  assert.equal(receipt.result.staging.candidates, 0);
  assert.equal(receipt.result.deletedRows, 0);
  assert.deepEqual(await f.counts(), before);
});
test("only a synthetic workbook with defaults already filled publishes through the operator workflow", async (t) => {
  const f = await createErpFixture(t),
    i = source(),
    outputDirectory = await directory();
  assert.equal(i.preflight.ok, true);
  assert.equal(i.preflight.issues.length, 0);
  const batch = await stageWorkbook(f, f.actor, i),
    manifest = await jsonFile(outputDirectory, "manifest.json", i.manifest);
  const reconciled = await runErpCommand(
    ["reconcile", "--target", "isolated", "--batch", batch.batchId, "--manifest", manifest],
    { ctx: f, actor: f.actor, outputDirectory },
  );
  assert.equal(reconciled.exitCode, 0);
  const saved = JSON.parse(await readFile(reconciled.receiptPath, "utf8"));
  assert.equal(saved.ok, true);
  assert.doesNotMatch(await readFile(reconciled.receiptPath, "utf8"), /"Customer"|"Product"/);
  const assets = resolve(outputDirectory, "assets");
  await mkdir(assets, { mode: 0o700 });
  const verifier = await createDatabaseFixture(t),
    proof = await createContentBackup({
      pool: f.pool,
      database: f.dbConfig,
      verifyDatabase: verifier.config.database,
      directory: resolve(outputDirectory, "backup"),
      assetDirectory: assets,
      releaseId: "d".repeat(40) + "-15",
      flavor: process.env.BIBI_TEST_DB_FLAVOR || "mariadb",
      runTool: (kind, args, io) => bridge(kind, args, io, runNativeTool),
    });
  await proof.persist();
  f.clock.set(new Date());
  const login = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
  f.actor = await f.auth.authenticate(login.accessToken);
  const backup = await jsonFile(outputDirectory, "backup-receipt.json", {
      receiptHash: proof.receiptHash,
    }),
    approvalValue = {
      approvedBy: f.actor.principal.id,
      batchId: batch.batchId,
      sourceSha256: i.workbook.sha256,
      mappingVersion: "v1",
      action: "publish",
      expiresAt: new Date(+f.clock.now() + 60000).toISOString(),
      backupReceiptHash: proof.receiptHash,
      reconcileReceiptHash: saved.result.receiptHash,
    },
    approval = await jsonFile(outputDirectory, "approval.json", approvalValue),
    key = randomUUID();
  const args = [
    "publish",
    "--target",
    "isolated",
    "--batch",
    batch.batchId,
    "--operation-key",
    key,
    "--mapping-version",
    "v1",
    "--backup-receipt",
    backup,
    "--reconcile-receipt",
    reconciled.receiptPath,
    "--approval",
    approval,
  ];
  const before = await f.counts();
  for (const change of [
    { approvedBy: randomUUID() },
    { sourceSha256: "c".repeat(64) },
    { backupReceiptHash: "0".repeat(64) },
    { expiresAt: new Date(+f.clock.now() - 1).toISOString() },
  ]) {
    await jsonFile(outputDirectory, "approval.json", { ...approvalValue, ...change });
    const refused = await runErpCommand(args, { ctx: f, actor: f.actor, outputDirectory });
    assert.equal(refused.exitCode, 1);
    assert.deepEqual(await f.counts(), before);
  }
  await jsonFile(outputDirectory, "approval.json", approvalValue);
  await chmod(outputDirectory, 0o500);
  try {
    const refused = await runErpCommand(args, { ctx: f, actor: f.actor, outputDirectory });
    assert.equal(refused.exitCode, 1);
    assert.equal(refused.receiptPath, null);
    assert.deepEqual(await f.counts(), before);
    assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_publications"), "0");
  } finally {
    await chmod(outputDirectory, 0o700);
  }
  const published = await runErpCommand(args, { ctx: f, actor: f.actor, outputDirectory });
  assert.equal(published.exitCode, 0);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_publications"), "1");
  const replay = await runErpCommand(args, { ctx: f, actor: f.actor, outputDirectory });
  assert.equal(replay.exitCode, 0);
  assert.equal(JSON.parse(await readFile(replay.receiptPath, "utf8")).result.replayed, true);
  const postReceipt = await runErpCommand(
    ["reconcile", "--target", "isolated", "--batch", batch.batchId, "--manifest", manifest],
    { ctx: f, actor: f.actor, outputDirectory },
  );
  assert.equal(postReceipt.exitCode, 0);
  const postHash = JSON.parse(await readFile(postReceipt.receiptPath, "utf8")).result.receiptHash;
  const post = await verifyReconcileReceipt(f, f.actor, batch.batchId, postHash);
  assert.equal(post.ok, true);
});
test("an unsafe receipt destination refuses before acquiring a database", async () => {
  let acquisitions = 0;
  const ctx = {
    dbConfig: { host: "127.0.0.1", database: "bibi_test_isolated" },
    pool: {
      getConnection() {
        acquisitions++;
        throw Error("must not connect");
      },
    },
    clock: { now: () => new Date() },
  };
  const actor = { principal: { id: randomUUID() }, sid: randomUUID(), authVersion: 1 };
  const result = await runErpCommand(["cleanup", "--target", "isolated", "--dry-run"], {
    ctx,
    actor,
    outputDirectory: resolve("docs"),
  });
  assert.equal(result.exitCode, 1);
  assert.equal(result.receiptPath, null);
  assert.equal(acquisitions, 0);
});
test("receipt is reserved before database work and finalized through its existing handle", async (t) => {
  const f = await createErpFixture(t),
    outputDirectory = await directory();
  let path;
  t.after(async () => {
    await chmod(outputDirectory, 0o700);
    await rm(outputDirectory, { recursive: true, force: true });
  });
  const ctx = {
    ...f,
    pool: {
      async getConnection() {
        const files = await readdir(outputDirectory);
        assert.equal(files.length, 1);
        path = resolve(outputDirectory, files[0]);
        const info = await stat(path);
        assert.equal(info.mode & 0o777, 0o600);
        assert.equal(info.size, 0);
        await chmod(outputDirectory, 0o500);
        return f.pool.getConnection();
      },
    },
  };
  const r = await runErpCommand(["cleanup", "--target", "isolated", "--dry-run"], {
    ctx,
    actor: f.actor,
    outputDirectory,
  });
  assert.equal(r.exitCode, 0);
  assert.equal(r.receiptPath, path);
  assert.equal(JSON.parse(await readFile(path, "utf8")).ok, true);
});
test("a non-writable receipt directory refuses before database acquisition", async (t) => {
  const outputDirectory = await directory();
  let acquisitions = 0;
  t.after(() => rm(outputDirectory, { recursive: true, force: true }));
  await chmod(outputDirectory, 0o500);
  try {
    const result = await runErpCommand(["cleanup", "--target", "isolated", "--dry-run"], {
      ctx: {
        dbConfig: { host: "127.0.0.1", database: "bibi_test_isolated" },
        pool: {
          getConnection() {
            acquisitions++;
            throw Error("must not connect");
          },
        },
        clock: { now: () => new Date() },
      },
      actor: { principal: { id: randomUUID() }, sid: randomUUID(), authVersion: 1 },
      outputDirectory,
    });
    assert.equal(result.exitCode, 1);
    assert.equal(result.receiptPath, null);
    assert.equal(acquisitions, 0);
  } finally {
    await chmod(outputDirectory, 0o700);
  }
});
for (const missing of [
  [],
  ["G37"],
  ["G37", "I37", "J37"],
  ["G4"],
  ["G36", "I36", "J36", "G37", "I37", "J37", "G38", "I38", "J38"],
])
  test(`preview baseline rejects report gaps ${missing.join(",")}`, async (t) => {
    const outputDirectory = await directory();
    t.after(() => rm(outputDirectory, { recursive: true, force: true }));
    const i = source(),
      sheet = SOURCE_SHEETS.orders,
      cells = i.workbook.cells.filter((c) => c.sheet === sheet && !missing.includes(c.address)),
      p = unzipSync(makeWorkbook()),
      rows = new Map(),
      escape = (v) =>
        String(v).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    for (const c of cells) {
      const row = /\d+$/.exec(c.address)[0];
      rows.set(
        row,
        (rows.get(row) || "") +
          `<c r="${c.address}" t="${c.type}">${c.type === "inlineStr" ? `<is><t>${escape(c.value)}</t></is>` : `<v>${escape(c.value)}</v>`}</c>`,
      );
    }
    p["xl/workbook.xml"] = strToU8(strFromU8(p["xl/workbook.xml"]).replace("Khách Hàng", sheet));
    p["xl/worksheets/sheet1.xml"] = strToU8(
      `<worksheet xmlns="${spreadsheetNamespace}"><sheetData>${[...rows]
        .sort((a, b) => Number(a[0]) - Number(b[0]))
        .map(([r, c]) => `<row r="${r}">${c}</row>`)
        .join("")}</sheetData></worksheet>`,
    );
    const file = resolve(outputDirectory, "baseline.xlsm");
    await writeFile(file, zipSync(p), { mode: 0o600 });
    const result = await runErpCommand(["preview", "--file", file], {
      ctx: null,
      actor: null,
      outputDirectory,
    });
    assert.equal(result.exitCode, 2);
    const receipt = JSON.parse(await readFile(result.receiptPath, "utf8"));
    assert.equal(receipt.baseline.available, missing.length === 0);
    if (!missing.length) {
      assert.equal(receipt.baseline.productKeys, 3);
      assert.equal(receipt.baseline.productSubtotal, "3060006");
      assert.equal(receipt.baseline.reportOnlyQty, "500");
    }
    assert.equal(receipt.canonicalWrites, 0);
  });
test(
  "original preview refuses 34 defaults without a database and preserves original bytes",
  { skip: !existsSync(original) },
  async () => {
    const outputDirectory = await directory(),
      before = digest(await readFile(original));
    const result = await runErpCommand(["preview", "--file", original], {
      ctx: null,
      actor: null,
      outputDirectory,
    });
    assert.equal(result.exitCode, 2);
    assert.equal(resolve(result.receiptPath).startsWith(outputDirectory + "/"), true);
    assert.equal((await stat(result.receiptPath)).mode & 0o777, 0o600);
    const receipt = JSON.parse(await readFile(result.receiptPath, "utf8"));
    assert.equal(receipt.preflight.issueCounts.DEFAULT_PRICE_REQUIRED, 34);
    assert.equal(receipt.sourceSha256, before);
    assert.equal(receipt.canonicalWrites, 0);
    assert.equal(receipt.baseline.customerSubtotal, "910383000");
    assert.equal(receipt.baseline.productSubtotal, "906583000");
    assert.equal(receipt.baseline.customerCells, 276);
    assert.equal(receipt.baseline.productKeys, 70);
    assert.equal(receipt.baseline.certified, false);
    assert.equal(digest(await readFile(original)), before);
  },
);
test("CLI rejects empty commands actor-id credentials production and missing current actor before DB acquisition", async () => {
  const outputDirectory = await directory();
  let acquisitions = 0;
  const ctx = {
    pool: {
      getConnection() {
        acquisitions++;
        throw Error("secret value must not leak");
      },
    },
    clock: { now: () => new Date() },
  };
  for (const args of [
    [],
    ["publish", "--actor-id", randomUUID()],
    ["publish", "--target", "production"],
    ["publish", "--target", "isolated"],
    ["preview", "--file", "relative.xlsm"],
    ["rebuild", "--token", "do-not-log"],
  ]) {
    const r = await runErpCommand(args, { ctx, actor: null, outputDirectory });
    assert.equal(r.exitCode, 1);
    if (r.receiptPath)
      assert.doesNotMatch(await readFile(r.receiptPath, "utf8"), /do-not-log|secret value/);
  }
  assert.equal(acquisitions, 0);
});
test("session files must be owned regular mode0600 files without symlinks", async () => {
  const dir = await directory(),
    file = resolve(dir, "session");
  await writeFile(file, "existing-token", { mode: 0o600 });
  assert.equal(await readOperatorSession(file), "existing-token");
  await chmod(file, 0o644);
  await assert.rejects(readOperatorSession(file));
  await chmod(file, 0o600);
  const link = resolve(dir, "link");
  await symlink(file, link);
  await assert.rejects(readOperatorSession(link));
  await writeFile(file, "");
  await assert.rejects(readOperatorSession(file));
});
test("dry cleanup is bounded and expired replay cannot reexecute after cleanup", async (t) => {
  const f = await createErpFixture(t),
    outputDirectory = await directory();
  let calls = 0;
  const input = {
    action: "test.retention",
    targetId: randomUUID(),
    key: randomUUID(),
    payloadHash: "a".repeat(64),
    fromRevision: 0,
    toRevision: 1,
  };
  await withErpOperation(f, f.actor, "imports.commit", input, async () => {
    calls++;
    return { ok: true };
  });
  await f.pool.execute(
    "UPDATE erp_operations SET created_at=?,result_expires_at=? WHERE client_key=?",
    [new Date(+f.clock.now() - 91 * 86400000), f.clock.now(), input.key],
  );
  const before = await f.counts();
  const result = await runErpCommand(["cleanup", "--target", "isolated", "--dry-run"], {
    ctx: f,
    actor: f.actor,
    outputDirectory,
  });
  assert.equal(result.exitCode, 0);
  const receipt = JSON.parse(await readFile(result.receiptPath, "utf8"));
  assert.equal(receipt.result.deletedRows, 0);
  assert.equal(receipt.result.operations.candidates, 1);
  assert.deepEqual(await f.counts(), before);
  await assert.rejects(
    withErpOperation(f, f.actor, "imports.commit", input, async () => {
      calls++;
    }),
    { code: "OPERATION_RESULT_EXPIRED" },
  );
  assert.equal(calls, 1);
  const denied = await runErpCommand(["cleanup", "--target", "isolated"], {
    ctx: f,
    actor: f.actor,
    outputDirectory,
  });
  assert.equal(denied.exitCode, 1);
});
