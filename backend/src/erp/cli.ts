import { constants, createReadStream } from "node:fs";
import { lstat, mkdir, open, readFile, realpath } from "node:fs/promises";
import { extname, isAbsolute, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import type { RowDataPacket } from "mysql2/promise";
import { createAuthService, type AuthPrincipal } from "../auth/service";
import { readAuthConfig, readDbConfig, systemClock, type DbConfig } from "../config";
import { readPrivateEnvironment } from "../db/private-env";
import { createDbPool } from "../db/pool";
import type { BusinessId, EngineContext } from "./contracts";
import { formatDecimal, parseDecimal, SUBTOTAL } from "./decimal";
import { withErpWrite } from "./transaction";
import { previewOperationRetention } from "./operations";
import { previewStagingRetention } from "./import/staging";
import { REIMPORT_REVIEW } from "./import/reimport";
import { ApiError } from "../http/errors";
import { indexWorkbook, preflightWorkbook, SOURCE_SHEETS } from "./import/preflight";
import { readWorkbook } from "./import/workbook";
import { reconcileBatch } from "./import/reconcile";
import { publishBatch } from "./import/publish";
import { rebuildErp } from "./rebuild";
import type { IdentityManifest, Workbook } from "./import/contracts";

type Dependencies = {
  ctx: (EngineContext & { dbConfig?: DbConfig }) | null;
  actor: AuthPrincipal | null;
  outputDirectory: string;
};
const allowed: Record<string, string[]> = {
  preview: ["file"],
  reconcile: ["target", "batch", "manifest", "session-file"],
  publish: [
    "target",
    "batch",
    "operation-key",
    "mapping-version",
    "backup-receipt",
    "reconcile-receipt",
    "approval",
    "session-file",
  ],
  rebuild: ["target", "session-file"],
  cleanup: ["target", "dry-run", "session-file"],
};
const invalid = () => new Error("ERP_OPERATOR_REJECTED");
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const hash = /^[0-9a-f]{64}$/;
function argumentsFor(args: string[]) {
  const [command, ...rest] = args,
    options: Record<string, string> = {};
  if (!Object.hasOwn(allowed, command ?? "")) throw invalid();
  for (let i = 0; i < rest.length; i++) {
    const key = rest[i].startsWith("--") ? rest[i].slice(2) : "";
    if (!allowed[command].includes(key) || Object.hasOwn(options, key)) throw invalid();
    if (key === "dry-run") options[key] = "true";
    else {
      const value = rest[++i];
      if (!value || value.startsWith("--")) throw invalid();
      options[key] = value;
    }
  }
  if (command !== "preview" && options.target !== "isolated") throw invalid();
  if (command === "cleanup" && options["dry-run"] !== "true") throw invalid();
  return { command, options };
}
async function privateFile(file: string) {
  if (!isAbsolute(file) || (await realpath(file)) !== resolve(file)) throw invalid();
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    if (
      !info.isFile() ||
      info.uid !== process.getuid?.() ||
      (info.mode & 0o777) !== 0o600 ||
      info.size > 1048576
    )
      throw invalid();
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}
export async function readOperatorSession(file: string) {
  const value = (await privateFile(file)).trim();
  if (!value || value.length > 16384 || /\s/.test(value)) throw invalid();
  return value;
}
export async function authenticateOperator(
  file: string,
  auth: Pick<ReturnType<typeof createAuthService>, "authenticate">,
) {
  return auth.authenticate(await readOperatorSession(file));
}
async function privateJson(file: string): Promise<Record<string, unknown>> {
  const value: unknown = JSON.parse(await privateFile(file));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}
async function receiptDirectory(directory: string) {
  const root = resolve(".superpowers"),
    target = resolve(directory);
  if (!isAbsolute(directory) || !target.startsWith(root + sep)) throw invalid();
  for (const path of [
    root,
    ...target
      .slice(root.length + 1)
      .split(sep)
      .map((_, i, a) => resolve(root, ...a.slice(0, i + 1))),
  ]) {
    await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    const info = await lstat(path);
    if (
      !info.isDirectory() ||
      info.isSymbolicLink() ||
      info.uid !== process.getuid?.() ||
      info.mode & 0o022 ||
      (await realpath(path)) !== path
    )
      throw invalid();
  }
  if (((await lstat(target)).mode & 0o077) !== 0) throw invalid();
  return target;
}
async function reserveReceipt(directory: string) {
  const path = resolve(await receiptDirectory(directory), randomUUID() + ".json"),
    file = await open(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
  try {
    await file.chmod(0o600);
    return { path, file };
  } catch (error) {
    await file.close();
    throw error;
  }
}
type ReceiptReservation = Awaited<ReturnType<typeof reserveReceipt>>;
async function writeReceipt({ path, file }: ReceiptReservation, receipt: Record<string, unknown>) {
  try {
    await file.writeFile(JSON.stringify({ version: 1, ...receipt }) + "\n");
    await file.sync();
  } finally {
    await file.close();
  }
  return path;
}
function isolated(database: DbConfig | undefined) {
  return (
    !!database &&
    ["127.0.0.1", "::1"].includes(database.host) &&
    !database.socketPath &&
    /^bibi_test_[a-zA-Z0-9_]+$/.test(database.database)
  );
}
function baseline(workbook: Workbook) {
  try {
    const index = indexWorkbook(workbook),
      sheet = SOURCE_SHEETS.orders,
      text = (row: number, column: number) =>
        String(index.at(sheet, row, column)?.value ?? "").trim(),
      number = (row: number, column: number, scale: 4 | 8) => {
        const c = index.at(sheet, row, column);
        if (!c || c.value === null || !c.value.trim() || ["e", "b"].includes(c.type))
          throw invalid();
        return parseDecimal(c.value, scale === 8 ? SUBTOTAL : { precision: 38, scale: 4 });
      };
    let customerSubtotal = 0n,
      productSubtotal = 0n,
      customerCells = 0,
      productKeys = 0,
      reportOnlyQty = 0n,
      reportOnlyAmount = 0n;
    const names = new Set<string>(),
      keys = new Set<string>();
    let customerEnd = 4;
    for (; text(customerEnd, 7) && text(customerEnd, 7) !== "Tổng cộng"; customerEnd++) {
      const row = customerEnd;
      if (names.has(text(row, 7))) throw invalid();
      names.add(text(row, 7));
      for (let column = 8; column <= 19; column++) {
        customerSubtotal += number(row, column, 8);
        customerCells++;
      }
    }
    for (const row of index.rows(sheet, customerEnd, 19).filter((r) => r < 35)) {
      if (text(row, 7) === "Tổng cộng") break;
      if (Array.from({ length: 13 }, (_, i) => text(row, i + 7)).some(Boolean)) throw invalid();
    }
    let productEnd = 36;
    for (; text(productEnd, 7); productEnd++) {
      const row = productEnd;
      const key = text(row, 7);
      if (keys.has(key)) throw invalid();
      keys.add(key);
      const qty = number(row, 9, 4),
        amount = number(row, 10, 8);
      productSubtotal += amount;
      productKeys++;
      if (["a11", "8938565196437"].includes(key)) {
        reportOnlyQty += qty;
        reportOnlyAmount += amount;
      }
    }
    for (const row of index.rows(sheet, productEnd, 10))
      if ([7, 8, 9, 10].some((column) => !!text(row, column))) throw invalid();
    if (!customerCells || !productKeys) throw invalid();
    return {
      available: true,
      certified: false,
      customerCells,
      productKeys,
      customerSubtotal: formatDecimal(customerSubtotal, 8),
      productSubtotal: formatDecimal(productSubtotal, 8),
      reportOnlyQty: formatDecimal(reportOnlyQty, 4),
      reportOnlyAmount: formatDecimal(reportOnlyAmount, 8),
      evidence: "cached-C-D-only",
      endingOnly: true,
    };
  } catch {
    return { available: false, certified: false, evidence: "cached-baseline-unavailable" };
  }
}
export async function runErpCommand(
  args: string[],
  dependencies: Dependencies,
): Promise<{ exitCode: number; receiptPath: string | null }> {
  let reservation: ReceiptReservation;
  try {
    reservation = await reserveReceipt(dependencies.outputDirectory);
  } catch {
    return { exitCode: 1, receiptPath: null };
  }
  return executeCommand(args, dependencies, reservation);
}
async function executeCommand(
  args: string[],
  dependencies: Dependencies,
  reservation: ReceiptReservation,
): Promise<{ exitCode: number; receiptPath: string | null }> {
  let receipt: Record<string, unknown>,
    exitCode = 0;
  try {
    const { command, options } = argumentsFor(args),
      { ctx, actor } = dependencies;
    if (command === "preview") {
      if (!options.file || !isAbsolute(options.file)) throw invalid();
      const extension = extname(options.file);
      if (extension !== ".xlsm" && extension !== ".xlsx") throw invalid();
      const workbook = await readWorkbook(createReadStream(options.file), {
          extension,
          contentType:
            extension === ".xlsm"
              ? "application/vnd.ms-excel.sheet.macroEnabled.12"
              : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        }),
        preflight = preflightWorkbook(workbook),
        issueCounts: Record<string, number> = {};
      for (const issue of preflight.issues)
        issueCounts[issue.code] = (issueCounts[issue.code] ?? 0) + 1;
      exitCode = preflight.ok ? 0 : 2;
      receipt = {
        command,
        ok: preflight.ok,
        canonicalWrites: 0,
        sourceSha256: workbook.sha256,
        preflight: {
          ok: preflight.ok,
          skuCount: preflight.skuCount,
          issueCount: preflight.issues.length,
          issueCounts,
        },
        baseline: baseline(workbook),
        reconciliationCertified: false,
      };
    } else {
      if (!ctx || !actor || !isolated(ctx.dbConfig)) throw invalid();
      if (command === "cleanup") {
        const result = await withErpWrite(ctx, actor, "imports.commit", async (c) => {
          const now = ctx.clock.now(),
            operations = await previewOperationRetention(c, now, 500),
            staging = await previewStagingRetention(c, now, 500 - operations.candidates);
          return {
            dryRun: true,
            deletedRows: 0,
            destructiveRetentionDisabled: true,
            legalHoldAuthority: "not-configured",
            operations,
            staging,
          };
        });
        receipt = { command, ok: true, canonicalWrites: 0, result };
      } else if (command === "rebuild") {
        const result = await rebuildErp(ctx, actor, {
          chunkSize: 200,
          activate: false,
          cancelled: () => false,
        });
        exitCode = result.mismatches === 0 ? 0 : 2;
        receipt = { command, ok: result.mismatches === 0, result };
      } else {
        if (!uuid.test(options.batch ?? "")) throw invalid();
        const batchId = options.batch as BusinessId;
        if (command === "reconcile") {
          const manifest = (await privateJson(
              options.manifest ?? "",
            )) as unknown as IdentityManifest,
            r = await reconcileBatch(ctx, actor, { batchId, manifest });
          exitCode = r.ok ? 0 : 2;
          receipt = {
            command,
            ok: r.ok,
            result: {
              receiptHash: r.receiptHash,
              dataRevision: r.dataRevision,
              customerSubtotal: r.customerSubtotal,
              productSubtotal: r.productSubtotal,
              discrepancy: r.discrepancy,
              pendingCount: r.pending.length,
              priceDifferenceCount: r.priceDifferences?.length ?? 0,
              priceDifferences: r.priceDifferences ?? [],
              stockMismatchCount: r.stockMismatches.length,
              customerMonthCellsCompared: r.customerMonthCellsCompared,
              productKeysCompared: r.productKeysCompared,
              endingOnly: r.endingOnly,
            },
          };
        } else {
          const approval = await privateJson(options.approval ?? ""),
            backup = await privateJson(options["backup-receipt"] ?? ""),
            reconciliation = await privateJson(options["reconcile-receipt"] ?? "");
          const r = (reconciliation.result ?? reconciliation) as Record<string, unknown>,
            backupHash = backup.receiptHash,
            reconcileHash = r.receiptHash,
            expires = typeof approval.expiresAt === "string" ? Date.parse(approval.expiresAt) : NaN;
          if (
            !Number.isFinite(expires) ||
            expires <= +ctx.clock.now() ||
            approval.action !== "publish" ||
            approval.approvedBy !== actor.principal.id ||
            approval.batchId !== batchId ||
            approval.mappingVersion !== options["mapping-version"] ||
            !hash.test(String(backupHash)) ||
            !hash.test(String(reconcileHash)) ||
            approval.backupReceiptHash !== backupHash ||
            approval.reconcileReceiptHash !== reconcileHash ||
            !hash.test(String(approval.sourceSha256)) ||
            !options["operation-key"] ||
            !options["mapping-version"]
          )
            throw invalid();
          await withErpWrite(ctx, actor, "imports.commit", async (c) => {
            const [rows] = await c.execute<RowDataPacket[]>(
              "SELECT file_sha256,mapping_version FROM import_batches WHERE file_version_id=? AND owner_id=?",
              [batchId, actor.principal.id],
            );
            if (
              rows.length !== 1 ||
              rows[0].file_sha256 !== approval.sourceSha256 ||
              rows[0].mapping_version !== approval.mappingVersion
            )
              throw invalid();
          });
          if (expires <= +ctx.clock.now()) throw invalid();
          const result = await publishBatch(ctx, actor, {
            batchId,
            operationKey: options["operation-key"],
            expectedMappingVersion: options["mapping-version"],
            backupReceiptHash: String(backupHash),
            reconcileReceiptHash: String(reconcileHash),
          });
          receipt = { command, ok: true, result };
        }
      }
    }
  } catch (error) {
    exitCode = 1;
    receipt =
      error instanceof ApiError && error.code === REIMPORT_REVIEW
        ? { ok: false, error: { code: error.code, review: error.details } }
        : { ok: false, error: { code: "ERP_OPERATOR_REJECTED" } };
  }
  try {
    return { exitCode, receiptPath: await writeReceipt(reservation, receipt) };
  } catch {
    return { exitCode: 1, receiptPath: null };
  }
}
async function main() {
  const args = process.argv.slice(2),
    outputDirectory = resolve(".superpowers/erp-p1/operator-receipts");
  let result: { exitCode: number; receiptPath: string | null } | undefined,
    reservation: ReceiptReservation | undefined;
  try {
    reservation = await reserveReceipt(outputDirectory);
    const { command, options } = argumentsFor(args);
    if (command === "preview")
      result = await executeCommand(args, { ctx: null, actor: null, outputDirectory }, reservation);
    else {
      if (process.env.NODE_ENV === "production") throw invalid();
      const env = readPrivateEnvironment(process.env.BIBI_PRIVATE_ENV_FILE),
        dbConfig = readDbConfig(env);
      if (env.NODE_ENV === "production" || !isolated(dbConfig)) throw invalid();
      await readOperatorSession(options["session-file"] ?? "");
      const pool = createDbPool({ ...dbConfig, connectionLimit: 1 });
      try {
        const actor = await authenticateOperator(
          options["session-file"],
          createAuthService({ pool, clock: systemClock, config: readAuthConfig(env) }),
        );
        result = await executeCommand(
          args,
          {
            ctx: {
              pool,
              clock: systemClock,
              dbConfig,
              contentCapability: {
                requiredMin: 9,
                compatibleMax: 9,
                migrateTarget: 9,
                erpWrites: true,
              },
            },
            actor,
            outputDirectory,
          },
          reservation,
        );
      } finally {
        await pool.end();
      }
    }
  } catch {
    result ??= reservation
      ? await executeCommand([], { ctx: null, actor: null, outputDirectory }, reservation)
      : { exitCode: 1, receiptPath: null };
  }
  result ??= { exitCode: 1, receiptPath: null };
  console.log(
    JSON.stringify({
      ...result,
      ...(result.receiptPath
        ? JSON.parse(await readFile(result.receiptPath, "utf8"), (key, value) =>
            key === "priceDifferences" ? undefined : value,
          )
        : { ok: false }),
    }),
  );
  process.exitCode = result.exitCode;
}
if (require.main === module)
  void main().catch(() => {
    console.error(JSON.stringify({ ok: false, error: { code: "ERP_OPERATOR_REJECTED" } }));
    process.exitCode = 1;
  });
