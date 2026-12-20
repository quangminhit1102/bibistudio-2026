import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, open, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import lifecycle from "../ops/content-lifecycle.cjs";
import metadata from "../ops/content-metadata.cjs";
import { writeContentProfile } from "./build.mjs";
import { assertTestDatabaseTarget } from "./test-database.mjs";
import { withErpP1RunLock } from "./erp-p1-run-lock.mjs";
import { isolatedTarget, inspectIsolatedTarget } from "./erp-p1-run-target.mjs";
import { describeSeed, loadGates } from "./erp-p1-load-evidence.mjs";
import { captureRecoveryState, recoverRows, recoveryDelta } from "./erp-p1-recovery-delta.mjs";
import {
  archiveSource,
  buildBackend,
  cleanRevision,
  linkFixtureCredential,
  runtimeDigest,
} from "./erp-p1-run-source.mjs";

const root = resolve(import.meta.dirname, "..");
const r0Sha = "36723586492312eff9c94ff5de564db2022cdbad";
const originalSha = "1801eddd72f0b6ee50438a34db5023f0b86a4fad";
const schema009 = "2803eb9d00557ed1d6900c0f8c0128968c83661d76f0567ee38ef8d2f1d56061";
const originalWorkbookSha = "292adf7565fccac67d99eb03100249e26205fe85039b6892c4243097ea23f7cc";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const sha256 = /^[a-f0-9]{64}$/;

async function artifact(base, sha, id, profile, compile = true) {
  const releaseId = `${sha}-${id}`;
  const dir = join(base, "releases", releaseId);
  await archiveSource(dir, sha, profile ? ["backend", "scripts"] : ["backend"]);
  const backend = join(dir, "backend");
  if (compile) {
    await buildBackend(backend);
  }
  if (profile) await writeContentProfile(backend, profile);
  const manifest = {
    releaseId,
    sourceSha: sha,
    content: await metadata.createContentMetadata(backend),
  };
  await writeFile(join(dir, "manifest.json"), JSON.stringify(manifest), { mode: 0o600 });
  const load = (file) => import(pathToFileURL(join(backend, "dist", file)));
  const assets = join(backend, "content-migrations");
  const fingerprints = {};
  if (compile) {
    fingerprints.runtimeSha256 = await runtimeDigest(join(backend, "dist"));
    fingerprints["content-capability.json"] = hash(
      await readFile(join(backend, "content-capability.json")),
    );
    for (const path of ["app.js", "content/cli.js", "content/schema.js", "content/backup-proof.js"])
      fingerprints[path] = hash(await readFile(join(backend, "dist", path)));
  }
  return { dir, manifest, load, assets, fingerprints };
}

async function evidenceFile(path) {
  if (!path) return null;
  const bytes = await readFile(resolve(path));
  return { value: JSON.parse(bytes), sha256: hash(bytes) };
}

async function externalEvidence(evidence, gates, revision, runtimeSha256) {
  const original = await evidenceFile(process.env.BIBI_ERP_P1_ORIGINAL_RECEIPT);
  evidence.originalWorkbookPublishAllowed = false;
  if (original) {
    const r = original.value;
    assert.equal(r.sourceSha256, originalWorkbookSha);
    assert.equal(r.command, "preview");
    assert.equal(r.ok, false);
    assert.equal(r.canonicalWrites, 0);
    assert.equal(r.preflight.issueCounts.DEFAULT_PRICE_REQUIRED, 34);
    assert.equal(r.reconciliationCertified, false);
    evidence.originalPreview = { sha256: original.sha256, defaultPricesMissing: 34 };
  }
  const paths = (process.env.BIBI_ERP_P1_LOAD_RECEIPTS ?? "").split(",").filter(Boolean);
  const receipts = await Promise.all(paths.map(evidenceFile));
  const performance = validateP1LoadReceipts(receipts, revision, runtimeSha256);
  evidence.performanceReceipts = performance.receipts;
  gates.performance = performance.status;
}

