import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { Id } from "../contracts";
import {
  badRead,
  dateValue,
  filterDigest,
  onlyKeys,
  parseCursor,
  readScope,
  signCursor,
  staleRead,
  validId,
} from "./context";
export type HistoryFilter = {
  customerId?: Id;
  status?: number;
  visible?: boolean;
  from: string;
  to: string;
};
export function normalizeHistoryFilter(input: HistoryFilter) {
  onlyKeys(input, ["customerId", "status", "visible", "from", "to"]);
  const from = dateValue(input.from),
    to = dateValue(input.to);
  if (
    from >= to ||
    (input.customerId !== undefined && !validId(input.customerId)) ||
    (input.status !== undefined && ![0, 1, 2].includes(input.status)) ||
    (input.visible !== undefined && typeof input.visible !== "boolean") ||
    (input.customerId !== undefined && input.status !== undefined)
  )
    throw badRead();
  return {
    from,
    to,
    ...(input.customerId === undefined ? {} : { customerId: input.customerId.toLowerCase() as Id }),
    ...(input.status === undefined ? {} : { status: input.status }),
    ...(input.visible === undefined ? {} : { visible: input.visible }),
  };
}
export const historyFilterHash = (input: HistoryFilter) =>
  filterDigest(normalizeHistoryFilter(input));
export function historyWhere(filter: ReturnType<typeof normalizeHistoryFilter>) {
  const alias = "o";
  const conditions = [`${alias}.occurred_at>=?`, `${alias}.occurred_at<?`],
    values: (string | number)[] = [filter.from, filter.to];
  if (filter.customerId !== undefined) {
    conditions.push(`${alias}.customer_id=?`);
    values.push(filter.customerId);
  }
  if (filter.status !== undefined) {
    conditions.push(`${alias}.status=?`);
    values.push(filter.status);
  }
  if (filter.visible !== undefined) {
    conditions.push(`${alias}.visible=?`);
    values.push(Number(filter.visible));
  }
  return { sql: conditions.join(" AND "), values };
}
export async function listHistory(
  c: PoolConnection,
  input: HistoryFilter & { limit: number; cursor: string | null },
): Promise<{
  items: { id: Id; occurredAt: string; versionId: Id }[];
  nextCursor: string | null;
  dataRevision: Id;
}> {
  const scope = readScope(c, "sales.history");
  onlyKeys(input, ["customerId", "status", "visible", "from", "to", "limit", "cursor"]);
  const { limit, cursor, ...raw } = input,
    filter = normalizeHistoryFilter(raw),
    hash = filterDigest(filter);
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50 ||
    (cursor !== null && typeof cursor !== "string")
  )
    throw badRead();
  const previous = cursor === null ? null : parseCursor(c, cursor);
  if (previous) {
    if (
      previous.kind !== "history" ||
      previous.filter !== hash ||
      typeof previous.at !== "string" ||
      typeof previous.id !== "string" ||
      !/^\d{1,20}$/.test(previous.id)
    )
      throw badRead();
    if (previous.revision !== scope.revision || previous.publication !== scope.publication)
      throw staleRead();
  }
  const variants =
    filter.visible === undefined
      ? [
          { ...filter, visible: false },
          { ...filter, visible: true },
        ]
      : [filter];
  const rows: RowDataPacket[] = [];
  for (const variant of variants) {
    const ranges = [historyWhere(variant)];
    if (previous) {
      ranges[0] = historyWhere({ ...variant, to: String(previous.at) });
      const sameTime = historyWhere(variant);
      sameTime.sql += " AND o.occurred_at=? AND o.order_id<?";
      sameTime.values.push(String(previous.at), String(previous.id));
      ranges.push(sameTime);
    }
    for (const w of ranges) {
      // MariaDB 10.11 can lose the covered time range during repeated prepared reads.
      // These binds contain only normalized timestamps, validated IDs and integers.
      const [page] = await c.query<RowDataPacket[]>(
        `SELECT o.occurred_at occurredAt,CAST(o.order_id AS CHAR) cursorId FROM erp_order_current o WHERE ${w.sql} ORDER BY o.occurred_at DESC,o.order_id DESC LIMIT ?`,
        [...w.values, limit + 1],
      );
      rows.push(...page);
    }
  }
  rows.sort(
    (a, b) =>
      String(b.occurredAt).localeCompare(String(a.occurredAt)) ||
      (BigInt(a.cursorId) < BigInt(b.cursorId)
        ? 1
        : BigInt(a.cursorId) > BigInt(b.cursorId)
          ? -1
          : 0),
  );
  const page = rows.slice(0, limit),
    last = page.at(-1);
  const details = page.length
    ? (
        await c.execute<RowDataPacket[]>(
          `SELECT CAST(o.order_id AS CHAR) cursorId,h.public_id id,v.public_id versionId FROM erp_order_current o JOIN sales_orders h ON h.id=o.order_id JOIN sales_order_versions v ON v.id=o.current_version_id WHERE o.order_id IN (${page.map(() => "?").join(",")})`,
          page.map((r) => r.cursorId),
        )
      )[0]
    : [];
  const byId = new Map(details.map((r) => [r.cursorId, r]));
  return {
    items: page.map((r) => ({
      id: byId.get(r.cursorId)!.id as Id,
      occurredAt: r.occurredAt,
      versionId: byId.get(r.cursorId)!.versionId as Id,
    })),
    dataRevision: scope.revision as Id,
    nextCursor:
      rows.length > limit && last
        ? signCursor(c, {
            kind: "history",
            filter: hash,
            revision: scope.revision,
            publication: scope.publication,
            at: last.occurredAt,
            id: last.cursorId,
          })
        : null,
  };
}
