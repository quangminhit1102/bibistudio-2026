"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { randomUUID } = require("node:crypto");
const { validateManifest } = require("./release.cjs");
const { readSeoRelease, renderSeoRouting } = require("./seo-routing.cjs");
const {
  prepareDatabase,
  assertRollbackCompatible,
  runDatabaseTool,
  verifyReleaseProbe,
  rotateLegacyReleaseProbe,
} = require("./database-lifecycle.cjs");
const { verifyDatabaseAssets, LOGIN_SECURITY_SCHEMA_VERSION } = require("./database-metadata.cjs");
const { verifyAccessLogAssets, checkAccessLogCompatibility } = require("./access-log-metadata.cjs");
const execute = promisify(execFile);
const { prepareProfileLifecycle } = require("./profile-lifecycle.cjs");
const { prepareVisitorLifecycle } = require("./visitor-lifecycle.cjs");
const { prepareVisitorContext } = require("./visitor-context-lifecycle.cjs");
const { prepareVisitorControls } = require("./visitor-controls-lifecycle.cjs");
const { prepareContent, readRollbackFloor } = require("./content-lifecycle.cjs");
const {
  validateRelayConfiguration,
  installRelayRouting,
  verifyRelayRouting,
} = require("./visitor-context-routing.cjs");
function inside(base, target) {
  const relative = path.relative(path.resolve(base), path.resolve(target));
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative))
    throw new Error("Path outside configured environment");
  return path.resolve(target);
}
async function inspectRelease(config, id) {
  if (!/^(?:[a-f0-9]{40}-[1-9][0-9]*|baseline)$/.test(id)) throw new Error("Invalid release ID");
  const dir = inside(config.root, path.join(config.root, "releases", id));
  const real = await fs.realpath(dir);
  inside(path.join(config.root, "releases"), real);
  const m = JSON.parse(await fs.readFile(path.join(real, "manifest.json"), "utf8"));
  if (id === "baseline") {
    if (!m.isBaseline || m.releaseId !== id) throw new Error("Invalid baseline");
  } else {
    validateManifest(m, { requireCI: true });
    if (m.releaseId !== id) throw new Error("Release ID mismatch");
  }
  if (!m.isBaseline) readSeoRelease(real, m);
  return { dir: real, manifest: m };
}
async function point(config, dir) {
  inside(path.join(config.root, "releases"), dir);
  await refreshPublicMetadata(config, dir);
  const next = path.join(config.root, ".current-" + randomUUID());
  await fs.symlink(dir, next, process.platform === "win32" ? "junction" : "dir");
  const current = path.join(config.root, "current");
  if (process.platform === "win32")
    await fs.unlink(current).catch((e) => {
      if (e.code !== "ENOENT") throw e;
    });
  await fs.rename(next, current);
}
async function refreshPublicMetadata(config, dir) {
  // Archives use epoch mtimes for reproducibility. LiteSpeed can reuse old
  // static bytes across symlink switches when size and mtime are unchanged.
  // Change filesystem metadata only; the artifact's file contents stay intact.
  const marker = path.join(config.root, "last-public-mtime");
  let previous = 0;
  try {
    const value = (await fs.readFile(marker, "utf8")).trim();
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
      throw new Error("Invalid public file timestamp marker");
    previous = Number(value);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  // A strict second-level increase also handles rapid rollback/re-activation.
  const seconds = Math.max(Math.floor(Date.now() / 1000), previous + 1);
  await atomicWrite(marker, String(seconds));
  async function stamp(base, top = false) {
    for (const entry of await fs.readdir(base, { withFileTypes: true })) {
      if (top && entry.name === "assets") continue;
      const file = path.join(base, entry.name);
      if (entry.isDirectory()) await stamp(file);
      else if (entry.isFile()) await fs.utimes(file, seconds, seconds);
      else throw new Error("Unexpected public release entry");
    }
  }
  await stamp(path.join(dir, "frontend"), true);
}
async function atomicWrite(file, bytes, mode = 0o600) {
  const next = file + ".new-" + randomUUID();
  await fs.writeFile(next, bytes, { mode });
  await fs.rename(next, file);
}
async function mergeAssets(config, dir) {
  const src = path.join(dir, "frontend/assets"),
    dest = path.join(config.site, "assets");
  await fs.mkdir(dest, { recursive: true });
  async function copy(from, to) {
    for (const entry of await fs.readdir(from, { withFileTypes: true })) {
      const a = path.join(from, entry.name),
        b = inside(config.site, path.join(to, entry.name));
      if (entry.isDirectory()) {
        await fs.mkdir(b, { recursive: true });
        await copy(a, b);
      } else if (entry.isFile()) {
        const bytes = await fs.readFile(a);
        let old;
        try {
          old = await fs.readFile(b);
        } catch (e) {
          if (e.code !== "ENOENT") throw e;
        }
        if (old && !old.equals(bytes)) throw new Error(`Immutable asset collision: ${entry.name}`);
        if (!old) await fs.writeFile(b, bytes, { flag: "wx" });
      } else throw new Error("Invalid asset entry");
    }
  }
  await copy(src, dest);
}
// How a failed command ended and the last lines it printed, for the deploy log.
function commandFailure(label, error, timeout) {
  const ended =
    error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
      ? "printed more than the output limit"
      : error.killed
        ? `stopped at the ${timeout / 1000} s limit`
        : typeof error.code === "number"
          ? `exit code ${error.code}`
          : `could not run (${error.code ?? "unknown error"})`;
  const lines = `${error.stdout ?? ""}\n${error.stderr ?? ""}`
    .split(/\r?\n/)
    .map((line) => line.trimEnd().replace(/\/\/[^/@\s]+@/g, "//***@"))
    .filter(Boolean)
    .slice(-25)
    .map((line) => "  " + line.slice(0, 300));
  return (
    `${label} failed: ${ended}` +
    (lines.length ? `; its last lines:\n${lines.join("\n")}` : "; it printed nothing")
  );
}
// --loglevel=verbose: npm prints nothing while it waits, so a stopped install would say nothing.
async function install(config, dir, { timeout = 180000 } = {}) {
  const env = {
    ...process.env,
    PATH: config.runtimeBin + path.delimiter + process.env.PATH,
    NODE_ENV: "production",
  };
  try {
    await execute(
      config.npmBin,
      ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=verbose"],
      {
        cwd: path.join(dir, "backend"),
        env,
        maxBuffer: 8 * 1024 * 1024,
        timeout,
      },
    );
  } catch (error) {
    throw new Error(commandFailure("npm ci", error, timeout));
  }
}
async function restart(config) {
  await fs.mkdir(path.join(config.root, "app/tmp"), { recursive: true });
  await fs.writeFile(path.join(config.root, "app/tmp/restart.txt"), String(Date.now()));
}
async function restartAndVerify(config, m, hooks) {
  await (hooks.restart ?? restart)(config);
  const deadline = Date.now() + 60000;
  await applyRouting(config, m, deadline);
  await (hooks.verify ?? verify)(config, m, deadline);
}
function healthSignal(deadline) {
  return AbortSignal.timeout(Math.max(1, Math.min(5000, deadline - Date.now())));
}
async function verify(config, m, deadline = Date.now() + 60000) {
  const pagePath =
    !m.isBaseline && readSeoRelease(path.join(config.root, "releases", m.releaseId), m)
      ? "/"
      : "/products/ca-phe-voi-nguoi-thuong-notebook";
  let last;
  do {
    try {
      if (!m.isBaseline) {
        const seo = readSeoRelease(path.join(config.root, "releases", m.releaseId), m);
        const template = await fs.readFile(
          path.join(__dirname, "frontend.htaccess.template"),
          "utf8",
        );
        if (
          (await fs.readFile(path.join(config.site, ".htaccess"), "utf8")) !==
          frontendRouting(config, template, seo)
        )
          throw new Error("Routing mode mismatch for selected release capability");
        const api = await fetch(config.baseUrl + "/api/version", {
          signal: healthSignal(deadline),
          cache: "no-store",
        });
        const v = await api.json();
        if (!api.ok || v.releaseId !== m.releaseId || v.sourceSha !== m.sourceSha)
          throw new Error("Backend release mismatch");
        const fe = await fetch(config.baseUrl + "/version.json", {
          signal: healthSignal(deadline),
          cache: "no-store",
        });
        const f = await fe.json();
        if (!fe.ok || f.releaseId !== m.releaseId || f.sourceSha !== m.sourceSha)
          throw new Error("Frontend release mismatch");
      }
      const page = await fetch(config.baseUrl + pagePath, {
        signal: healthSignal(deadline),
      });
      if (!page.ok || !page.headers.get("content-type")?.includes("text/html"))
        throw new Error("Frontend HTTP check failed");
      const image = await fetch(config.baseUrl + "/catalogue/motivation-ca-phe-nguoi-thuong.jpeg", {
        signal: healthSignal(deadline),
      });
      if (!image.ok || !image.headers.get("content-type")?.startsWith("image/"))
        throw new Error("Catalogue image check failed");
      if (m.visitorContext) await verifyRelayRouting(config);
      return;
    } catch (e) {
      last = e;
      const remaining = deadline - Date.now();
      if (remaining > 0) await new Promise((r) => setTimeout(r, Math.min(1000, remaining)));
    }
  } while (Date.now() < deadline);
  throw last ?? new Error("Health check timed out");
}
// Everything in the shared assets directory has a content hash in its name, so a browser
// never needs to ask for it again. The rules live beside the files, not in a release:
// mergeAssets would treat a release's copy as an immutable asset and refuse later edits.
const ASSET_RULES =
  "<IfModule mod_headers.c>\n" +
  '  Header set Cache-Control "public, max-age=31536000, immutable"\n' +
  "</IfModule>\n";
function frontendRouting(config, template, seo) {
  let rules = renderSeoRouting(template, seo);
  if (config.environment === "staging")
    rules +=
      '\n<IfModule mod_headers.c>\nHeader set X-Robots-Tag "noindex, nofollow"\n</IfModule>\n';
  return rules;
}
async function applyRouting(config, m, deadline = Date.now() + 60000) {
  const assetRules = path.join(config.site, "assets", ".htaccess");
  if (m.isBaseline) {
    await fs.rm(assetRules, { force: true });
    await atomicWrite(
      path.join(config.site, ".htaccess"),
      await fs.readFile(path.join(config.root, "baseline.htaccess")),
      0o644,
    );
    return;
  }
  await fs.mkdir(path.dirname(assetRules), { recursive: true });
  await atomicWrite(assetRules, ASSET_RULES, 0o644);
  const publicLink = path.join(config.site, "_bibi"),
    target = path.join(config.root, "current/frontend");
  try {
    const existing = await fs.readlink(publicLink);
    if (path.resolve(existing) !== path.resolve(target))
      throw new Error("Unexpected public release link");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    await fs.symlink(target, publicLink, process.platform === "win32" ? "junction" : "dir");
  }
  let rules = await fs.readFile(path.join(__dirname, "frontend.htaccess.template"), "utf8");
  const seo = readSeoRelease(await fs.realpath(path.join(config.root, "current")), m);
  let seoReady = false;
  if (seo) {
    let attempt = 0;
    while (Date.now() < deadline) {
      try {
        const response = await fetch(config.baseUrl + "/api/seo/render?path=%2F", {
          signal: healthSignal(deadline),
          cache: "no-store",
        });
        seoReady =
          response.status === 200 &&
          response.headers.get("content-type")?.includes("text/html") &&
          response.headers.get("X-Bibi-SEO-Release") === m.releaseId;
        await response.body?.cancel();
      } catch {
        seoReady = false;
      }
      if (seoReady) break;
      const remaining = deadline - Date.now();
      if (remaining > 0)
        await new Promise((resolve) =>
          setTimeout(resolve, Math.min(250 * 2 ** Math.min(attempt++, 3), remaining)),
        );
    }
  }
  rules = frontendRouting(config, rules, seoReady ? seo : null);
  await atomicWrite(path.join(config.site, ".htaccess"), rules, 0o644);
}
async function currentTarget(config) {
  try {
    return await fs.realpath(path.join(config.root, "current"));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    return null;
  }
}
async function activateRelease(config, id, hooks = {}) {
  const { dir, manifest } = await inspectRelease(config, id);
  if (manifest.isBaseline) throw new Error("Use rollback for baseline");
  const old = await currentTarget(config);
  if (config.environment === "production") {
    if (!old)
      throw new Error(
        "A verified baseline or previous release is required before production activation",
      );
    const prior = await inspectRelease(config, path.basename(old));
    await fs.access(path.join(prior.dir, ".successful"));
    if (prior.manifest.isBaseline) await fs.access(path.join(config.root, "baseline.htaccess"));
  }
  const originalRules = await fs.readFile(path.join(config.site, ".htaccess")).catch((e) => {
    if (e.code !== "ENOENT") throw e;
    return null;
  });
  let oldManifest;
  if (old) oldManifest = JSON.parse(await fs.readFile(path.join(old, "manifest.json"), "utf8"));
  let highest = "0";
  try {
    highest = (await fs.readFile(path.join(config.root, "highest-staging-run"), "utf8")).trim();
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  if (config.environment === "staging" && BigInt(manifest.ciRunId) < BigInt(highest))
    throw new Error("Refusing older staging release");
  if (manifest.database && oldManifest?.database) {
    const crossingLoginSecurity =
      oldManifest.database.compatibleMax < LOGIN_SECURITY_SCHEMA_VERSION &&
      manifest.database.requiredMin >= LOGIN_SECURITY_SCHEMA_VERSION;
    if (crossingLoginSecurity) {
      if (!config.loginSecurityMigration)
        throw new Error(
          "Login security migration is one-way; set loginSecurityMigration to acknowledge no rollback before activating",
        );
    } else {
      assertRollbackCompatible(oldManifest, {
        state: "complete",
        version: manifest.database.requiredMin,
        migrationChecksums: manifest.database.migrationChecksums,
      });
    }
  } else if (manifest.database?.requiredMin >= LOGIN_SECURITY_SCHEMA_VERSION && oldManifest) {
    throw new Error("A login security compatible rollback target is required before activation");
  } else if (manifest.database && config.environment === "production") {
    if (config.preAuthRollbackReleaseId !== oldManifest?.releaseId)
      throw new Error("Explicit pre-auth degraded-admin rollback target required");
  } else if (oldManifest?.database) {
    const schema = await (hooks.databaseStatus ?? runDatabaseTool)(
      config,
      old,
      "status",
      oldManifest,
    );
    assertRollbackCompatible(manifest, schema, {
      allowPreAuth: true,
    });
  }
  if (manifest.accessLogs)
    await verifyAccessLogAssets(path.join(dir, "backend"), manifest.accessLogs);
  if (manifest.visitorContext) await validateRelayConfiguration(config);
  await (hooks.install ?? install)(config, dir);
  const profileBackup = await prepareProfileLifecycle(
    config,
    old ? { dir: old, manifest: oldManifest } : null,
    { dir, manifest },
    { run: hooks.profileRun },
  );
  await prepareVisitorLifecycle(
    config,
    old ? { dir: old, manifest: oldManifest } : null,
    { dir, manifest },
    {
      run: hooks.visitorRun,
      retire: hooks.retireVisitorCrons,
      backupReceipt: profileBackup,
    },
  );
  if (manifest.database) {
    const receipt = await (hooks.prepareDatabase ?? prepareDatabase)(
      config,
      { dir, manifest },
      { backupReceipt: profileBackup },
    );
    await atomicWrite(path.join(dir, ".database-prepared.json"), JSON.stringify(receipt));
  }
  await prepareVisitorContext(
    config,
    old ? { dir: old, manifest: oldManifest } : null,
    { dir, manifest },
    { backupReceipt: profileBackup, run: hooks.contextRun },
  );
  if (manifest.visitorContext) await installRelayRouting(config);
  await prepareVisitorControls(
    config,
    old ? { dir: old, manifest: oldManifest } : null,
    { dir, manifest },
    { backupReceipt: profileBackup, run: hooks.controlsRun },
  );
  await prepareContent(
    config,
    old ? { dir: old, manifest: oldManifest } : null,
    { dir, manifest },
    { backupReceipt: profileBackup, run: hooks.contentRun },
  );
  await mergeAssets(config, dir);
  try {
    await point(config, dir);
    await restartAndVerify(config, manifest, hooks);
    if (manifest.database) {
      const crossingLoginSecurity =
        !!oldManifest?.database &&
        oldManifest.database.compatibleMax < LOGIN_SECURITY_SCHEMA_VERSION &&
        manifest.database.requiredMin >= LOGIN_SECURITY_SCHEMA_VERSION;
      if (crossingLoginSecurity)
        await (hooks.rotateLegacyReleaseProbe ?? rotateLegacyReleaseProbe)(config, {
          dir,
          manifest,
        });
      const probe = await (hooks.verifyReleaseProbe ?? verifyReleaseProbe)(config, {
        dir,
        manifest,
      });
      await atomicWrite(path.join(dir, ".release-probe.json"), JSON.stringify(probe));
    }
    await atomicWrite(path.join(dir, ".successful"), new Date().toISOString());
    if (old) await atomicWrite(path.join(config.root, "previous"), oldManifest.releaseId);
    if (config.environment === "staging")
      await atomicWrite(path.join(config.root, "highest-staging-run"), manifest.ciRunId);
    console.log(
      JSON.stringify({
        event: "deployed",
        ...(manifest.visitorContext ? { visitorContext: true } : {}),
        environment: config.environment,
        releaseId: id,
        previousReleaseId: oldManifest?.releaseId ?? null,
      }),
    );
  } catch (error) {
    if (old) {
      try {
        if (manifest.database && oldManifest.database) {
          const schema = await (hooks.databaseStatus ?? runDatabaseTool)(
            config,
            old,
            "status",
            oldManifest,
          );
          assertRollbackCompatible(oldManifest, schema);
        }
        await prepareProfileLifecycle(
          config,
          { dir, manifest },
          { dir: old, manifest: oldManifest },
          { run: hooks.profileRun },
        );
        await point(config, old);
        await restartAndVerify(config, oldManifest, hooks);
        if (oldManifest.database)
          await (hooks.verifyReleaseProbe ?? verifyReleaseProbe)(config, {
            dir: old,
            manifest: oldManifest,
          });
      } catch (rollback) {
        throw new Error(`Deploy failed: ${error.message}; ROLLBACK FAILED: ${rollback.message}`);
      }
    } else {
      await fs.unlink(path.join(config.root, "current")).catch((e) => {
        if (e.code !== "ENOENT") throw e;
      });
      if (originalRules)
        await atomicWrite(path.join(config.site, ".htaccess"), originalRules, 0o644);
      else await fs.rm(path.join(config.site, ".htaccess"), { force: true });
      await (hooks.restart ?? restart)(config);
    }
    throw new Error(
      `Deploy failed: ${error.message}; ${old ? "previous release restored" : "no previous release exists"}${manifest.database && !oldManifest?.database ? "; degraded-admin: pre-auth rollback has no auth service" : ""}`,
    );
  }
}
async function rollbackRelease(config, id, hooks = {}) {
  const { dir, manifest } = await inspectRelease(config, id);
  if (!manifest.isBaseline) await fs.access(path.join(dir, ".successful"));
  const current = await currentTarget(config);
  const active = current
    ? JSON.parse(await fs.readFile(path.join(current, "manifest.json"), "utf8"))
    : null;
  let degradedAdmin = false;
  if (!manifest.database && active?.database) {
    const schema = await (hooks.databaseStatus ?? runDatabaseTool)(
      config,
      current,
      "status",
      active,
    );
    degradedAdmin = assertRollbackCompatible(manifest, schema, {
      allowPreAuth: config.preAuthRollbackReleaseId === id,
    }).degradedAdmin;
  }
  const profileBackup = await prepareProfileLifecycle(
    config,
    current ? { dir: current, manifest: active } : null,
    { dir, manifest },
    { run: hooks.profileRun },
  );
  await prepareVisitorLifecycle(
    config,
    current ? { dir: current, manifest: active } : null,
    { dir, manifest },
    {
      run: hooks.visitorRun,
      retire: hooks.retireVisitorCrons,
      backupReceipt: profileBackup,
    },
  );
  if (manifest.visitorContext) await validateRelayConfiguration(config);
  await prepareVisitorContext(
    config,
    current ? { dir: current, manifest: active } : null,
    { dir, manifest },
    { backupReceipt: profileBackup, run: hooks.contextRun },
  );
  if (manifest.visitorContext) await installRelayRouting(config);
  await prepareVisitorControls(
    config,
    current ? { dir: current, manifest: active } : null,
    { dir, manifest },
    { backupReceipt: profileBackup, run: hooks.controlsRun },
  );
  await prepareContent(
    config,
    current ? { dir: current, manifest: active } : null,
    { dir, manifest },
    { backupReceipt: profileBackup, run: hooks.contentRun },
  );
  if (manifest.database) {
    await verifyDatabaseAssets(path.join(dir, "backend"), manifest.database);
    const schema = await (hooks.databaseStatus ?? runDatabaseTool)(config, dir, "status", manifest);
    assertRollbackCompatible(manifest, schema);
    if (manifest.accessLogs) {
      await verifyAccessLogAssets(path.join(dir, "backend"), manifest.accessLogs);
      checkAccessLogCompatibility(
        manifest.accessLogs,
        await (hooks.databaseStatus ?? runDatabaseTool)(config, dir, "access-log-status", manifest),
      );
    }
  }
  const originalRules = await fs.readFile(path.join(config.site, ".htaccess")).catch((e) => {
    if (e.code !== "ENOENT") throw e;
    return null;
  });
  try {
    await point(config, dir);
    await restartAndVerify(config, manifest, hooks);
    if (manifest.database)
      await (hooks.verifyReleaseProbe ?? verifyReleaseProbe)(config, {
        dir,
        manifest,
      });
  } catch (error) {
    try {
      if (current) {
        await prepareProfileLifecycle(
          config,
          { dir, manifest },
          { dir: current, manifest: active },
          { run: hooks.profileRun },
        );
        await point(config, current);
        await restartAndVerify(config, active, hooks);
        if (active.database)
          await (hooks.verifyReleaseProbe ?? verifyReleaseProbe)(config, {
            dir: current,
            manifest: active,
          });
      } else {
        await fs.unlink(path.join(config.root, "current"));
        if (originalRules)
          await atomicWrite(path.join(config.site, ".htaccess"), originalRules, 0o644);
        else await fs.rm(path.join(config.site, ".htaccess"), { force: true });
        await (hooks.restart ?? restart)(config);
      }
    } catch (recovery) {
      throw new Error(`Rollback failed: ${error.message}; RECOVERY FAILED: ${recovery.message}`);
    }
    throw new Error(`Rollback failed: ${error.message}; previous release restored`);
  }
  console.log(
    JSON.stringify({
      event: "rolled-back",
      environment: config.environment,
      releaseId: id,
      degradedAdmin,
    }),
  );
}
async function managedBytes(dir) {
  let total = 0;
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    if (e.isSymbolicLink()) continue;
    const p = path.join(dir, e.name);
    total += e.isDirectory() ? await managedBytes(p) : (await fs.stat(p)).size;
  }
  return total;
}
async function managedUsage(config) {
  let total = await managedBytes(config.root);
  const assets = path.join(config.site, "assets");
  const relation = path.relative(path.resolve(config.root), path.resolve(assets));
  if (relation.startsWith("..") || path.isAbsolute(relation)) {
    try {
      total += await managedBytes(assets);
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  return total;
}
async function assertStorage(config, expandedBytes, { availableBytes } = {}) {
  const used = await managedUsage(config);
  // Space for extraction, a worst-case second asset copy, and runtime packages.
  const required = expandedBytes * 2 + (config.runtimeReserveBytes ?? 64 * 1024 ** 2);
  if (used + required > (config.maxManagedBytes ?? 4 * 1024 ** 3))
    throw new Error("Expanded release and retained assets exceed quota budget");
  if (availableBytes === undefined) {
    const disk = await fs.statfs(config.root);
    availableBytes = disk.bavail * disk.bsize;
  }
  if (availableBytes < required)
    throw new Error("Insufficient disk space for expanded release and runtime dependencies");
}
async function pruneReleases(config, { activeId }) {
  const base = path.join(config.root, "releases");
  const keep = new Set([activeId, "baseline"]);
  const floor = await readRollbackFloor(config);
  if (floor) {
    const directory = await fs.lstat(path.join(config.root, "releases", floor.releaseId));
    if (!directory.isDirectory() || directory.isSymbolicLink())
      throw new Error("Invalid retained R0 rollback floor");
    keep.add(floor.releaseId);
  }
  try {
    keep.add((await fs.readFile(path.join(config.root, "previous"), "utf8")).trim());
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  const candidates = [];
  for (const entry of await fs.readdir(base, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[a-f0-9]{40}-[1-9][0-9]*$/.test(entry.name)) continue;
    const dir = inside(base, path.join(base, entry.name));
    const real = await fs.realpath(dir);
    inside(base, real);
    if (real !== dir) throw new Error("Unexpected release link during retention");
    try {
      candidates.push({
        id: entry.name,
        dir,
        time: Date.parse(await fs.readFile(path.join(dir, ".successful"), "utf8")),
      });
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  candidates.sort((a, b) => b.time - a.time);
  for (const candidate of candidates.slice(0, 5)) keep.add(candidate.id);
  for (const candidate of candidates)
    if (!keep.has(candidate.id)) await fs.rm(candidate.dir, { recursive: true });
  // Hashed assets remain available for old tabs. A hard quota refuses new uploads
  // rather than removing unknown files or breaking the 30-day minimum.
}
module.exports = {
  install,
  commandFailure,
  inside,
  inspectRelease,
  activateRelease,
  rollbackRelease,
  managedBytes,
  pruneReleases,
  managedUsage,
  assertStorage,
};
