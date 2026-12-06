import { z } from "zod/v4";
import type { PoolConnection, RowDataPacket, ResultSetHeader } from "mysql2/promise";
import { ApiError } from "../http/errors";

interface OrderedSlide extends RowDataPacket {
  id: string;
  position: number;
  revision: number;
}
export const reorderInputSchema = z
  .object({
    blockId: z.uuid(),
    ids: z
      .array(z.uuid())
      .max(3000)
      .refine((ids) => new Set(ids).size === ids.length, "Duplicate slide IDs"),
    revision: z.number().int().nonnegative(),
  })
  .strict();

export async function lockSlideOrder(c: PoolConnection, blockId: string): Promise<OrderedSlide[]> {
  const [rows] = await c.execute<OrderedSlide[]>(
    "SELECT id,position,revision FROM hero_slides WHERE block_id=? ORDER BY id FOR UPDATE",
    [blockId],
  );
  return rows;
}
export function orderedSlideIds(rows: OrderedSlide[]): string[] {
  return [...rows]
    .sort((a, b) => Number(a.position) - Number(b.position) || a.id.localeCompare(b.id))
    .map((row) => row.id);
}
export function assertFullSlideOrder(rows: OrderedSlide[], ids: string[]) {
  const existing = new Set(rows.map((row) => row.id));
  if (
    ids.length !== rows.length ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !existing.has(id))
  )
    throw new ApiError(
      409,
      "ORDER_SCOPE_CHANGED",
      "Danh sách đã thay đổi. Vui lòng tải lại toàn bộ thứ tự.",
    );
}
export async function persistSlideOrder(
  c: PoolConnection,
  rows: OrderedSlide[],
  ids: string[],
  actorId: string,
  now: Date,
  editedId?: string,
) {
  assertFullSlideOrder(rows, ids);
  const positions = new Map(ids.map((id, position) => [id, position]));
  const revisions: { id: string; from: number; to: number }[] = [];
  for (const row of rows) {
    const position = positions.get(row.id)!;
    if (row.id === editedId || Number(row.position) === position) continue;
    const [result] = await c.execute<ResultSetHeader>(
      "UPDATE hero_slides SET position=?,revision=revision+1,updated_at=?,updated_by=? WHERE id=? AND revision=?",
      [position, now, actorId, row.id, row.revision],
    );
    if (result.affectedRows !== 1)
      throw new ApiError(409, "REVISION_CONFLICT", "Dữ liệu đã thay đổi. Vui lòng tải lại.");
    revisions.push({ id: row.id, from: Number(row.revision), to: Number(row.revision) + 1 });
  }
  return revisions;
}
