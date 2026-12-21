import { z } from "zod/v4";

export const tableOptions = {
  limit: z.enum(["10", "20", "25", "50", "100"]).transform(Number).optional(),
  direction: z.enum(["asc", "desc"]).optional(),
};

export function tablePage<T>(rows: T[], limit: number | undefined, total: unknown) {
  const size = limit ?? 25;
  return {
    rows: rows.slice(0, size),
    more: rows.length > size,
    ...(limit ? { total: Number(total ?? 0) } : {}),
  };
}