export function validateP1LoadReceipts(receipts, revision, runtimeSha256) {
  const profiles = new Set();
  const intervals = [];
  let failed = false;
  const verified = receipts.map(({ value: load, sha256: digest }) => {
    const {
      revision: measuredRevision,
      runtimeSha256: measuredRuntime,
      startedAt,
      finishedAt,
    } = load.measurement ?? {};
    assert.equal(measuredRevision, revision, "Load receipt must match the candidate revision");
    assert(
      sha256.test(measuredRuntime) && measuredRuntime === runtimeSha256,
      "Load receipt must match the candidate runtime",
    );
    const start = Date.parse(startedAt);
    const end = Date.parse(finishedAt);
    assert(
      Number.isFinite(start) &&
        Number.isFinite(end) &&
        Number.isFinite(load.actualSeconds) &&
        end - start >= load.actualSeconds * 1000,
      "Invalid load measurement interval",
    );
    intervals.push({ start, end });
    const version = load.resource?.before?.version ?? "";
    const engine = version.includes("MariaDB") ? "mariadb" : /^8\./.test(version) ? "mysql" : null;
    const profile =
      load.seed?.orders === 3890 && load.seed?.years === 1
        ? "10x1y"
        : load.seed?.orders === 194500 && load.seed?.years === 5
          ? "100x5y"
          : null;
    assert(engine && profile, "Invalid capacity profile");
    const [scale, years] = profile === "10x1y" ? [10, 1] : [100, 5];
    assert.deepEqual(load.seed, describeSeed(scale, years, 20261213), "Invalid capacity seed");
    const key = `${engine}-${profile}`;
    assert(!profiles.has(key), "Duplicate capacity profile");
    profiles.add(key);
    const result = Object.fromEntries(
      Object.entries(loadGates(load)).map(([gate, recomputed]) => {
        const status = load.gates?.[gate];
        assert.equal(typeof status, "boolean");
        return [gate, status && recomputed];
      }),
    );
    if (Object.values(result).includes(false)) failed = true;
    return { engine, profile, sha256: digest, measurement: load.measurement, gates: result };
  });
  intervals.sort((a, b) => a.start - b.start);
  for (let i = 1; i < intervals.length; i++)
    assert(intervals[i - 1].end <= intervals[i].start, "Overlapping load measurements");
  return {
    status: failed ? "failed" : profiles.size === 4 ? "passed" : "blocked",
    receipts: verified,
  };
}

const rows = async (pool, sql, params = []) => (await pool.query(sql, params))[0];
const first = async (...args) => (await rows(...args))[0];
const projectBackup = (b) => ({
  verified: b.verified,
  profiles: b.profiles,
  schemaVersion: b.schemaVersion,
  receiptHash: b.receiptHash,
  dumpSha256: b.sha256,
  dumpBytes: b.bytes,
  assetsSha256: b.manifestSha256,
});

