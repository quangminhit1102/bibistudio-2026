import { randomUUID } from "node:crypto";
import { z } from "zod/v4";
import { heroDesignSchema } from "./design";
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import type { Clock } from "../config";
import type { AuthPrincipal } from "../auth/service";
import { sqlDate } from "../auth/repository";
import { withRbacWrite, lockAuthorizedUsers } from "../authorization/transaction";
import { assertPermission, hasPermission } from "../authorization/permissions";
import type { PrincipalDto } from "../http/contracts";
import { writeAudit } from "../audit/repository";
import { resolveAccountLabels } from "../accounts/repository";
import { ApiError } from "../http/errors";
import defaultHero from "../content/homepage-hero.generated";
import { validateHomepageHero, type SeedHomepageHero } from "./default-hero";
import { validate } from "../http/validation";
import { assertContentReady } from "../content/schema";
import type { HeroSlideDto, HeroSlideInput, PageBlockDto, ListSlidesQuery } from "./contracts";
import {
  heroDefaults,
  heroSettingsSchema,
  heroSlideInputSchema,
  HOME_HERO_BLOCK_ID,
  HOME_PAGE_KEY,
  HERO_BLOCK_TYPE,
} from "./definitions";
import {
  lockSlideOrder,
  orderedSlideIds,
  persistSlideOrder,
  reorderInputSchema,
  assertFullSlideOrder,
} from "./order-service";

const iso = (value: string | null) => (value === null ? null : sqlDate(value).toISOString());
const keys = Object.keys(heroSlideInputSchema.shape) as (keyof HeroSlideInput)[];
const column = (key: string) => key.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase());
const conflict = () =>
  new ApiError(409, "REVISION_CONFLICT", "Dữ liệu đã thay đổi. Vui lòng tải lại.");
const missing = () => new ApiError(404, "NOT_FOUND", "Không tìm thấy nội dung");
const revisionSchema = z.number().int().positive();
const blockInput = z
  .object({
    settings: heroSettingsSchema,
    enabled: z.boolean(),
    position: z.number().int().nonnegative(),
  })
  .strict();
const querySchema = z
  .object({
    blockId: z.uuid(),
    search: z.string().trim().max(200).optional(),
    status: z.enum(["all", "active", "inactive", "scheduled", "expired", "archived"]).optional(),
    page: z.number().int().min(1).max(100000).default(1),
    pageSize: z.number().int().min(1).max(200).default(20),
    sort: z
      .object({
        field: z.enum(["title", "status", "publishAt", "expireAt", "position", "createdAt"]),
        direction: z.enum(["asc", "desc"]),
      })
      .strict()
      .optional(),
  })
  .strict();
const bulkInputSchema = z
  .object({
    action: z.enum(["enable", "disable", "delete"]),
    records: z
      .array(z.object({ id: z.uuid(), revision: revisionSchema }).strict())
      .min(1)
      .max(200),
  })
  .strict();

function blockDto(row: RowDataPacket): PageBlockDto {
  const settings = heroSettingsSchema.parse(
    typeof row.settings === "string" ? JSON.parse(row.settings) : row.settings,
  );
  return {
    id: row.id,
    pageKey: row.page_key,
    blockType: row.block_type,
    position: Number(row.position),
    enabled: Boolean(row.enabled),
    settings:
      row.custom_layout_revision !== null &&
      Number(row.custom_layout_revision) === Number(row.revision) &&
      settings.layout === "fullwidth"
        ? { ...settings, layout: "custom" }
        : settings,
    revision: Number(row.revision),
    createdAt: iso(row.created_at)!,
    updatedAt: iso(row.updated_at)!,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
  };
}
function slideDto(row: RowDataPacket): HeroSlideDto {
  const values = Object.fromEntries(
    keys.map((key) => [key, row[column(key)]]),
  ) as unknown as HeroSlideInput;
  for (const key of keys)
    if (
      values[key] === null &&
      !["imageTablet", "imageMobile", "trackingKey", "publishAt", "expireAt"].includes(key)
    )
      Object.assign(values, { [key]: "" });
  return {
    ...values,
    design: heroDesignSchema
      .nullable()
      .parse(typeof row.design === "string" ? JSON.parse(row.design) : (row.design ?? null)),
    position: Number(row.position),
    active: Boolean(row.active),
    focalX: Number(row.focal_x),
    focalY: Number(row.focal_y),
    publishAt: iso(row.publish_at),
    expireAt: iso(row.expire_at),
    id: row.id,
    revision: Number(row.revision),
    archivedAt: iso(row.archived_at),
    createdAt: iso(row.created_at)!,
    updatedAt: iso(row.updated_at)!,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
  };
}
function canonical(id: string) {
  if (id !== HOME_HERO_BLOCK_ID) throw missing();
}

