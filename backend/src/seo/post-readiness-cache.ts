import { createHash } from "node:crypto";
import { postLocaleReady } from "./content-readiness";

type PostInput = { id?: unknown; revision?: unknown; title_en?: unknown; content_en?: unknown };

export function createPostReadinessCache(
  check: (row: PostInput) => boolean = (row) => postLocaleReady(row, "en"),
) {
  const entries = new Map<string, { fingerprint: string; ready: boolean }>();
  return (row: PostInput): boolean => {
    if (
      typeof row.id !== "string" ||
      !row.id ||
      typeof row.title_en !== "string" ||
      typeof row.content_en !== "string"
    )
      return check(row);
    const fingerprint = createHash("sha256")
      .update(`${row.revision ?? ""}:${row.title_en.length}:`)
      .update(row.title_en)
      .update(row.content_en)
      .digest("hex");
    const entry = entries.get(row.id);
    if (entry?.fingerprint === fingerprint) {
      entries.delete(row.id);
      entries.set(row.id, entry);
      return entry.ready;
    }
    const ready = check(row);
    entries.delete(row.id);
    entries.set(row.id, { fingerprint, ready });
    if (entries.size > 512) entries.delete(entries.keys().next().value!);
    return ready;
  };
}

const caches = new WeakMap<object, ReturnType<typeof createPostReadinessCache>>();
export function cachedPostLocaleReady(owner: object, row: PostInput): boolean {
  let cache = caches.get(owner);
  if (!cache) {
    cache = createPostReadinessCache();
    caches.set(owner, cache);
  }
  return cache(row);
}
