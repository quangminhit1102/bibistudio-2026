import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { resolve, relative, isAbsolute, extname } from "node:path";
import type { Pool, RowDataPacket } from "mysql2/promise";
import type { Clock } from "../config";
import { sqlDate } from "../auth/repository";
import { mediaHeader } from "../content/media-header";
import {
  HOME_HERO_BLOCK_ID,
  HOME_PAGE_KEY,
  HERO_BLOCK_TYPE,
  effectiveSlide,
  heroSettingsSchema,
  heroSlideInputSchema,
} from "./definitions";
import type { HeroImage, PublicHomepage, PublicHeroSlide, HeroSlideInput } from "./contracts";
import { heroDesignSchema } from "./design";

const iso = (value: string | null) => (value === null ? null : sqlDate(value).toISOString());
const keys = Object.keys(heroSlideInputSchema.shape) as (keyof HeroSlideInput)[];
const column = (key: string) => key.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase());
const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel !== "" && !isAbsolute(rel) && rel !== ".." && !rel.startsWith("../");
};
export function createHeroImageResolver({
  pool,
  publicImageRoot,
}: {
  pool: Pool;
  publicImageRoot: string;
}) {
  return async (ref: string): Promise<HeroImage | null> => {
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref)) {
      const [[row]] = await pool.execute<RowDataPacket[]>(
        "SELECT mime,width,height,size FROM media WHERE id=?",
        [ref],
      );
      if (
        !row ||
        !["image/png", "image/jpeg", "image/webp"].includes(row.mime) ||
        !Number.isInteger(Number(row.width)) ||
        !Number.isInteger(Number(row.height)) ||
        row.width < 1 ||
        row.height < 1 ||
        row.width * row.height > 16000000 ||
        row.size < 1 ||
        row.size > 2097152
      )
        return null;
      return {
        url: "/api/media/" + ref,
        width: Number(row.width),
        height: Number(row.height),
        mime: row.mime,
      };
    }
    try {
      const decoded = decodeURIComponent(ref);
      if (
        !decoded.startsWith("/") ||
        decoded.startsWith("//") ||
        /[\\\s\p{C}\p{Z}?#]/u.test(decoded) ||
        decoded.split("/").some((p) => p === "." || p === "..")
      )
        return null;
      const root = await realpath(resolve(publicImageRoot)),
        path = await realpath(resolve(root, "." + decoded));
      if (!inside(root, path)) return null;
      const mime = (
        {
          ".png": "image/png",
          ".jpg": "image/jpeg",
          ".jpeg": "image/jpeg",
          ".webp": "image/webp",
        } as Record<string, string>
      )[extname(path).toLowerCase()];
      if (!mime) return null;
      const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size < 1 || stat.size > 2097152) return null;
        const header = mediaHeader(await file.readFile(), mime);
        return { url: ref, width: header.width, height: header.height, mime };
      } finally {
        await file.close();
      }
    } catch {
      return null;
    }
  };
}
export function createHomepagePublicService({
  pool,
  clock,
  resolveImage,
}: {
  pool: Pool;
  clock: Clock;
  resolveImage: (ref: string) => Promise<HeroImage | null>;
}) {
  return {
    async getHomepage(): Promise<PublicHomepage> {
      const now = clock.now(),
        generatedAt = now.toISOString();
      const [[block]] = await pool.execute<RowDataPacket[]>(
        "SELECT * FROM page_blocks WHERE id=? AND page_key=? AND block_type=? AND enabled=1",
        [HOME_HERO_BLOCK_ID, HOME_PAGE_KEY, HERO_BLOCK_TYPE],
      );
      if (!block) return { blocks: [], generatedAt };
      const [rows] = await pool.execute<RowDataPacket[]>(
        "SELECT * FROM hero_slides WHERE block_id=? ORDER BY position,id",
        [block.id],
      );
      const slides: PublicHeroSlide[] = [];
      for (const row of rows) {
        const lifecycle = {
          active: Boolean(row.active),
          archivedAt: iso(row.archived_at),
          publishAt: iso(row.publish_at),
          expireAt: iso(row.expire_at),
        };
        if (!effectiveSlide(lifecycle, now)) continue;
        const desktop = await resolveImage(row.image_desktop);
        if (!desktop) continue;
        const values = Object.fromEntries(
          keys.map((key) => [key, row[column(key)]]),
        ) as unknown as HeroSlideInput;
        slides.push({
          ...values,
          design: heroDesignSchema
            .nullable()
            .parse(typeof row.design === "string" ? JSON.parse(row.design) : (row.design ?? null)),
          ...lifecycle,
          id: row.id,
          position: Number(row.position),
          revision: Number(row.revision),
          focalX: Number(row.focal_x),
          focalY: Number(row.focal_y),
          createdAt: iso(row.created_at)!,
          updatedAt: iso(row.updated_at)!,
          desktop,
          tablet: row.image_tablet ? await resolveImage(row.image_tablet) : null,
          mobile: row.image_mobile ? await resolveImage(row.image_mobile) : null,
        });
      }
      if (!slides.length) return { blocks: [], generatedAt };
      const settings = heroSettingsSchema.parse(
        typeof block.settings === "string" ? JSON.parse(block.settings) : block.settings,
      );
      return {
        generatedAt,
        blocks: [
          {
            id: block.id,
            pageKey: block.page_key,
            blockType: HERO_BLOCK_TYPE,
            position: Number(block.position),
            enabled: true,
            settings:
              block.custom_layout_revision !== null &&
              Number(block.custom_layout_revision) === Number(block.revision) &&
              settings.layout === "fullwidth"
                ? { ...settings, layout: "custom" as const }
                : settings,
            revision: Number(block.revision),
            createdAt: iso(block.created_at)!,
            updatedAt: iso(block.updated_at)!,
            slides,
          },
        ],
      };
    },
  };
}
