import type { Pool, PoolConnection, RowDataPacket, ResultSetHeader } from "mysql2/promise";
import { englishSourceSha, validateEnglishContent, type EnglishContentData } from "./english-data";

export interface EnglishBackfillCounts {
  applied: number;
  alreadyFilled: number;
  skippedForDrift: number;
  driftSlugs: string[];
  notFound: number;
  notFoundSlugs: string[];
}
export type EnglishBackfillReport = Record<
  "products" | "posts" | "categories",
  EnglishBackfillCounts
>;

const mappings = {
  products: {
    kind: "product",
    table: "products",
    source: [
      "name",
      "description",
      "short_description",
      "material_vi",
      "format_vi",
      "image_alt_vi",
      "seo_title",
      "seo_description",
    ],
    fields: {
      nameEn: "name_en",
      shortDescriptionEn: "short_description_en",
      descriptionEn: "description_en",
      materialEn: "material_en",
      formatEn: "format_en",
      imageAltEn: "image_alt_en",
      seoTitleEn: "seo_title_en",
      seoDescriptionEn: "seo_description_en",
    },
  },
  posts: {
    kind: "post",
    table: "posts",
    source: ["title", "excerpt", "content", "seo_title", "seo_description"],
    fields: {
      titleEn: "title_en",
      excerptEn: "excerpt_en",
      contentEn: "content_en",
      seoTitleEn: "seo_title_en",
      seoDescriptionEn: "seo_description_en",
    },
  },
  categories: {
    kind: "category",
    table: "content_categories",
    source: ["name"],
    fields: { nameEn: "name_en" },
  },
} as const;
const emptyCounts = (): EnglishBackfillCounts => ({
  applied: 0,
  alreadyFilled: 0,
  skippedForDrift: 0,
  driftSlugs: [],
  notFound: 0,
  notFoundSlugs: [],
});

export async function backfillEnglishContent(
  connection: PoolConnection,
  data: EnglishContentData,
): Promise<number> {
  return Object.values(await backfillEnglishContentWithReport(connection, data)).reduce(
    (n, count) => n + count.applied,
    0,
  );
}

/** The caller owns the transaction; locks and all fill writes share that connection. */
export async function backfillEnglishContentWithReport(
  connection: PoolConnection,
  data: EnglishContentData,
): Promise<EnglishBackfillReport> {
  return fillEnglishContent(connection, data, false);
}

export async function previewEnglishContent(
  pool: Pool,
  data: EnglishContentData,
): Promise<EnglishBackfillReport> {
  const payload = validateEnglishContent(structuredClone(data));
  const connection = await pool.getConnection();
  try {
    await connection.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await connection.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
    const [rows] = await connection.query<RowDataPacket[]>(
      "SELECT TABLE_NAME,COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('products','posts','content_categories')",
    );
    const columns = new Set(rows.map((row) => `${row.TABLE_NAME}.${row.COLUMN_NAME}`));
    return await fillEnglishContent(connection, payload, true, columns);
  } finally {
    try {
      await connection.rollback();
    } finally {
      connection.release();
    }
  }
}

async function fillEnglishContent(
  connection: PoolConnection,
  data: EnglishContentData,
  dryRun: boolean,
  availableColumns?: Set<string>,
): Promise<EnglishBackfillReport> {
  const payload = validateEnglishContent(structuredClone(data));
  const report = { products: emptyCounts(), posts: emptyCounts(), categories: emptyCounts() };
  for (const group of ["products", "posts", "categories"] as const) {
    const mapping = mappings[group];
    const count = report[group];
    for (const record of [...payload[group]].sort((a, b) =>
      a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0,
    )) {
      const columns = ["id", "slug", "revision", ...mapping.source];
      const englishColumns = Object.values(mapping.fields).map((column) => {
        if (!availableColumns || availableColumns.has(`${mapping.table}.${column}`))
          return `\`${column}\``;
        if (group === "products")
          throw new Error("English preview requires product migrations through 005");
        return `NULL AS \`${column}\``;
      });
      const [rows] = await connection.execute<RowDataPacket[]>(
        `SELECT ${[...columns.map((c) => `\`${c}\``), ...englishColumns].join(",")} FROM \`${mapping.table}\` WHERE slug=?${dryRun ? "" : " FOR UPDATE"}`,
        [record.slug],
      );
      const row = rows[0];
      if (!row || row.slug !== record.slug) {
        count.notFound++;
        count.notFoundSlugs.push(record.slug);
        continue;
      }
      const values = record.fields as unknown as Record<string, string>;
      const pending = Object.entries(mapping.fields).filter(
        ([key, column]) => values[key] !== "" && (row[column] === null || row[column] === ""),
      );
      if (!pending.length) {
        count.alreadyFilled++;
        continue;
      }
      if (
        englishSourceSha(
          mapping.kind,
          mapping.source.map((c) => String(row[c] ?? "")),
        ) !== record.sourceSha256
      ) {
        count.skippedForDrift++;
        count.driftSlugs.push(record.slug);
        continue;
      }
      if (dryRun) {
        count.applied++;
        continue;
      }
      const empty = (column: string) => `(\`${column}\` IS NULL OR OCTET_LENGTH(\`${column}\`)=0)`;
      const [result] = await connection.execute<ResultSetHeader>(
        `UPDATE \`${mapping.table}\` SET ${pending.map(([, column]) => `\`${column}\`=IF(${empty(column)},?,\`${column}\`)`).join(",")},revision=revision+1,updated_at=UTC_TIMESTAMP(3) WHERE id=? AND revision=? AND (${pending.map(([, column]) => empty(column)).join(" OR ")})`,
        [...pending.map(([key]) => values[key]), row.id, row.revision],
      );
      if (result.affectedRows !== 1) throw new Error("English content changed during backfill");
      count.applied++;
    }
  }
  return report;
}
