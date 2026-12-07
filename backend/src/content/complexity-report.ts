import type { Pool, RowDataPacket } from "mysql2/promise";
import {
  MAX_RICH_CONTENT_TAGS,
  MAX_RICH_CONTENT_DEPTH,
  richContentWithinLimits,
} from "../seo/rich-content-readiness";

export async function previewRichContent(pool: Pool) {
  const [columns] = await pool.query<RowDataPacket[]>("SHOW COLUMNS FROM posts LIKE 'content_en'");
  const report = {
    limits: { tags: MAX_RICH_CONTENT_TAGS, depth: MAX_RICH_CONTENT_DEPTH },
    scannedPosts: 0,
    overLimitPosts: 0,
    vi: 0,
    en: 0,
    posts: [] as { slug: string; locales: string[] }[],
  };
  let after = "";
  for (;;) {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id,slug,content${columns.length ? ",content_en" : ""} FROM posts WHERE id>? ORDER BY id LIMIT ?`,
      [after, 500],
    );
    for (const row of rows) {
      report.scannedPosts++;
      const locales: string[] = [];
      if (!richContentWithinLimits(String(row.content ?? ""))) {
        report.vi++;
        locales.push("vi");
      }
      if (!richContentWithinLimits(String(row.content_en ?? ""))) {
        report.en++;
        locales.push("en");
      }
      if (locales.length) {
        report.overLimitPosts++;
        report.posts.push({ slug: String(row.slug), locales });
      }
    }
    if (rows.length < 500) return report;
    const next = String(rows.at(-1)!.id);
    if (next === after) throw new Error("Content preview cursor did not advance");
    after = next;
  }
}
