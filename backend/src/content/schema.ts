import { createHash } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { ApiError } from "../http/errors";
import {
  readContentCapability,
  validateContentCapability,
  type ContentCapability,
} from "./capability";

type Connection = Pool | PoolConnection;
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

export const ERP_009_SHA256 = "2803eb9d00557ed1d6900c0f8c0128968c83661d76f0567ee38ef8d2f1d56061";
export const ERP_009_STEPS: { target: string; create: boolean; verifyFromVersion?: number }[] = [
  ...[
    "sales_items",
    "erp_jobs",
    "erp_operations",
    "erp_sequences",
    "erp_master_versions",
    "price_cells",
    "customer_prices",
    "customer_price_versions",
    "sales_orders",
    "sales_order_versions",
    "erp_report_keys",
    "sales_line_versions",
    "stock_receipts",
    "receipt_versions",
    "receipt_line_versions",
    "stock_adjustments",
    "adjustment_versions",
    "adjustment_line_versions",
    "import_batches",
    "import_rows",
    "legacy_mappings",
    "reconciliation_runs",
    "reconciliation_exceptions",
    "erp_backup_receipts",
    "erp_publications",
    "erp_publication_entities",
    "erp_order_current",
    "erp_receipt_current",
    "erp_aggregate_generations",
    "erp_aggregate_control",
    "erp_stock_balances",
    "erp_customer_month",
    "erp_product_month",
    "erp_rebuild_runs",
    "erp_rebuild_rows",
    "export_order_refs",
    "erp_job_control",
  ].map((target) => ({ target, create: true })),
  { target: "customers", create: false, verifyFromVersion: 4 },
  { target: "customers", create: false },
  { target: "customers", create: false },
  { target: "products", create: false, verifyFromVersion: 5 },
  { target: "sales_orders", create: false },
  { target: "stock_receipts", create: false },
  { target: "stock_adjustments", create: false },
  { target: "erp_operations", create: false },
  { target: "stock_movements", create: false, verifyFromVersion: 4 },
  { target: "sale_movement_allocations", create: true },
  { target: "receipt_movement_allocations", create: true },
  { target: "adjustment_movement_allocations", create: true },
  { target: "erp_aggregate_generations", create: false },
  { target: "erp_aggregate_control", create: false },
  { target: "erp_job_control", create: false },
];

const allTables = [
  "product_categories",
  "content_categories",
  "posts",
  "products",
  "customers",
  "media",
  "product_types",
  "stock_movements",
  "page_blocks",
  "hero_slides",
  ...ERP_009_STEPS.filter((step) => step.create).map((step) => step.target),
] as const;

export interface ContentSchemaStatus {
  version: number;
  installedVersion: number;
  supportedVersion: 9;
  state: "empty" | "complete" | "dirty" | "incompatible";
  migrationChecksums: Record<string, string>;
}

interface MigrationStep {
  sql: string;
  target: string;
  create: boolean;
  verifyFromVersion?: number;
}

export interface MigrationAsset {
  version: number;
  name: string;
  checksum: string;
  steps: MigrationStep[];
  /** Tables this version finalizes: the newest version that alters a table owns its hash. */
  verifyTargets: string[];
}

const packagedDirectory = resolve(__dirname, "../../content-migrations");
let packagedAssets: { key: string; value: Promise<MigrationAsset[]> } | undefined;