export function createHomepageService({
  pool,
  clock,
  logger = console,
  homepageHero = defaultHero ?? null,
}: {
  pool: Pool;
  clock: Clock;
  logger?: Pick<Console, "error">;
  homepageHero?: SeedHomepageHero | null;
}) {
  async function authorized<T>(
    actor: AuthPrincipal,
    action: string,
    work: (c: PoolConnection, principal: PrincipalDto) => Promise<T>,
  ) {
    return withRbacWrite(pool, async (c) => {
      const { principal } = await lockAuthorizedUsers(c, actor, `hero.${action}`, clock);
      if (action !== "view") assertPermission(principal, "hero.view");
      await assertContentReady(c);
      return work(c, principal);
    });
  }
  async function block(c: PoolConnection, id: string, create = false, actor?: AuthPrincipal) {
    canonical(id);
    let [[row]] = await c.execute<RowDataPacket[]>(
      "SELECT * FROM page_blocks WHERE id=? FOR UPDATE",
      [id],
    );
    if (!row && create) {
      const now = clock.now();
      await c.execute(
        "INSERT INTO page_blocks(id,page_key,block_type,settings,created_at,updated_at,created_by,updated_by) VALUES(?,?,?,?,?,?,?,?)",
        [
          id,
          HOME_PAGE_KEY,
          HERO_BLOCK_TYPE,
          JSON.stringify(heroDefaults),
          now,
          now,
          actor?.principal.id ?? null,
          actor?.principal.id ?? null,
        ],
      );
      [[row]] = await c.execute<RowDataPacket[]>(
        "SELECT * FROM page_blocks WHERE id=? FOR UPDATE",
        [id],
      );
    }
    if (row && (row.page_key !== HOME_PAGE_KEY || row.block_type !== HERO_BLOCK_TYPE))
      throw new ApiError(409, "INCOMPATIBLE_BLOCK", "Khối nội dung không tương thích");
    return row;
  }
  async function readSlide(c: PoolConnection, id: string) {
    const [[row]] = await c.execute<RowDataPacket[]>(
      "SELECT * FROM hero_slides WHERE id=? AND block_id=? FOR UPDATE",
      [validate(z.uuid(), id), HOME_HERO_BLOCK_ID],
    );
    if (!row) throw missing();
    canonical(row.block_id);
    return (await labelSlides(c, [row]))[0];
  }
  async function labelSlides(c: PoolConnection, rows: RowDataPacket[]): Promise<HeroSlideDto[]> {
    const labels = await resolveAccountLabels(
      c,
      rows.flatMap((row) => [row.created_by, row.updated_by]),
    );
    return rows.map((row) => ({
      ...slideDto(row),
      createdByLabel: row.created_by ? labels.get(row.created_by) : "—",
      updatedByLabel: row.updated_by ? labels.get(row.updated_by) : "—",
    }));
  }
  async function bump(c: PoolConnection, actor: AuthPrincipal) {
    await c.execute(
      "UPDATE page_blocks SET custom_layout_revision=IF(custom_layout_revision=revision,revision+1,NULL),revision=revision+1,updated_at=?,updated_by=? WHERE id=?",
      [clock.now(), actor.principal.id, HOME_HERO_BLOCK_ID],
    );
  }
  async function audit(
    c: PoolConnection,
    actor: AuthPrincipal,
    action: string,
    id: string,
    changedFields: string[] = [],
  ) {
    await writeAudit(c, {
      actorId: actor.principal.id,
      action: `homepage.${action}`,
      targetType: action.startsWith("block") ? "page_block" : "hero_slide",
      targetId: id,
      metadata: { changedFields },
    });
  }
  function assertRevision(row: { revision: number }, revision: number) {
    validate(revisionSchema, revision);
    if (row.revision !== revision) throw conflict();
  }
  async function insertSlide(
    c: PoolConnection,
    value: HeroSlideInput,
    actor: AuthPrincipal,
    position?: number,
    action = "slide.create",
    bumpBlock = true,
  ) {
    canonical(value.blockId);
    await block(c, value.blockId, true, actor);
    const rows = await lockSlideOrder(c, value.blockId),
      ids = orderedSlideIds(rows),
      id = randomUUID(),
      now = clock.now();
    value.position = position === undefined ? rows.length : Math.min(position, rows.length);
    ids.splice(value.position, 0, id);
    const values = keys.map((key) =>
      key === "design"
        ? value.design == null
          ? null
          : JSON.stringify(value.design)
        : ["publishAt", "expireAt"].includes(key) && value[key] !== null
          ? new Date(value[key] as string)
          : value[key],
    );
    await c.execute(
      `INSERT INTO hero_slides(id,${keys.map(column).join(",")},created_at,updated_at,created_by,updated_by) VALUES(${Array(
        keys.length + 5,
      )
        .fill("?")
        .join(",")})`,
      [id, ...values, now, now, actor.principal.id, actor.principal.id],
    );
    await persistSlideOrder(
      c,
      await lockSlideOrder(c, value.blockId),
      ids,
      actor.principal.id,
      now,
    );
    if (bumpBlock) await bump(c, actor);
    await audit(c, actor, action, id, keys);
    return readSlide(c, id);
  }
  async function lifecycle(id: string, revision: number, actor: AuthPrincipal, archive: boolean) {
    return authorized(actor, "update", async (c) => {
      await block(c, HOME_HERO_BLOCK_ID);
      await lockSlideOrder(c, HOME_HERO_BLOCK_ID);
      const row = await readSlide(c, id);
      assertRevision(row, revision);
      if (Boolean(row.archivedAt) === archive) return row;
      await c.execute(
        "UPDATE hero_slides SET archived_at=?,revision=revision+1,updated_at=?,updated_by=? WHERE id=? AND revision=?",
        [
          archive ? (row.archivedAt ? new Date(row.archivedAt) : clock.now()) : null,
          clock.now(),
          actor.principal.id,
          id,
          revision,
        ],
      );
      await audit(c, actor, archive ? "slide.archive" : "slide.restore", id, ["archivedAt"]);
      return readSlide(c, id);
    });
  }
  async function deleteAndTrackMoves(id: string, revision: number, actor: AuthPrincipal) {
    return authorized(actor, "delete", async (c) => {
      await block(c, HOME_HERO_BLOCK_ID);
      const rows = await lockSlideOrder(c, HOME_HERO_BLOCK_ID),
        row = await readSlide(c, id);
      assertRevision(row, revision);
      await c.execute("DELETE FROM hero_slides WHERE id=? AND revision=?", [id, revision]);
      const remaining = rows.filter((existing) => existing.id !== id);
      const revisions = await persistSlideOrder(
        c,
        remaining,
        orderedSlideIds(remaining),
        actor.principal.id,
        clock.now(),
      );
      await bump(c, actor);
      await audit(c, actor, "slide.delete", id);
      return { id, revisions };
    });
  }
  const service = {
    getDefaultImport: (id: string, actor: AuthPrincipal) =>
      authorized(actor, "view", async (c) => {
        canonical(id);
        const [[{ total }]] = await c.query<RowDataPacket[]>(
          "SELECT COUNT(*) total FROM hero_slides WHERE block_id=?",
          [id],
        );
        return {
          available: homepageHero !== null,
          eligible: homepageHero !== null && Number(total) === 0,
          slideCount: homepageHero?.slides.length ?? 0,
        };
      }),
    importDefaults: (id: string, actor: AuthPrincipal) =>
      authorized(actor, "create", async (c, principal) => {
        assertPermission(principal, "hero.publish");
        canonical(id);
        if (!homepageHero) throw missing();
        await c.query("SELECT version FROM content_schema_migrations WHERE version=7 FOR UPDATE");
        await block(c, id, true, actor);
        const rows = await lockSlideOrder(c, id);
        if (rows.length) throw conflict();
        const hero = validateHomepageHero(homepageHero);
        for (const slide of hero.slides)
          await insertSlide(c, slide, actor, slide.position, "slide.import", false);
        await c.execute(
          "UPDATE page_blocks SET settings=?,enabled=?,custom_layout_revision=IF(?=1,revision,NULL) WHERE id=?",
          [
            JSON.stringify({
              ...hero.settings,
              layout: hero.settings.layout === "custom" ? "fullwidth" : hero.settings.layout,
            }),
            hero.enabled,
            hero.settings.layout === "custom" ? 1 : 0,
            id,
          ],
        );
        await bump(c, actor);
        await audit(c, actor, "block.import-defaults", id, ["settings", "enabled"]);
        return { block: blockDto((await block(c, id))!), imported: hero.slides.length };
      }),
    getBlock: (id: string, actor: AuthPrincipal) =>
      authorized(actor, "view", async (c) => {
        const row = await block(c, id);
        const now = clock.now().toISOString();
        return row
          ? blockDto(row)
          : {
              id,
              pageKey: HOME_PAGE_KEY,
              blockType: HERO_BLOCK_TYPE,
              position: 0,
              enabled: false,
              settings: { ...heroDefaults },
              revision: 0,
              createdAt: now,
              updatedAt: now,
              createdBy: null,
              updatedBy: null,
            };
      }),
    updateBlock: (id: string, input: unknown, revision: number, actor: AuthPrincipal) =>
      authorized(actor, "view", async (c, principal) => {
        const value = validate(blockInput, input);
        validate(z.number().int().nonnegative(), revision);
        const row = await block(c, id);
        if ((row ? Number(row.revision) : 0) !== revision) throw conflict();
        const previous = row
          ? blockDto(row)
          : { settings: heroDefaults, enabled: false, position: 0 };
        const designChanged =
          JSON.stringify(value.settings) !== JSON.stringify(previous.settings) ||
          value.position !== previous.position;
        const publishChanged = value.enabled !== previous.enabled;
        if (designChanged || !publishChanged) assertPermission(principal, "hero.design");
        if (publishChanged) assertPermission(principal, "hero.publish");
        if (!row) await block(c, id, true, actor);
        await c.execute(
          "UPDATE page_blocks SET settings=?,enabled=?,position=?,revision=?,updated_by=?,updated_at=?,custom_layout_revision=? WHERE id=?",
          [
            JSON.stringify({
              ...value.settings,
              layout: value.settings.layout === "custom" ? "fullwidth" : value.settings.layout,
            }),
            value.enabled,
            value.position,
            revision + 1,
            actor.principal.id,
            clock.now(),
            value.settings.layout === "custom" ? revision + 1 : null,
            id,
          ],
        );
        await audit(c, actor, "block.update", id, Object.keys(value));
        return blockDto((await block(c, id))!);
      }),
    listSlides: (input: ListSlidesQuery, actor: AuthPrincipal) =>
      authorized(actor, "view", async (c) => {
        const q = validate(querySchema, input);
        await block(c, q.blockId);
        const time = clock.now();
        const status =
          "CASE WHEN archived_at IS NOT NULL THEN 'archived' WHEN active=0 THEN 'inactive' WHEN expire_at IS NOT NULL AND expire_at<=? THEN 'expired' WHEN publish_at IS NOT NULL AND publish_at>? THEN 'scheduled' ELSE 'active' END";
        const where = ["block_id=?"],
          params: unknown[] = [q.blockId];
        if (q.search) {
          where.push("(title LIKE ? ESCAPE '!' OR title_en LIKE ? ESCAPE '!')");
          const search = "%" + q.search.replace(/[!%_]/g, "!$&") + "%";
          params.push(search, search);
        }
        if (q.status && q.status !== "all") {
          where.push(`(${status})=?`);
          params.push(time, time, q.status);
        }
        const [[count]] = await c.query<RowDataPacket[]>(
          `SELECT COUNT(*) total FROM hero_slides WHERE ${where.join(" AND ")}`,
          params,
        );
        const order = q.sort?.field === "status" ? status : column(q.sort?.field ?? "position");
        const [rows] = await c.query<RowDataPacket[]>(
          `SELECT * FROM hero_slides WHERE ${where.join(" AND ")} ORDER BY ${order} ${q.sort?.direction ?? "asc"},id ASC LIMIT ? OFFSET ?`,
          [
            ...params,
            ...(q.sort?.field === "status" ? [time, time] : []),
            q.pageSize,
            (q.page - 1) * q.pageSize,
          ],
        );
        return {
          items: await labelSlides(c, rows),
          total: Number(count.total),
          page: q.page,
          pageSize: q.pageSize,
        };
      }),
    getSlide: (id: string, actor: AuthPrincipal) =>
      authorized(actor, "view", async (c) => {
        await block(c, HOME_HERO_BLOCK_ID);
        return readSlide(c, id);
      }),
    createSlide: (input: unknown, actor: AuthPrincipal) =>
      authorized(actor, "create", async (c, principal) => {
        const value = validate(heroSlideInputSchema, input);
        if (value.design) assertPermission(principal, "hero.design");
        if (value.active || value.publishAt !== null || value.expireAt !== null)
          assertPermission(principal, "hero.publish");
        return insertSlide(
          c,
          value,
          actor,
          Object.prototype.hasOwnProperty.call(input, "position") ? value.position : undefined,
        );
      }),
    updateSlide: (
      id: string,
      input: Partial<HeroSlideInput>,
      revision: number,
      actor: AuthPrincipal,
    ) =>
      authorized(actor, "view", async (c, principal) => {
        await block(c, HOME_HERO_BLOCK_ID);
        const rows = await lockSlideOrder(c, HOME_HERO_BLOCK_ID);
        const old = await readSlide(c, id);
        assertRevision(old, revision);
        const patch = validate(
          z.record(z.string(), z.unknown()).refine((v) => Object.keys(v).length > 0),
          input,
        );
        const value = validate(heroSlideInputSchema, {
          ...Object.fromEntries(keys.map((key) => [key, old[key]])),
          ...patch,
        });
        const publishing = ["active", "publishAt", "expireAt"] as const;
        const changed = keys.filter((key) => {
          if (key === "design")
            return JSON.stringify(value.design ?? null) !== JSON.stringify(old.design ?? null);
          if (key === "publishAt" || key === "expireAt")
            return (
              (value[key] ? new Date(value[key]!).getTime() : null) !==
              (old[key] ? new Date(old[key]!).getTime() : null)
            );
          return value[key] !== old[key];
        });
        const publishChanged = publishing.some((key) => changed.includes(key));
        const designChanged = changed.includes("design");
        const contentChanged = changed.some(
          (key) => key !== "design" && !publishing.some((field) => field === key),
        );
        if (designChanged) assertPermission(principal, "hero.design");
        if (contentChanged) assertPermission(principal, "hero.update");
        if (
          publishChanged ||
          (!changed.length &&
            !hasPermission(principal, "hero.update") &&
            !hasPermission(principal, "hero.design"))
        )
          assertPermission(principal, "hero.publish");
        canonical(value.blockId);
        value.position = Math.min(value.position, rows.length - 1);
        if (value.position !== old.position) {
          const ids = orderedSlideIds(rows).filter((existing) => existing !== id);
          ids.splice(value.position, 0, id);
          await persistSlideOrder(c, rows, ids, actor.principal.id, clock.now(), id);
        }
        await c.execute(
          `UPDATE hero_slides SET ${keys.map((key) => column(key) + "=?").join(",")},revision=revision+1,updated_at=?,updated_by=? WHERE id=? AND revision=?`,
          [
            ...keys.map((key) =>
              key === "design"
                ? value.design == null
                  ? null
                  : JSON.stringify(value.design)
                : ["publishAt", "expireAt"].includes(key) && value[key] !== null
                  ? new Date(value[key] as string)
                  : value[key],
            ),
            clock.now(),
            actor.principal.id,
            id,
            revision,
          ],
        );
        if (value.position !== old.position) await bump(c, actor);
        await audit(c, actor, "slide.update", id, Object.keys(patch));
        return readSlide(c, id);
      }),
    deleteSlide: async (id: string, revision: number, actor: AuthPrincipal) => {
      await deleteAndTrackMoves(id, revision, actor);
      return { id };
    },
    duplicateSlide: (id: string, revision: number, actor: AuthPrincipal) =>
      authorized(actor, "create", async (c, principal) => {
        assertPermission(principal, "hero.view");
        await block(c, HOME_HERO_BLOCK_ID);
        await lockSlideOrder(c, HOME_HERO_BLOCK_ID);
        const old = await readSlide(c, id);
        assertRevision(old, revision);
        if (old.design) assertPermission(principal, "hero.design");
        const value = validate(heroSlideInputSchema, {
          ...Object.fromEntries(keys.map((key) => [key, old[key]])),
          active: false,
          trackingKey: null,
          publishAt: null,
          expireAt: null,
        });
        return insertSlide(c, value, actor, undefined, "slide.duplicate");
      }),
    archiveSlide: (id: string, revision: number, actor: AuthPrincipal) =>
      lifecycle(id, revision, actor, true),
    restoreSlide: (id: string, revision: number, actor: AuthPrincipal) =>
      lifecycle(id, revision, actor, false),
    reorderSlides: (input: unknown, actor: AuthPrincipal) =>
      authorized(actor, "update", async (c) => {
        const value = validate(reorderInputSchema, input),
          row = await block(c, value.blockId);
        if (!row) throw missing();
        assertRevision({ revision: Number(row.revision) }, value.revision);
        const rows = await lockSlideOrder(c, value.blockId);
        assertFullSlideOrder(rows, value.ids);
        await persistSlideOrder(c, rows, value.ids, actor.principal.id, clock.now());
        await bump(c, actor);
        await audit(c, actor, "block.reorder", value.blockId, ["position"]);
        const [slides] = await c.execute<RowDataPacket[]>(
          "SELECT * FROM hero_slides WHERE block_id=? ORDER BY position,id",
          [value.blockId],
        );
        return { block: blockDto((await block(c, value.blockId))!), slides: slides.map(slideDto) };
      }),
  };
  async function bulkSlides(input: unknown, actor: AuthPrincipal) {
    const { action, records } = validate(bulkInputSchema, input);
    let updated = 0;
    const failures: { id: string; message: string; code: string; status: number }[] = [];
    const ownMoves = new Map<string, { from: number; to: number }>();
    for (const record of records) {
      try {
        if (action === "delete") {
          const own = ownMoves.get(record.id);
          const revision = own?.from === record.revision ? own.to : record.revision;
          const result = await deleteAndTrackMoves(record.id, revision, actor);
          ownMoves.delete(record.id);
          for (const move of result.revisions) {
            const previous = ownMoves.get(move.id);
            ownMoves.set(move.id, {
              from: previous?.to === move.from ? previous.from : move.from,
              to: move.to,
            });
          }
        } else
          await service.updateSlide(
            record.id,
            { active: action === "enable" },
            record.revision,
            actor,
          );
        updated++;
      } catch (error) {
        if (!(error instanceof ApiError)) {
          const code =
            error &&
            typeof error === "object" &&
            "code" in error &&
            typeof error.code === "string" &&
            /^[A-Z0-9_]+$/.test(error.code)
              ? error.code
              : "UNEXPECTED_ERROR";
          logger.error("Homepage bulk mutation failed", { action, id: record.id, code });
        }
        const safe =
          error instanceof ApiError
            ? error
            : new ApiError(503, "SERVICE_UNAVAILABLE", "Dịch vụ tạm thời không khả dụng");
        failures.push({
          id: record.id,
          message: safe.message,
          code: safe.code,
          status: safe.status,
        });
      }
    }
    return { updated, failures };
  }
  return { ...service, bulkSlides };
}
export type HomepageService = ReturnType<typeof createHomepageService>;
