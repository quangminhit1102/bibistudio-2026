import { AdminHttpError, type AdminHttpClient } from "@/lib/admin-http";

export type Kind = "customers" | "items" | "prices" | "sales" | "stock";
export type Config = Awaited<ReturnType<AdminHttpClient["excelLimits"]>>;
export type StockTarget = {
  day: string;
  reason: string;
  notes: string;
  lines: { itemId: string; qty: string }[];
} & ({ action: "create"; formId: string } | { action: "edit"; id: string; revision: number });
export type Receipt = {
  jobId: string;
  operationId: string;
  selected?: number;
  updated?: number;
  selection?: string;
  count: number;
  total: number;
  ids?: string[];
};
export type Job = {
  id: string;
  kind: Kind;
  state: string;
  sha256: string;
  size: number;
  bytes: number;
  missingParts: number[];
  total: number;
  checked: number;
  errorRows: number;
  errorCount: number;
  previewVersion: string | null;
  target?: StockTarget | null;
  summary?: {
    phase?: "reading" | "checking" | "complete";
    headers: string[];
    changed: number;
    unchanged: number;
    documents?: number;
  } | null;
  receipt?: Receipt | null;
};
export const api = "/api/erp/excel-jobs";
export function receiptOf(job: Job) {
  const r = job.receipt;
  if (
    job.state === "committed" &&
    r?.jobId === job.id &&
    r.operationId &&
    Number.isSafeInteger(r.count) &&
    r.count > 0 &&
    r.total === job.total &&
    (r.selection
      ? !!r.selected && r.selected <= job.total
      : !job.summary || job.summary.changed === r.count)
  )
    return r;
}
export async function retry<T>(request: () => Promise<T>, signal: AbortSignal) {
  for (let n = 0; ; n++) {
    signal.throwIfAborted();
    try {
      return await request();
    } catch (e) {
      const transient =
        e instanceof AdminHttpError
          ? [408, 429, 500, 502, 503, 504].includes(e.status)
          : e instanceof TypeError;
      if (!transient || n === 3 || signal.aborted) throw e;
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** n));
    }
  }
}
export async function digest(file: Blob, signal?: AbortSignal) {
  const { sha256 } = await import("@noble/hashes/sha2.js");
  const hash = sha256.create();
  const chunk = 512 * 1024;
  for (let offset = 0; offset < file.size; offset += chunk) {
    signal?.throwIfAborted();
    hash.update(new Uint8Array(await file.slice(offset, offset + chunk).arrayBuffer()));
  }
  return Array.from(hash.digest(), (n) => n.toString(16).padStart(2, "0")).join("");
}
export function download(file: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = name + ".xlsx";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

// The server canonicalizes property order. Compare the ordered manual lines and each
// form field explicitly so that a restored session cannot clear a different draft.
export function sameForm(current: StockTarget, saved?: StockTarget | null) {
  if (!saved) return false;
  const sameDestination =
    current.action === "create"
      ? saved.action === "create" && current.formId === saved.formId
      : saved.action === "edit" && current.id === saved.id && current.revision === saved.revision;
  return (
    sameDestination &&
    current.day === saved.day &&
    current.notes === saved.notes &&
    current.reason === saved.reason &&
    current.lines.length === saved.lines.length &&
    current.lines.every(
      ({ itemId, qty }, i) => saved.lines[i].itemId === itemId && saved.lines[i].qty === qty,
    )
  );
}