async function assets(directory: string): Promise<MigrationAsset[]> {
  let capability: ContentCapability | undefined;
  try {
    capability = await readContentCapability(join(directory, ".."));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (capability) await lstat(join(directory, "009_erp_foundation.sql"));
  if (resolve(directory) !== packagedDirectory) return readAssets(directory);
  const info = await lstat(directory, { bigint: true });
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new Error("Invalid content migration directory");
  const names = (await readdir(directory)).sort();
  const files = await Promise.all(
    names.map(async (name) => {
      const entry = await lstat(join(directory, name), { bigint: true });
      if (!entry.isFile() || entry.isSymbolicLink()) throw new Error("Invalid content DDL asset");
      return [name, ...[entry.ino, entry.size, entry.mtimeMs, entry.ctimeNs].map(String)];
    }),
  );
  const key = JSON.stringify([
    [info.ino, info.size, info.mtimeMs, info.ctimeNs].map(String),
    files,
  ]);
  const cached =
    packagedAssets?.key === key ? packagedAssets : { key, value: readAssets(directory) };
  packagedAssets = cached;
  try {
    return await cached.value;
  } catch (error) {
    if (packagedAssets === cached) packagedAssets = undefined;
    throw error;
  }
}

export { assets as readContentMigrationAssets };

async function readAssets(directory: string): Promise<MigrationAsset[]> {
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new Error("Invalid content migration directory");
  const names = (await readdir(directory)).sort();
  const legacyNames =
    "001_content.sql,002_content_v9.sql,003_content_catalogue.sql,004_customers_inventory.sql,005_product_seo_en.sql,006_blog_en.sql,007_homepage_hero.sql,008_hero_design.sql";
  if (names.join() !== legacyNames && names.join() !== `${legacyNames},009_erp_foundation.sql`)
    throw new Error("Unknown content migration assets");
  const files = await Promise.all(
    names.map(async (name) => {
      const file = join(directory, name);
      const entry = await lstat(file);
      if (!entry.isFile() || entry.isSymbolicLink()) throw new Error("Invalid content DDL asset");
      return { name, sql: await readFile(file, "utf8") };
    }),
  );
  const [first, second, third, fourth, fifth, sixth, seventh, eighth, ninth] = files;

  const firstStatements = first.sql
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  const tables = ["product_categories", "content_categories", "posts", "products", "customers"];
  if (firstStatements.length !== 5) throw new Error("Invalid content DDL assets");
  tables.forEach((t, i) => {
    if (!new RegExp(`^CREATE TABLE ${t} `).test(firstStatements[i]))
      throw new Error("Invalid content DDL assets");
  });

  const secondStatements = second.sql
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  if (secondStatements.length !== 3) throw new Error("Invalid content DDL assets");
  if (!/^ALTER TABLE products\s+ADD COLUMN /.test(secondStatements[0]))
    throw new Error("Invalid content DDL assets");
  if (!/^ALTER TABLE posts\s+ADD COLUMN /.test(secondStatements[1]))
    throw new Error("Invalid content DDL assets");
  if (!/^CREATE TABLE media /.test(secondStatements[2]))
    throw new Error("Invalid content DDL assets");

  const thirdStatements = third.sql
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  if (thirdStatements.length !== 3) throw new Error("Invalid content DDL assets");
  if (!/^CREATE TABLE product_types /.test(thirdStatements[0]))
    throw new Error("Invalid content DDL assets");
  if (!/^ALTER TABLE product_categories\s+ADD COLUMN /.test(thirdStatements[1]))
    throw new Error("Invalid content DDL assets");
  if (!/^ALTER TABLE products\s+ADD COLUMN /.test(thirdStatements[2]))
    throw new Error("Invalid content DDL assets");

  const fourthStatements = fourth.sql
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  if (fourthStatements.length !== 2) throw new Error("Invalid content DDL assets");
  if (!/^ALTER TABLE customers\s+ADD COLUMN /.test(fourthStatements[0]))
    throw new Error("Invalid content DDL assets");
  if (!/^CREATE TABLE stock_movements /.test(fourthStatements[1]))
    throw new Error("Invalid content DDL assets");

  const fifthStatements = fifth.sql
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  if (
    fifthStatements.length !== 1 ||
    !/^ALTER TABLE products\s+ADD COLUMN /.test(fifthStatements[0])
  )
    throw new Error("Invalid content DDL assets");

  const sixthStatements = sixth.sql
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  if (
    sixthStatements.length !== 2 ||
    !/^ALTER TABLE posts\s+ADD COLUMN /.test(sixthStatements[0]) ||
    !/^ALTER TABLE content_categories\s+ADD COLUMN /.test(sixthStatements[1])
  )
    throw new Error("Invalid content DDL assets");

  const seventhStatements = seventh.sql
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  if (
    seventhStatements.length !== 2 ||
    !/^CREATE TABLE page_blocks /.test(seventhStatements[0]) ||
    !/^CREATE TABLE hero_slides /.test(seventhStatements[1])
  )
    throw new Error("Invalid content DDL assets");

  const eighthStatements = eighth.sql
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  if (
    eighthStatements.length !== 2 ||
    eighthStatements[0] !== "ALTER TABLE hero_slides ADD COLUMN design JSON NULL" ||
    eighthStatements[1] !==
      "ALTER TABLE page_blocks ADD COLUMN custom_layout_revision INT UNSIGNED NULL"
  )
    throw new Error("Invalid designer DDL assets");
  const registered: MigrationAsset[] = [
    {
      version: 1,
      name: first.name,
      checksum: digest(first.sql),
      steps: tables.map((t, i) => ({ sql: firstStatements[i], target: t, create: true })),
      verifyTargets: [],
    },
    {
      version: 2,
      name: second.name,
      checksum: digest(second.sql),
      steps: [
        { sql: secondStatements[0], target: "products", create: false },
        { sql: secondStatements[1], target: "posts", create: false },
        { sql: secondStatements[2], target: "media", create: true },
      ],
      verifyTargets: ["media"],
    },
    {
      version: 3,
      name: third.name,
      checksum: digest(third.sql),
      steps: [
        { sql: thirdStatements[0], target: "product_types", create: true },
        { sql: thirdStatements[1], target: "product_categories", create: false },
        { sql: thirdStatements[2], target: "products", create: false },
      ],
      verifyTargets: ["product_types", "product_categories"],
    },
    {
      version: 4,
      name: fourth.name,
      checksum: digest(fourth.sql),
      steps: [
        { sql: fourthStatements[0], target: "customers", create: false },
        { sql: fourthStatements[1], target: "stock_movements", create: true },
      ],
      verifyTargets: ["customers", "stock_movements"],
    },
    {
      version: 5,
      name: fifth.name,
      checksum: digest(fifth.sql),
      steps: [{ sql: fifthStatements[0], target: "products", create: false, verifyFromVersion: 3 }],
      verifyTargets: ["products"],
    },
    {
      version: 6,
      name: sixth.name,
      checksum: digest(sixth.sql),
      steps: [
        { sql: sixthStatements[0], target: "posts", create: false, verifyFromVersion: 2 },
        {
          sql: sixthStatements[1],
          target: "content_categories",
          create: false,
          verifyFromVersion: 1,
        },
      ],
      verifyTargets: ["posts", "content_categories"],
    },
    {
      version: 7,
      name: seventh.name,
      checksum: digest(seventh.sql),
      steps: [
        { sql: seventhStatements[0], target: "page_blocks", create: true },
        { sql: seventhStatements[1], target: "hero_slides", create: true },
      ],
      verifyTargets: [],
    },
    {
      version: 8,
      name: eighth.name,
      checksum: digest(eighth.sql),
      steps: [
        { sql: eighthStatements[0], target: "hero_slides", create: false, verifyFromVersion: 7 },
        { sql: eighthStatements[1], target: "page_blocks", create: false, verifyFromVersion: 7 },
      ],
      verifyTargets: ["page_blocks", "hero_slides"],
    },
  ];
  if (ninth) {
    if (digest(ninth.sql) !== ERP_009_SHA256) throw new Error("Frozen ERP009 checksum mismatch");
    const statements = ninth.sql
      .split(";")
      .map((sql) => sql.trim())
      .filter(Boolean);
    if (statements.length !== ERP_009_STEPS.length) throw new Error("Invalid ERP009 step count");
    const steps = statements.map((sql, index) => {
      const step = ERP_009_STEPS[index];
      const match = /^(CREATE TABLE|ALTER TABLE|UPDATE|INSERT INTO)\s+([a-z_]+)(?=\s|\()/.exec(sql);
      if (!match || match[2] !== step.target || (match[1] === "CREATE TABLE") !== step.create)
        throw new Error("Invalid ERP009 step descriptor");
      return { ...step, sql };
    });
    registered.push({
      version: 9,
      name: ninth.name,
      checksum: ERP_009_SHA256,
      steps,
      verifyTargets: [...new Set(steps.map((step) => step.target))],
    });
  }
  return registered;
}

async function existingTables(c: Connection): Promise<Set<string>> {
  const [rows] = await c.query<RowDataPacket[]>(
    "SELECT TABLE_NAME AS name FROM information_schema.tables WHERE table_schema=DATABASE()",
  );
  return new Set(rows.map((row) => String(row.name)));
}

async function fingerprint(
  c: Connection,
  target: string,
  tables: Set<string>,
): Promise<string | null> {
  if (!tables.has(target)) return null;
  const [[ddl]] = await c.query<RowDataPacket[]>(`SHOW CREATE TABLE \`${target}\``);
  return digest(
    String(ddl["Create Table"]).replace(/(\n\) ENGINE=\w+) AUTO_INCREMENT=\d+(?=\s|$)/, "$1"),
  );
}

async function history(c: Connection, tables: Set<string>): Promise<RowDataPacket[]> {
  return tables.has("content_schema_migrations")
    ? (
        await c.query<RowDataPacket[]>("SELECT * FROM content_schema_migrations ORDER BY version")
      )[0]
    : [];
}

class SchemaMismatch extends Error {}

async function verify(
  c: Connection,
  row: RowDataPacket,
  asset: MigrationAsset,
  tables: Set<string>,
) {
  const hashes: Record<string, string> =
    typeof row.ddl_hashes === "string" ? JSON.parse(row.ddl_hashes) : row.ddl_hashes;
  if (!hashes || typeof hashes !== "object" || Array.isArray(hashes))
    throw new SchemaMismatch("Dirty content DDL evidence");
  if (
    !Number.isInteger(row.completed_steps) ||
    row.completed_steps < 0 ||
    row.completed_steps > asset.steps.length
  )
    throw new SchemaMismatch("Dirty content step count");
  for (const target of asset.verifyTargets) {
    if (!hashes[target] || (await fingerprint(c, target, tables)) !== hashes[target])
      throw new SchemaMismatch("Dirty content DDL drift");
  }
}

function validateRegistry(list: readonly MigrationAsset[]) {
  if (
    ![8, 9].includes(list.length) ||
    list.some((asset, index) => asset.version !== index + 1 || !asset.steps.length)
  )
    throw new Error("Invalid content migration registry");
}

async function verifyErpSeeds(
  c: Connection,
  asset: MigrationAsset,
  row: { state: string; completed_steps: number },
) {
  if (asset.version !== 9 || asset.checksum !== ERP_009_SHA256) return;
  const recorded = (target: string) =>
    row.completed_steps >
    asset.steps.findIndex((step) => step.sql.startsWith(`INSERT INTO ${target}(`));
  const dirty = row.state === "dirty";
  if (recorded("erp_aggregate_generations")) {
    const [generations] = await c.query<RowDataPacket[]>(
      dirty
        ? "SELECT id,(id=1 AND public_id='00000000-0000-4000-8000-000000000001' AND state=1 AND base_data_revision=0 AND certified_data_revision=0 AND activated_at=created_at) valid_seed FROM erp_aggregate_generations"
        : "SELECT id FROM erp_aggregate_generations LIMIT 1",
    );
    if (generations.length !== 1 || (dirty && String(generations[0].valid_seed) !== "1"))
      throw new SchemaMismatch("Missing or drifted ERP seed generation");
  }
  if (recorded("erp_aggregate_control")) {
    const [control] = await c.query<RowDataPacket[]>(
      dirty
        ? "SELECT id FROM erp_aggregate_control WHERE id=1 AND active_generation_id=1 AND data_revision=0 AND publication_id IS NULL AND maintenance_job_id IS NULL"
        : "SELECT c.id FROM erp_aggregate_control c JOIN erp_aggregate_generations g ON g.id=c.active_generation_id WHERE c.id=1 AND g.state=1",
    );
    if (control.length !== 1)
      throw new SchemaMismatch("Missing or drifted ERP control seed or active generation");
  }
  if (recorded("erp_job_control")) {
    const [control] = await c.query<RowDataPacket[]>(
      dirty
        ? "SELECT id FROM erp_job_control WHERE id=1 AND revision=0 AND import_job_id IS NULL AND export_job_id IS NULL"
        : "SELECT id FROM erp_job_control WHERE id=1",
    );
    if (control.length !== 1) throw new SchemaMismatch("Missing or drifted ERP job control seed");
  }
}

async function validatePrefix(
  c: Connection,
  list: readonly MigrationAsset[],
  rows: RowDataPacket[],
  tables: Set<string>,
  resumeDirty = false,
  targetVersion = 9,
) {
  const owners = new Map<string, { asset: MigrationAsset; row: RowDataPacket }>();
  const created = new Set<string>();
  for (const [index, row] of rows.entries()) {
    const asset = list.find((entry) => entry.version === row.version);
    if (!asset)
      throw new SchemaMismatch(
        "Unknown newer content schema; packaged migrations cannot modify it",
      );
    if (asset.checksum !== row.checksum)
      throw new SchemaMismatch(`Content migration checksum mismatch: ${row.version}`);
    if (row.version !== index + 1) throw new SchemaMismatch("Dirty content migration prefix gap");
    if (
      !Number.isInteger(row.completed_steps) ||
      row.completed_steps < 0 ||
      row.completed_steps > asset.steps.length ||
      (row.state === "complete" && row.completed_steps !== asset.steps.length)
    )
      throw new SchemaMismatch("Dirty content step count");
    if (
      row.state !== "complete" &&
      !(
        resumeDirty &&
        row.state === "dirty" &&
        index === rows.length - 1 &&
        row.version <= targetVersion
      )
    )
      throw new SchemaMismatch(
        "Dirty content schema: inspect DDL and recover explicitly before migration",
      );
    for (const step of asset.steps.slice(0, row.completed_steps)) {
      owners.set(step.target, { asset, row });
      if (step.create) created.add(step.target);
    }
  }
  const createTargets = new Set(
    list.flatMap((asset) => asset.steps.filter((step) => step.create).map((step) => step.target)),
  );
  if (!rows.length) for (const table of allTables) createTargets.add(table);
  for (const target of createTargets)
    if (tables.has(target) && !created.has(target))
      throw new SchemaMismatch(
        rows.length
          ? "Unrecorded content DDL; manual inspection required"
          : "Untracked content DDL; inspect manually",
      );
  for (const asset of list) {
    const row = rows.find((entry) => entry.version === asset.version);
    if (!row) continue;
    const targets = [...owners]
      .filter(([, owner]) => owner.asset === asset)
      .map(([target]) => target);
    await verify(c, row, { ...asset, verifyTargets: targets }, tables);
    await verifyErpSeeds(c, asset, row as { state: string; completed_steps: number });
  }
}

export async function contentSchemaStatus(
  pool: Connection,
  directory: string,
): Promise<ContentSchemaStatus> {
  return verifyContentSchema(
    pool,
    await assets(directory),
    await readContentCapability(join(__dirname, "../..")),
  );
}

export async function verifyContentSchema(
  pool: Connection,
  list: readonly MigrationAsset[],
  capability: ContentCapability,
): Promise<ContentSchemaStatus> {
  validateContentCapability(capability);
  validateRegistry(list);
  const tables = await existingTables(pool);
  const rows = await history(pool, tables);
  const installedVersion = Math.max(0, ...rows.map((row) => Number(row.version)));
  const migrationChecksums: Record<string, string> = {};
  const result = (state: ContentSchemaStatus["state"]): ContentSchemaStatus => ({
    version: Math.max(8, installedVersion),
    installedVersion,
    supportedVersion: capability.compatibleMax,
    state,
    migrationChecksums,
  });
  for (const row of rows) {
    const asset = list.find((a) => a.version === row.version);
    if (asset) migrationChecksums[asset.name] = String(row.checksum);
  }
  if (!rows.length) {
    const targets = new Set([
      ...allTables,
      ...list.flatMap((asset) => asset.steps.map((step) => step.target)),
    ]);
    const untracked = [...targets].some((target) => tables.has(target));
    return result(untracked ? "dirty" : "empty");
  }
  for (const row of rows) {
    const asset = list.find((a) => a.version === row.version);
    if (!asset || asset.checksum !== row.checksum || row.version > capability.compatibleMax)
      return result("incompatible");
  }
  if (installedVersion < capability.requiredMin) return result("dirty");
  try {
    await validatePrefix(pool, list, rows, tables);
  } catch (error) {
    // A failed query is not evidence of drift. Malformed stored JSON is.
    if (!(error instanceof SchemaMismatch || error instanceof SyntaxError)) throw error;
    return result("dirty");
  }
  return result("complete");
}

export async function assertContentReady(connection: Connection): Promise<void> {
  try {
    const status = await contentSchemaStatus(
      connection,
      join(__dirname, "../../content-migrations"),
    );
    if (status.state === "complete") return;
  } catch {
    /* feature not yet migrated, never run DDL here */
  }
  throw new ApiError(503, "CONTENT_NOT_READY", "Dịch vụ nội dung chưa sẵn sàng");
}

export async function migrateContent(
  pool: Pool,
  directory: string,
  options: { resumeDirty?: boolean; targetVersion?: 8 | 9 } = {},
): Promise<void> {
  return migrateContentAssets(
    pool,
    await assets(directory),
    await readContentCapability(join(__dirname, "../..")),
    options,
  );
}

export async function assertErp009Preflight(c: Pool | PoolConnection) {
  const [[invalid]] = await c.query<RowDataPacket[]>(
    "SELECT COUNT(*) n FROM stock_movements sm LEFT JOIN products p ON p.id=sm.product_id LEFT JOIN users u ON u.id=sm.actor_id WHERE sm.product_id IS NOT NULL AND (p.id IS NULL OR (sm.actor_id IS NOT NULL AND u.id IS NULL) OR sm.source NOT IN ('manual','product_edit') OR sm.delta=0 OR sm.stock_after<>sm.stock_before+sm.delta)",
  );
  if (String(invalid.n) !== "0")
    throw new Error("ERP009 orphan or invalid legacy movement; reconcile explicitly");
  const [columns] = await c.query<RowDataPacket[]>(
    "SELECT COLLATION_NAME collation_name FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name IN ('users','customers','products') AND column_name='id'",
  );
  if (
    columns.length !== 3 ||
    columns.some((column) => column.collation_name !== "utf8mb4_unicode_ci")
  )
    throw new Error("ERP009 legacy FK collation requires explicit reconciliation");
}

export async function migrateContentAssets(
  pool: Pool,
  registered: readonly MigrationAsset[],
  capability: ContentCapability,
  options: { resumeDirty?: boolean; targetVersion?: 8 | 9 } = {},
): Promise<void> {
  validateContentCapability(capability);
  validateRegistry(registered);
  const target = options.targetVersion ?? capability.migrateTarget;
  if (
    ![8, 9].includes(target) ||
    target > capability.migrateTarget ||
    !registered.some((asset) => asset.version === target)
  )
    throw new Error("Unsupported content migration target");
  const list = registered.filter((asset) => asset.version <= target);
  const c = await pool.getConnection();
  let locked = false;
  try {
    const [[lock]] = await c.query<RowDataPacket[]>(
      "SELECT GET_LOCK(CONCAT('bibi-content-migrate:',LEFT(SHA2(DATABASE(),256),32)),10) acquired",
    );
    if (lock.acquired !== 1 && lock.acquired !== "1")
      throw new Error("Content migration lock unavailable");
    locked = true;
    const tables = await existingTables(c);
    const rows = await history(c, tables);
    await validatePrefix(c, registered, rows, tables, options.resumeDirty, target);
    await c.query(
      "CREATE TABLE IF NOT EXISTS content_schema_migrations (version INT UNSIGNED PRIMARY KEY,checksum CHAR(64) NOT NULL,state VARCHAR(20) NOT NULL,completed_steps INT UNSIGNED NOT NULL DEFAULT 0,ddl_hashes JSON NOT NULL,applied_at DATETIME(3) NULL) ENGINE=InnoDB",
    );
    tables.add("content_schema_migrations");
    for (const asset of list) {
      const previous = rows.find((r) => r.version === asset.version);
      if (previous?.state === "complete") continue;
      if (asset.version === 9 && asset.checksum === ERP_009_SHA256) {
        await assertErp009Preflight(c);
      }
      if (!previous)
        await c.execute(
          "INSERT INTO content_schema_migrations(version,checksum,state,ddl_hashes) VALUES(?,?,'dirty','{}')",
          [asset.version, asset.checksum],
        );
      const hashes: Record<string, string> = previous
        ? typeof previous.ddl_hashes === "string"
          ? JSON.parse(previous.ddl_hashes)
          : previous.ddl_hashes
        : {};
      for (let i = previous?.completed_steps ?? 0; i < asset.steps.length; i++) {
        const step = asset.steps[i];
        if (step.verifyFromVersion !== undefined) {
          const owner = list.find((a) => a.version === step.verifyFromVersion)!;
          const row = (await history(c, tables)).find((r) => r.version === owner.version);
          if (row?.state !== "complete" || row.completed_steps !== owner.steps.length)
            throw new Error("Dirty content schema; manual inspection required");
          await verify(c, row, { ...owner, verifyTargets: [step.target] }, tables);
        }
        if (step.create && tables.has(step.target))
          throw new Error("Unrecorded content DDL; manual inspection required");
        await c.query(step.sql);
        tables.add(step.target);
        hashes[step.target] = (await fingerprint(c, step.target, tables))!;
        await c.execute(
          "UPDATE content_schema_migrations SET completed_steps=?,ddl_hashes=? WHERE version=?",
          [i + 1, JSON.stringify(hashes), asset.version],
        );
      }
      await verifyErpSeeds(c, asset, { state: "dirty", completed_steps: asset.steps.length });
      await c.execute(
        "UPDATE content_schema_migrations SET state='complete',applied_at=UTC_TIMESTAMP(3) WHERE version=?",
        [asset.version],
      );
    }
    if (rows.some((r) => r.version > registered[registered.length - 1].version))
      throw new Error("Database is newer than packaged content migrations");
  } finally {
    try {
      if (locked)
        await c.query(
          "SELECT RELEASE_LOCK(CONCAT('bibi-content-migrate:',LEFT(SHA2(DATABASE(),256),32)))",
        );
    } finally {
      c.release();
    }
  }
}
