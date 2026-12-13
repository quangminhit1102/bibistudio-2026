import { createHash } from "node:crypto";
import { ApiError } from "../../http/errors";
import type {
  IdentityEntry,
  IdentityKind,
  IdentityManifest,
  IdentityDiff,
  MappedWorkbook,
  SourceRef,
} from "./contracts";

export const identityInvalid = () =>
  new ApiError(
    400,
    "IDENTITY_MANIFEST_INVALID",
    "Manifest định danh không hợp lệ hoặc chưa được duyệt đầy đủ",
  );
export const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export const sha = /^[a-f0-9]{64}$/;
export function canonical(value: unknown): string {
  if (
    value === undefined ||
    typeof value === "bigint" ||
    typeof value === "function" ||
    typeof value === "symbol" ||
    (typeof value === "number" && !Number.isFinite(value))
  )
    throw identityInvalid();
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  return (
    "{" +
    Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => JSON.stringify(key) + ":" + canonical(item))
      .join(",") +
    "}"
  );
}
export function digest(value: unknown): string {
  const hash = createHash("sha256");
  const update = (item: unknown): void => {
    if (Array.isArray(item)) {
      hash.update("[");
      for (const [index, child] of item.entries()) {
        if (index) hash.update(",");
        update(child);
      }
      hash.update("]");
    } else if (item !== null && typeof item === "object") {
      hash.update("{");
      let first = true;
      for (const [key, child] of Object.entries(item)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
        if (!first) hash.update(",");
        first = false;
        hash.update(JSON.stringify(key) + ":");
        update(child);
      }
      hash.update("}");
    } else hash.update(canonical(item));
  };
  update(value);
  return hash.digest("hex");
}
export function identityKey(entry: Pick<IdentityEntry, "kind" | "source">): string {
  const s = entry.source;
  return JSON.stringify([entry.kind, s.sheet, s.row, s.column, s.tokenOrdinal]);
}
export function validateManifest(manifest: IdentityManifest): void {
  if (
    !manifest ||
    !uuid.test(manifest.datasetId) ||
    !sha.test(manifest.sourceSha256) ||
    !Array.isArray(manifest.rows)
  )
    throw identityInvalid();
  for (const value of [manifest.sourceVersion, manifest.mappingVersion, manifest.importerVersion])
    if (typeof value !== "string" || !value.trim() || value !== value.trim() || value.length > 64)
      throw identityInvalid();
  if (
    typeof manifest.approvalRef !== "string" ||
    !manifest.approvalRef.trim() ||
    manifest.approvalRef.length > 1000
  )
    throw identityInvalid();
  for (const row of manifest.rows) {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw identityInvalid();
    const s = row.source;
    if (
      !["customer", "sku", "price", "order", "receipt", "order_line", "receipt_line"].includes(
        row.kind,
      ) ||
      !sha.test(row.fingerprint) ||
      (row.businessId !== null && !uuid.test(row.businessId)) ||
      !s ||
      typeof s.sheet !== "string" ||
      !s.sheet ||
      s.sheet.length > 64 ||
      !Number.isSafeInteger(s.row) ||
      s.row < 1 ||
      s.row > 1048576 ||
      (s.column !== null &&
        (!Number.isSafeInteger(s.column) || s.column < 1 || s.column > 16384)) ||
      (s.tokenOrdinal !== null &&
        (!Number.isSafeInteger(s.tokenOrdinal) || s.tokenOrdinal < 1 || s.tokenOrdinal > 1000)) ||
      (row.hidden !== undefined && typeof row.hidden !== "boolean")
    )
      throw identityInvalid();
  }
}
function semantic(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(semantic);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !["source", "raw", "businessId", "visible"].includes(key))
      .map(([key, v]) => [key, semantic(v)]),
  );
}
export function mappedFingerprint(value: unknown): string {
  return digest(semantic(value));
}
export function mappedRecords(
  mapped: MappedWorkbook,
): { entry: IdentityEntry; payload: unknown }[] {
  const result: { entry: IdentityEntry; payload: unknown }[] = [];
  const add = <T extends { source: SourceRef; businessId?: string; visible?: boolean }>(
    kind: IdentityKind,
    input: T | (() => T),
  ) => {
    const getPayload = typeof input === "function" ? input : () => input,
      payload = getPayload();
    const entry = {
      kind,
      source: { ...payload.source },
      businessId: payload.businessId ?? null,
      fingerprint: mappedFingerprint(payload),
      ...(kind === "order" ? { hidden: !payload.visible } : {}),
    } as IdentityEntry;
    result.push({
      entry,
      get payload() {
        return getPayload();
      },
    });
  };
  for (const customer of mapped.customers) add("customer", customer);
  for (const sku of mapped.skus) add("sku", sku);
  for (const price of mapped.prices) add("price", price);
  for (const order of mapped.orders) {
    add("order", () => {
      const { lines, ...header } = order;
      return {
        ...header,
        lineDigests: lines.map((line) =>
          mappedFingerprint({ ...line, parentBusinessId: order.businessId }),
        ),
      };
    });
    for (const line of order.lines)
      add("order_line", () => ({ ...line, parentBusinessId: order.businessId }));
  }
  for (const receipt of mapped.receipts) {
    add("receipt", () => {
      const { lines, ...header } = receipt;
      return {
        ...header,
        lineDigests: lines.map((line) =>
          mappedFingerprint({ ...line, parentBusinessId: receipt.businessId }),
        ),
      };
    });
    for (const line of receipt.lines)
      add("receipt_line", () => ({ ...line, parentBusinessId: receipt.businessId }));
  }
  return result;
}
export function identityCandidates(mapped: MappedWorkbook): IdentityEntry[] {
  return mappedRecords(mapped).map((r) => r.entry);
}
export function diffManifests(before: IdentityManifest, after: IdentityManifest): IdentityDiff {
  validateManifest(before);
  validateManifest(after);
  if (before.datasetId.toLowerCase() !== after.datasetId.toLowerCase()) throw identityInvalid();
  const result: IdentityDiff = {
    unchanged: [],
    added: [],
    edited: [],
    hidden: [],
    unhidden: [],
    missing: [],
    ambiguous: [],
  };
  const byId = new Map<string, IdentityEntry[]>(),
    counts = new Map<string, number>(),
    sources = new Map<string, number>(),
    priorSources = new Map<string, number>();
  for (const row of before.rows) {
    const key = identityKey(row);
    priorSources.set(key, (priorSources.get(key) ?? 0) + 1);
  }
  for (const row of before.rows)
    if (row.businessId) {
      const id = row.businessId.toLowerCase();
      byId.set(id, [...(byId.get(id) ?? []), row]);
    }
  for (const row of after.rows) {
    const source = identityKey(row);
    sources.set(source, (sources.get(source) ?? 0) + 1);
    if (row.businessId) {
      const id = row.businessId.toLowerCase();
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  for (const row of after.rows) {
    const id = row.businessId?.toLowerCase(),
      prior = id ? byId.get(id) : undefined,
      source = { ...row.source };
    if (
      !id ||
      counts.get(id) !== 1 ||
      sources.get(identityKey(row)) !== 1 ||
      prior?.some((old) => (priorSources.get(identityKey(old)) ?? 0) > 1) ||
      (prior && prior.length !== 1)
    ) {
      result.ambiguous.push(source);
      continue;
    }
    if (!prior) {
      result.added.push(source);
      continue;
    }
    const old = prior[0];
    if (old.kind !== row.kind) {
      result.ambiguous.push(source);
      continue;
    }
    const visibilityChanged = Boolean(old.hidden) !== Boolean(row.hidden);
    if (visibilityChanged) result[row.hidden ? "hidden" : "unhidden"].push(source);
    if (old.fingerprint !== row.fingerprint) result.edited.push(source);
    else if (!visibilityChanged) result.unchanged.push(source);
  }
  for (const row of before.rows)
    if (row.businessId && !counts.has(row.businessId.toLowerCase()))
      result[
        (priorSources.get(identityKey(row)) ?? 0) > 1 ||
        (byId.get(row.businessId.toLowerCase())?.length ?? 0) > 1
          ? "ambiguous"
          : "missing"
      ].push({
        ...row.source,
      });
  return result;
}