async function rehearse({ dir, flavor, evidence, gates, after, current }) {
  const t = { after };
  evidence.phase = "artifacts";
  const r0 = await artifact(dir, r0Sha, 1);
  const candidate = await artifact(dir, current, 2, "erp9");
  const original = await artifact(dir, originalSha, 3, undefined, false);
  await externalEvidence(evidence, gates, current, candidate.fingerprints.runtimeSha256);
  await linkFixtureCredential(candidate.dir);
  const helper = (name) => import(pathToFileURL(join(candidate.dir, "backend/test/helpers", name)));
  const { createErpFixture } = await helper("erp.mjs");
  const { createDatabaseFixture } = await helper("database.mjs");
  const { bridge } = await helper("native-backup.mjs");
  const { source } = await helper("erp-import-source.mjs");
  assert.equal(original.manifest.content.compatibleMax, 8);
  for (const release of [r0, candidate])
    assert.equal(release.manifest.content.migrationChecksums["009_erp_foundation.sql"], schema009);
  evidence.artifacts = {
    schema009,
    releases: [original, r0, candidate].map(({ manifest, fingerprints }) => ({
      sourceSha: manifest.sourceSha,
      content: manifest.content,
      fingerprints,
    })),
    tools: Object.fromEntries(
      await Promise.all(
        ["content-metadata.cjs", "content-lifecycle.cjs", "database-lifecycle.cjs"].map(
          async (file) => [file, hash(await readFile(join(root, "ops", file)))],
        ),
      ),
    ),
  };

  evidence.phase = "schema8";
  const f = await createErpFixture(t, { erp: false, content: false });
  f.clock.set(new Date());
  const grant = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
  f.actor = await f.auth.authenticate(grant.accessToken);
  const { pool } = f;
  const { createDbPool: createR0Pool } = await r0.load("db/pool.js");
  const r0Pool = createR0Pool({ ...f.dbConfig, connectionLimit: 5 });
  after(() => r0Pool.end());
  const supportingSchemas = [
    ["profiles", "profile/schema.js", "migrateProfiles", "profile-migrations"],
    ["visitorHistory", "visitors/schema.js", "migrateVisitorHistory", "visitor-migrations"],
    [
      "visitorContext",
      "visitors/context-schema.js",
      "migrateVisitorContext",
      "visitor-context-migrations",
    ],
    [
      "visitorControls",
      "visitors/controls-schema.js",
      "migrateVisitorControls",
      "visitor-controls-migrations",
    ],
  ];
  const schemaOptions = (release) =>
    Object.fromEntries(
      supportingSchemas.map(([key, , , directory]) => [
        key,
        { schemaDirectory: join(dirname(release.assets), directory) },
      ]),
    );
  for (const [key, module, migrate] of supportingSchemas)
    await (await r0.load(module))[migrate](r0Pool, schemaOptions(r0)[key].schemaDirectory);
  const { serve } = await helper("http.mjs");
  const serveRelease = async (release) => {
    const appPool = release === r0 ? r0Pool : pool;
    const { createApp } = await release.load("app.js");
    const { createCatalogue } = await release.load("visitors/catalogue.js");
    const options = schemaOptions(release);
    options.profiles.assetDirectory = join(dir, "profile-assets");
    return serve(
      t,
      createApp(
        { ...release.manifest, schemaVersion: 8 },
        {
          ...options,
          db: appPool,
          config: f.config,
          clock: f.clock,
          content: { schemaDirectory: release.assets },
          analytics: {
            pool: appPool,
            idSecret: "isolated fixture",
            relaySecret: "isolated fixture",
            catalogue: createCatalogue({ version: 1, routes: [], products: [] }),
            countryLookup: { lookup: () => null },
            cookieSecure: false,
          },
        },
      ),
    );
  };
  const probeReady = async (base) => {
    const response = await fetch(`${base}/api/ready`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    return response.status;
  };
  const [[{ version }]] = await pool.query("SELECT VERSION() version");
  assert.equal(/mariadb/i.test(version) ? "mariadb" : "mysql", flavor);
  const { migrateContentForDeployment: migrateR0 } = await r0.load("content/backup-proof.js");
  assert.equal((await migrateR0(pool, r0.assets)).installedVersion, 8);
  const seed = async (release) => {
    const { seedContentWithReport } = await release.load("content/seed.js");
    const load = async (name) => JSON.parse(await readFile(join(dirname(release.assets), name)));
    const seeded = await seedContentWithReport(
      pool,
      await load("content-seed.json"),
      await load("content-translations.en.json"),
    );
    return { ok: true, ...seeded };
  };
  await seed(r0);
  const { createContentService } = await r0.load("content/service.js");
  const legacy = createContentService(r0Pool, f.clock);
  const { id: productId } = await first(pool, "SELECT id FROM products ORDER BY id LIMIT 1");
  const legacyWrite = async () => {
    const product = await legacy.getProduct(productId, f.actor);
    return legacy.adjustStock(
      productId,
      { revision: product.revision, delta: 1, reason: "fixture" },
      f.actor,
    );
  };
  await legacyWrite();
  const { runNativeTool } = await candidate.load("db/backup.js");
  const assetDirectory = join(dir, "profile-assets");
  await mkdir(assetDirectory, { mode: 0o700 });
  const { createContentBackup, migrateContentForDeployment } =
    await candidate.load("content/backup-proof.js");
  const backupOptions = async (label, release) => ({
    pool,
    database: f.dbConfig,
    verifyDatabase: (await createDatabaseFixture(t)).config.database,
    directory: join(dir, "backups", label),
    assetDirectory,
    releaseId: release.manifest.releaseId,
    flavor,
    runTool: (kind, args, io) => bridge(kind, args, io, runNativeTool),
  });
  const initialProof = await createContentBackup(await backupOptions("initial", r0));
  evidence.beforeUpgradeBackup = projectBackup(initialProof);
  const status = async (release, connection = pool) => {
    const { readContentDeploymentStatus } = await release.load("content/backup-proof.js");
    return readContentDeploymentStatus(connection, release.assets);
  };
  const execute = async (_config, target, action) => {
    const release = [r0, candidate].find((entry) => entry.dir === target);
    assert(release, "The historical observer must not be invoked on schema9");
    if (action === "content-status") return status(release);
    if (action === "content-migrate") {
      const result = await migrateContentForDeployment(
        pool,
        release.assets,
        release === candidate ? await backupOptions("upgrade", candidate) : undefined,
      );
      if (result.contentBackup) evidence.upgradeBackup = projectBackup(result.contentBackup);
      return result;
    }
    assert.equal(action, "content-seed");
    return seed(release);
  };
  const install = (from, to) =>
    lifecycle.prepareContent({ root: dir }, from, to, {
      backupReceipt: initialProof,
      run: execute,
      log: () => {},
    });
  const r0Before = await install(null, r0);
  assert.equal(r0Before.state, "complete");
  assert.equal(r0Before.installedVersion, 8);
  assert.equal(
    await f.scalar(
      "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='erp_operations'",
    ),
    "0",
  );
  evidence.r0Before9 = { installedVersion: r0Before.installedVersion, readiness: r0Before.state };
  const r0Base = await serveRelease(r0);
  evidence.r0Before9.httpReady = await probeReady(r0Base);

  evidence.phase = "schema9";
  const upgraded = await install(r0, candidate);
  assert.equal(upgraded.state, "complete");
  assert.equal(upgraded.installedVersion, 9);
  assert.equal(evidence.upgradeBackup.verified, true);
  assert.equal((await lifecycle.readRollbackFloor({ root: dir })).releaseId, r0.manifest.releaseId);
  evidence.candidate = { installedVersion: upgraded.installedVersion, readiness: upgraded.state };
  const candidateBase = await serveRelease(candidate);
  evidence.candidate.httpReady = await probeReady(candidateBase);
  const { probeErpDatabase } = await candidate.load("erp/capabilities.js");
  evidence.database = await probeErpDatabase(pool);
  assert.equal(evidence.database.checksEnforced, true);
  const { readContentCapability } = await candidate.load("content/capability.js");
  const ctx = { ...f, contentCapability: await readContentCapability(dirname(candidate.assets)) };

  evidence.phase = "syntheticPublication";
  const input = source();
  const { stageWorkbook } = await candidate.load("erp/import/staging.js");
  const { reconcileBatch } = await candidate.load("erp/import/reconcile.js");
  const { publishBatch } = await candidate.load("erp/import/publish.js");
  const batch = await stageWorkbook(ctx, f.actor, input);
  const reconciled = await reconcileBatch(ctx, f.actor, {
    batchId: batch.batchId,
    manifest: input.manifest,
  });
  assert.equal(reconciled.ok, true);
  const publicationBackup = await createContentBackup(
    await backupOptions("publication", candidate),
  );
  await publicationBackup.persist();
  f.clock.set(new Date());
  const publication = {
    batchId: batch.batchId,
    expectedMappingVersion: input.manifest.mappingVersion,
    operationKey: randomUUID(),
    backupReceiptHash: publicationBackup.receiptHash,
    reconcileReceiptHash: reconciled.receiptHash,
  };
  await publishBatch(ctx, f.actor, publication);
  assert.equal((await publishBatch(ctx, f.actor, publication)).replayed, true);
  evidence.database = await probeErpDatabase(pool);
  assert.equal(evidence.database.skuSearchEligibility, "ready");
  evidence.syntheticPublication = {
    sourceSha256: input.workbook.sha256,
    sourceVersion: input.manifest.sourceVersion,
    mappingVersion: input.manifest.mappingVersion,
    reconciliationSha256: reconciled.receiptHash,
    backup: projectBackup(publicationBackup),
  };

  evidence.phase = "pricing";
  const headers = {
    Origin: f.config.allowedOrigins[0],
    Authorization: `Bearer ${grant.accessToken}`,
    "Content-Type": "application/json",
    "X-Bibi-Request": "1",
  };
  const readPage = async (page) => {
    const response = await fetch(candidateBase + "/api/erp/" + page, { headers });
    assert.equal(response.status, 200, page);
    return response.json();
  };
  assert.equal((await readPage("availability")).ready, true);
  const customer = (await readPage("customers")).customers.find((c) => c.code === "C1");
  const item = (await readPage("items")).items.find((s) => s.barcode === "00123");
  const readCell = async () =>
    (await readPage("prices")).cells.find(
      (c) => c.customerId === customer.id && c.itemId === item.id,
    );
  const cell = await readCell();
  assert.equal(cell.price, "3.0000");
  const inputPrice = {
    itemId: item.id,
    customerId: customer.id,
    generation: Number(cell.generation),
    defaultRevision: Number(item.defaultRevision),
    price: "5",
    reason: "Synthetic recovery check",
    key: randomUUID(),
  };
  const save = async (base, body, status) => {
    const response = await fetch(base + "/api/erp/prices", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    assert.equal(response.status, status);
    await response.arrayBuffer();
  };
  await save(candidateBase, inputPrice, 200);
  await save(candidateBase, inputPrice, 200);
  await save(candidateBase, { ...inputPrice, key: randomUUID() }, 409);
  const updated = await readCell();
  assert.equal(updated.price, "5.0000");
  assert.equal(Number(updated.generation), inputPrice.generation + 1);
  evidence.pricing = { available: true, saved: true, replayed: true, staleRejected: true };
  evidence.phase = "operationDelta";
  await rehearseRecovery({
    dir,
    evidence,
    t,
    ctx,
    candidate,
    r0,
    original,
    legacy,
    productId,
    createContentService,
    install,
    f,
    createContentBackup,
    backupOptions,
    createDatabaseFixture,
    bases: { r0Base, candidateBase },
    checkR0: () =>
      save(
        r0Base,
        { ...inputPrice, key: randomUUID(), generation: Number(updated.generation) },
        404,
      ),
    probeReady,
    restoreTool: (args, io) => bridge("restore", args, io, runNativeTool),
  });
}

async function restoreCheckpoint(database, directory, checkpoint, restoreTool) {
  assertTestDatabaseTarget(database);
  const pairs = await readdir(directory);
  assert.equal(pairs.length, 1);
  const pair = join(directory, pairs[0]);
  const manifestBytes = await readFile(join(pair, "manifest.json"));
  assert.equal(hash(manifestBytes), checkpoint.manifestSha256);
  const manifest = JSON.parse(manifestBytes);
  assert.match(manifest.database.file, /^[a-f0-9-]+\.sql$/);
  const dump = join(pair, manifest.database.file);
  assert.equal(hash(await readFile(dump)), checkpoint.sha256);
  const credentials = join(directory, "recovery.cnf");
  try {
    await writeFile(
      credentials,
      [
        "[client]",
        `host=${JSON.stringify(database.host)}`,
        `port=${database.port}`,
        `user=${JSON.stringify(database.user)}`,
        `password=${JSON.stringify(database.password)}`,
        "default-character-set=utf8mb4",
        "protocol=TCP",
      ].join("\n") + "\n",
      { mode: 0o600, flag: "wx" },
    );
    await restoreTool([`--defaults-file=${credentials}`, "--binary-mode", database.database], {
      inputFile: dump,
    });
  } finally {
    await rm(credentials, { force: true });
  }
}

async function rehearseRecovery({
  dir,
  evidence,
  t,
  ctx,
  candidate,
  r0,
  original,
  legacy,
  productId,
  createContentService,
  install,
  f,
  createContentBackup,
  backupOptions,
  createDatabaseFixture,
  bases,
  checkR0,
  probeReady,
  restoreTool,
}) {
  const { pool } = f;
  const { applyTransition, transitionPayloadHash } = await candidate.load("erp/transitions.js");
  const actorId = f.actor.principal.id;
  const sku = await first(
    pool,
    "SELECT CAST(s.id AS CHAR) sku, CAST(k.id AS CHAR) reportKey FROM sales_items s JOIN erp_report_keys k ON k.sales_item_id=s.id WHERE s.barcode='00123'",
  );
  const { id: customerId, revision: expectedCustomerRevision } = await first(
    pool,
    "SELECT id,revision FROM customers WHERE code='C1'",
  );
  const next = {
    customerId,
    expectedCustomerRevision,
    occurredAt: "2026-11-04T00:00:00.000Z",
    visible: true,
    status: "confirmed",
    lines: [
      {
        salesItemId: sku.sku,
        qty: "4",
        unitPrice: "3",
        stockPolicy: "mapped",
        reportKeyId: sku.reportKey,
      },
    ],
  };
  const apply = (target, request, doc) =>
    applyTransition(
      target,
      f.actor,
      { ...request, payloadHash: transitionPayloadHash(request, doc) },
      doc,
    );
  const request = {
    kind: "sale",
    action: "confirm",
    key: randomUUID(),
    documentId: randomUUID(),
    expectedRevision: 0,
    reason: "recovery rehearsal",
  };
  await apply(
    ctx,
    {
      ...request,
      kind: "receipt",
      action: "receipt_confirm",
      key: randomUUID(),
      documentId: randomUUID(),
    },
    { ...next, lines: [{ ...next.lines[0], qty: "10" }] },
  );

  const { id: wordsId } = await first(
    pool,
    "SELECT CAST(id AS CHAR) id FROM sales_order_versions WHERE customer_id=? ORDER BY id LIMIT 1",
    [customerId],
  );
  const words = {
    words_rule_version: "synthetic-rule-v1",
    amount_in_words: "Sáu đồng. ",
    template_version: "synthetic-template-v1",
  };
  // The Excel runtime golden renderer is not available; seed a storage-only fixture.
  await pool.execute(
    "UPDATE sales_order_versions SET words_rule_version=?,amount_in_words=?,template_version=? WHERE id=?",
    [...Object.values(words), wordsId],
  );
  await pool.execute("UPDATE customers SET name=? WHERE id=?", ["Renamed fixture", customerId]);
  const readWords = (connection) =>
    first(
      connection,
      "SELECT words_rule_version,amount_in_words,template_version FROM sales_order_versions WHERE id=?",
      [wordsId],
    );
  const websiteSnapshot = async (connection) => ({
    product: await first(connection, "SELECT stock,reserved,revision FROM products WHERE id=?", [
      productId,
    ]),
    movements: await rows(
      connection,
      "SELECT source,delta,stock_before,stock_after,reason,actor_id FROM stock_movements WHERE product_id=? ORDER BY stock_before,stock_after,source,reason,actor_id",
      [productId],
    ),
    auditCount: (
      await first(
        connection,
        "SELECT COUNT(*) n FROM audit_logs WHERE actor_id=? AND target_id=? AND action='product.stock_adjust'",
        [actorId, productId],
      )
    ).n,
  });
  const websiteBefore = await websiteSnapshot(pool);
  const websiteAdjustment = {
    productId,
    input: { revision: Number(websiteBefore.product.revision), delta: 1, reason: "fixture" },
  };
  const adjustWebsite = (service, { productId, input }) =>
    service.adjustStock(productId, input, f.actor);
  const recoveryOptions = await backupOptions("recovery", candidate);
  const checkpoint = await createContentBackup(recoveryOptions);
  assert.equal(checkpoint.verified, true);
  assert.equal(checkpoint.schemaVersion, 9);
  evidence.recoveryBackup = projectBackup(checkpoint);
  evidence.restoredAllTableDigests = checkpoint.verified;
  const checkpointRows = await captureRecoveryState(pool, f.dbConfig);

  const operations = ["confirm", "hide", "edit", "unhide", "void"].map((action, i) => ({
    request: { ...request, action, key: randomUUID(), expectedRevision: i },
    next: {
      ...next,
      visible: !["hide", "edit"].includes(action),
      status: action === "void" ? "void" : "confirmed",
      lines: [{ ...next.lines[0], qty: i < 2 ? "4" : "7" }],
    },
  }));
  const journal = JSON.stringify({ operations, websiteAdjustment });
  const journalPath = join(dir, "recovery-operations.json");
  await writeFile(journalPath, journal, { flag: "wx", mode: 0o600, flush: true });
  const play = async (target, entries) => {
    const deltas = [];
    for (const { request, next } of entries) {
      const result = await apply(target, request, next);
      assert.equal(result.replayed, false);
      const retried = await apply(target, request, next);
      assert.equal(retried.replayed, true);
      assert.equal(retried.operationId, result.operationId);
      deltas.push(result.movements[0]?.qty ?? "0");
    }
    return deltas;
  };
  const snapshot = async (connection) => ({
    versions: await rows(
      connection,
      "SELECT CAST(v.revision AS CHAR) revision,v.status,v.visible,v.line_subtotal,v.vat_amount,v.grand_total FROM sales_order_versions v JOIN sales_orders o ON v.order_id=o.id WHERE o.public_id=? ORDER BY v.revision",
      [request.documentId],
    ),
    operations: await rows(
      connection,
      "SELECT x.client_key,x.payload_hash,CAST(x.from_revision AS CHAR) from_rev,CAST(x.to_revision AS CHAR) to_rev,CAST(x.data_revision AS CHAR) data_rev FROM erp_operations x JOIN sales_orders o ON x.order_id=o.id WHERE o.public_id=? ORDER BY x.data_revision",
      [request.documentId],
    ),
    movements: await rows(
      connection,
      "SELECT m.delta,m.stock_before,m.stock_after FROM stock_movements m JOIN sales_orders o ON m.order_id=o.id JOIN erp_operations x ON x.id=m.operation_id WHERE o.public_id=? ORDER BY x.data_revision",
      [request.documentId],
    ),
    auditCount: (
      await first(
        connection,
        "SELECT COUNT(*) n FROM audit_logs WHERE actor_id=? AND target_id=? AND action LIKE 'erp.%'",
        [actorId, request.documentId],
      )
    ).n,
    words: await readWords(connection),
  });
  const deltas = await play(ctx, operations);
  assert.deepEqual(deltas, ["-4", "4", "0", "-7", "7"]);
  evidence.transitionDeltas = deltas;
  const final = await snapshot(pool);
  assert.equal(final.operations.length, operations.length);
  assert.equal(Number(final.auditCount), operations.length);
  assert.deepEqual(final.words, words);
  const { rebuildErp } = await candidate.load("erp/rebuild.js");
  const rebuild = await rebuildErp(ctx, f.actor, { chunkSize: 50, cancelled: () => false });
  assert.equal(rebuild.mismatches, 0);
  evidence.aggregateMismatches = rebuild.mismatches;

  evidence.phase = "applicationRollback";
  const back = await install(candidate, r0);
  assert.equal(back.state, "complete");
  assert.equal(back.installedVersion, 9);
  evidence.r0AfterWrite = { installedVersion: back.installedVersion, readiness: back.state };
  evidence.r0AfterWrite.httpReady = await probeReady(bases.r0Base);
  await checkR0();
  evidence.pricing.r0Status = 404;
  await assert.rejects(install(r0, original), /below R0 rollback floor/);
  evidence.originalBinaryRollbackAllowed = false;
  const before = await legacy.listStockMovements({ page: 1, pageSize: 100 }, f.actor);
  await adjustWebsite(legacy, websiteAdjustment);
  const after = await legacy.listStockMovements({ page: 1, pageSize: 100 }, f.actor);
  const owned = await rows(pool, "SELECT id FROM stock_movements WHERE product_id IS NOT NULL");
  assert.equal(after.total, before.total + 1);
  assert.equal(after.total, owned.length);
  const ownedIds = new Set(owned.map(({ id }) => id));
  evidence.legacyErpLeakCount = after.items.filter(({ id }) => !ownedIds.has(id)).length;
  assert.equal(evidence.legacyErpLeakCount, 0);
  assert.deepEqual(await snapshot(pool), final);
  const websiteAfter = await websiteSnapshot(pool);
  assert.equal(Number(websiteAfter.product.stock) - Number(websiteBefore.product.stock), 1);
  assert.equal(websiteAfter.product.reserved, websiteBefore.product.reserved);
  assert.equal(websiteAfter.movements.length - websiteBefore.movements.length, 1);
  assert.equal(Number(websiteAfter.auditCount) - Number(websiteBefore.auditCount), 1);
  const exactDelta = recoveryDelta(checkpointRows, await captureRecoveryState(pool, f.dbConfig));
  const exactJournal = JSON.stringify(exactDelta);
  const exactJournalPath = join(dir, "recovery-row-delta.json");
  await writeFile(exactJournalPath, exactJournal, { flag: "wx", mode: 0o600, flush: true });

  evidence.phase = "replay";
  const verifier = await createDatabaseFixture(t);
  const { createDbPool } = await candidate.load("db/pool.js");
  const restoredPool = createDbPool({ ...verifier.config, connectionLimit: 5 });
  t.after(() => restoredPool.end());
  await restoreCheckpoint(verifier.config, recoveryOptions.directory, checkpoint, restoreTool);
  const restoredPrice = await first(
    restoredPool,
    "SELECT price FROM customer_prices WHERE customer_id=? AND sales_item_id=?",
    [customerId, sku.sku],
  );
  assert.equal(restoredPrice.price, "5.0000");
  evidence.pricing.restored = true;
  assert.deepEqual(await readWords(restoredPool), words);
  assert.equal((await snapshot(restoredPool)).operations.length, 0);
  assert.deepEqual(await websiteSnapshot(restoredPool), websiteBefore);
  const recovered = JSON.parse(await readFile(journalPath, "utf8"));
  assert.equal(hash(JSON.stringify(recovered)), hash(journal));
  const restored = { ...ctx, pool: restoredPool, dbConfig: verifier.config };
  assert.deepEqual(await play(restored, recovered.operations), deltas);
  await adjustWebsite(createContentService(restoredPool, f.clock), recovered.websiteAdjustment);
  assert.deepEqual(await websiteSnapshot(restoredPool), websiteAfter);
  const replayed = await snapshot(restoredPool);
  assert.deepEqual(replayed, final);
  assert.equal(
    (await rebuildErp(restored, f.actor, { chunkSize: 50, cancelled: () => false })).mismatches,
    0,
  );
  const exactVerifier = await createDatabaseFixture(t);
  const exactPool = createDbPool({ ...exactVerifier.config, connectionLimit: 5 });
  t.after(() => exactPool.end());
  await restoreCheckpoint(exactVerifier.config, recoveryOptions.directory, checkpoint, restoreTool);
  const exactReplay = await readFile(exactJournalPath, "utf8");
  assert.equal(hash(exactReplay), hash(exactJournal));
  await recoverRows(exactPool, exactVerifier.config, JSON.parse(exactReplay));
  const exactCtx = { ...ctx, pool: exactPool, dbConfig: exactVerifier.config };
  const identitySql =
    "SELECT public_id, result FROM erp_operations WHERE actor_id=? AND client_key=?";
  for (const entry of operations) {
    const params = [actorId, entry.request.key];
    const originalOperation = await first(pool, identitySql, params);
    assert.deepEqual(await first(exactPool, identitySql, params), originalOperation);
    const retry = await apply(exactCtx, entry.request, entry.next);
    assert.equal(retry.replayed, true);
    assert.equal(retry.operationId, originalOperation.public_id);
  }
  evidence.recoveryDelta = {
    sha256: hash(journal),
    operations: final.operations.length,
    websiteAdjustments: websiteAfter.movements.length - websiteBefore.movements.length,
    rowDeltaSha256: hash(exactReplay),
    exactIdentityReplay: true,
    changedTables: exactDelta.changed.length,
  };

  evidence.phase = "http";
  const grant = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
  const headers = {
    Origin: f.config.allowedOrigins[0],
    Authorization: `Bearer ${grant.accessToken}`,
    "Content-Type": "application/json",
    "X-Bibi-Request": "1",
  };
  const absentMutationRoutes = ["sales", "imports", "receipts", "adjustments"];
  for (const base of [bases.r0Base, bases.candidateBase]) {
    const ids = [];
    for (let page = 1; page <= ownedIds.size; page++) {
      const response = await fetch(`${base}/api/stock-movements?page=${page}&pageSize=1`, {
        headers,
      });
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.total, ownedIds.size);
      ids.push(...body.items.map(({ id }) => id));
    }
    assert.deepEqual(ids.toSorted(), [...ownedIds].toSorted());
    for (const resource of absentMutationRoutes) {
      const response = await fetch(`${base}/api/erp/${resource}`, {
        method: "POST",
        headers,
        body: "{}",
      });
      assert.equal(response.status, 404, resource);
      await response.arrayBuffer();
    }
  }
  evidence.absentMutationRoutes = absentMutationRoutes;
  evidence.phase = "complete";
}

export async function runP1Acceptance({ output }) {
  const target = isolatedTarget();
  return withErpP1RunLock(() => runAcceptance(output, target));
}

async function runAcceptance(output, target) {
  const flavor = await inspectIsolatedTarget(target);
  const current = await cleanRevision();
  const receiptPath = resolve(output);
  const evidence = { productionChanges: 0 };
  const gates = {
    technicalRehearsal: "failed",
    performance: "blocked",
    hosting: "blocked",
    originalWorkbook: "blocked",
    excelRuntime: "blocked",
  };
  await mkdir(dirname(receiptPath), { recursive: true, mode: 0o700 });
  const outputFile = await open(receiptPath, "wx", 0o600);
  const cleanups = [];
  try {
    const dir = await mkdtemp(join(tmpdir(), "bibi-erp-p1-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    await rehearse({ dir, flavor, evidence, gates, current, after: (fn) => cleanups.push(fn) });
    assert.equal(await cleanRevision(), current, "ERP P1 candidate changed during rehearsal");
    gates.technicalRehearsal = "passed";
  } finally {
    try {
      for (const fn of cleanups.reverse())
        await fn().catch((error) => {
          gates.technicalRehearsal = "failed";
          evidence.cleanupError = error.code ?? error.name;
        });
    } finally {
      try {
        await outputFile.writeFile(JSON.stringify({ version: 1, evidence, gates }, null, 2) + "\n");
        await outputFile.sync();
      } finally {
        await outputFile.close();
      }
    }
  }
  return { ok: Object.values(gates).every((gate) => gate === "passed"), gates };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 2 || args[0] !== "--output" || !args[1])
      throw new Error("Usage: erp-p1-acceptance.mjs --output <new receipt path>");
    const { ok, gates } = await runP1Acceptance({ output: args[1] });
    console.log(ok ? "ERP_P1_ACCEPTANCE_OK" : "ERP_P1_ACCEPTANCE_BLOCKED");
    console.log(JSON.stringify({ gates }));
    process.exitCode = ok ? 0 : 2;
  } catch (error) {
    console.error("ERP_P1_ACCEPTANCE_FAILED", error.code ?? error.name);
    process.exitCode = 1;
  }
}
