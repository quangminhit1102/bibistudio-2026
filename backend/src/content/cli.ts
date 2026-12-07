import { resolve, dirname, basename } from "node:path";
import { readFile } from "node:fs/promises";
import { readDbConfig } from "../config";
import { readPrivateEnvironment } from "../db/private-env";
import { createDbPool } from "../db/pool";
import { migrateContent, contentSchemaStatus } from "./schema";
import { seedContentWithReport, type ContentSeedData } from "./seed";
import { validateEnglishContent } from "./english-data";
import { previewEnglishContent } from "./english-backfill";
import homepageHero from "./homepage-hero.generated";
import { previewRichContent } from "./complexity-report";

async function main() {
  const [command, ...extra] = process.argv.slice(2);
  if (
    extra.length ||
    !["migrate", "status", "seed", "english-preview", "rich-content-preview"].includes(command)
  )
    throw new Error("Invalid content command");
  const file = process.env.BIBI_PRIVATE_ENV_FILE;
  if (process.env.NODE_ENV === "production" && (!file || basename(dirname(file)) !== "private"))
    throw new Error("Fixed private environment required");
  const env = readPrivateEnvironment(file);
  const pool = createDbPool({ ...readDbConfig(env), connectionLimit: 2 });
  const directory = resolve(__dirname, "../../content-migrations");
  try {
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
    if (command === "migrate") await migrateContent(pool, directory);
    const status = await contentSchemaStatus(pool, directory);
    console.log(JSON.stringify(status));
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
