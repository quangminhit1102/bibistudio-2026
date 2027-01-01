import { installBusinessSettings } from "../erp/settings-schema";
import { resolve, dirname, basename } from "node:path";
import { readFile } from "node:fs/promises";
import { readDbConfig } from "../config";
import { readPrivateEnvironment } from "../db/private-env";
import { createDbPool } from "../db/pool";
import {
  readContentDeploymentStatus,
  migrateContentForDeployment,
  createContentBackup,
} from "./backup-proof";
import { readContentCapability } from "./capability";
import { profileEnvironment } from "../profile/cli";
import { seedContentWithReport, type ContentSeedData } from "./seed";
import { validateEnglishContent } from "./english-data";
import { previewEnglishContent } from "./english-backfill";
import homepageHero from "./homepage-hero.generated";
import { previewRichContent } from "./complexity-report";

async function main() {
  const [command, ...extra] = process.argv.slice(2);
  if (
    extra.length ||
    !["migrate", "status", "backup", "seed", "english-preview", "rich-content-preview"].includes(
      command,
    )
  )
    throw new Error("Invalid content command");
  const file = process.env.BIBI_PRIVATE_ENV_FILE;
  if (process.env.NODE_ENV === "production" && (!file || basename(dirname(file)) !== "private"))
    throw new Error("Fixed private environment required");
  const env = readPrivateEnvironment(file);
  env.NODE_ENV = process.env.NODE_ENV;
  const database = readDbConfig(env);
  const pool = createDbPool({ ...database, connectionLimit: 3 });
  const directory = resolve(__dirname, "../../content-migrations");
  try {
    const capability = await readContentCapability(resolve(directory, ".."));
    let contentBackup;
    if (command === "backup" || command === "migrate") {
      const before = await readContentDeploymentStatus(pool, directory);
      let options: Parameters<typeof createContentBackup>[0] | undefined;
      if (capability.erpWrites) {
        if (!file || basename(dirname(file)) !== "private")
          throw new Error("Private backup directory required");
        const flavor = env.DB_BACKUP_FLAVOR;
        if (flavor !== "mysql" && flavor !== "mariadb")
          throw new Error("Measured backup flavor required");
        const manifest = JSON.parse(
          await readFile(resolve(__dirname, "../../../manifest.json"), "utf8"),
        );
        options = {
          pool,
          database,
          verifyDatabase: env.DB_VERIFY_NAME ?? "",
          directory: resolve(dirname(file), "../backups"),
          assetDirectory: profileEnvironment(file, env).assetDirectory,
          releaseId: manifest.releaseId as string,
          flavor,
          dumpBin: env.DB_DUMP_BIN,
          clientBin: env.DB_CLIENT_BIN,
        };
      }
      if (command === "backup") {
        if (!options || before.state !== "complete" || before.installedVersion !== 9)
          throw new Error("Explicit ERP profile and schema9 required");
        const proof = await createContentBackup(options);
        await proof.persist();
        const { persist: _persist, prepareUpgrade: _prepareUpgrade, ...summary } = proof;
        console.log(JSON.stringify(summary));
        return;
      }
      contentBackup = (await migrateContentForDeployment(pool, directory, options)).contentBackup;
      if (capability.erpWrites) await installBusinessSettings(pool);
    }
    if (command === "rich-content-preview") {
      console.log(
        JSON.stringify({ ok: true, dryRun: true, richContent: await previewRichContent(pool) }),
      );
      return;
    }
    if (command === "seed" || command === "english-preview") {
      const english = validateEnglishContent(
        JSON.parse(
          await readFile(resolve(__dirname, "../../content-translations.en.json"), "utf8"),
        ),
      );
      if (command === "english-preview") {
        const englishReport = await previewEnglishContent(pool, english);
        console.log(JSON.stringify({ ok: true, dryRun: true, english: englishReport }));
        return;
      }
      const data = JSON.parse(
        await readFile(resolve(__dirname, "../../content-seed.json"), "utf8"),
      ) as ContentSeedData;
      const result = await seedContentWithReport(pool, { ...data, homepageHero }, english);
      console.log(JSON.stringify({ ok: true, ...result }));
      return;
    }
    const status = await readContentDeploymentStatus(pool, directory);
    console.log(
      JSON.stringify({
        ...status,
        capability,
        erpWrites: capability.erpWrites,
        ready: status.state === "complete" && status.installedVersion >= capability.requiredMin,
        contentBackup,
      }),
    );
    if (!["empty", "dirty", "complete"].includes(status.state)) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
if (require.main === module)
  void main().catch(() => {
    console.error(
      JSON.stringify({
        ok: false,
        error: "Content operation failed; inspect private config/schema",
      }),
    );
    process.exitCode = 1;
  });
