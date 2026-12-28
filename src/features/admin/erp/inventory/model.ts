import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { site } from "@/platform/site";
import { AdminHttpError, lookupError } from "@/lib/admin-http";
import { useAdmin } from "../../services/context";
import { canCode } from "../../accounts/permissions";
import { num } from "../sales/model";

export type Kind = "receipt" | "adjustment";
export type Pin = { kind: Kind; id: string; revision?: number };
export type Product = {
  name: string;
  code?: string;
  barcode?: string;
  unit?: string;
  onHand: string;
};
export type Sku = Product & {
  id: string;
  active: boolean;
  aliases: string[];
  opening?: string;
  closing?: string;
  received: string;
  sold: string;
  adjusted: string;
};
export type Line = Product & { itemId: string; qty: string; nonPosting?: boolean; rawKey?: string };
export type Summary = Pin & {
  revision: number;
  currentRevision: number;
  code: string;
  day: string;
  status: keyof typeof states;
  posted: string;
  reason: string;
  actor: string;
  actorIsLive?: boolean;
  imported: boolean;
  nonPosting: boolean;
  direction: number;
};
export type Slip = Summary & { notes: string; lines: Line[] };
export type Movement = {
  id: string;
  kind: Kind | "sale";
  code: string;
  revision: number;
  documentId: string;
  actor: string;
  posted: string;
  occurred: string;
  reason: string;
  before: string;
  after: string;
  delta: string;
};
export type Page<T> = { rows: T[]; total?: number; more: boolean };
export type Filter = import("../paging").Paging & {
  q: string;
  offset: number;
  from?: string;
  to?: string;
  state?: string;
  status?: string;
};
export type Draft = {
  action: keyof typeof actions;
  doc?: Slip;
  lines: Line[];
  day: string;
  notes: string;
  direction: number;
  reason: string;
};
export type Command = ReturnType<typeof payload>;
export const actions = {
  create: "Nhập kho",
  edit: "Lưu thay đổi",
  confirm: "Xác nhận nhập",
  void: "Hủy phiếu",
  adjust: "Ghi điều chỉnh",
  reverse: "Đảo điều chỉnh",
};
export const states = { draft: "Nháp", confirmed: "Đã xác nhận", void: "Đã hủy" };
export const thresholds = site.admin.stockThresholds ?? [20, 100];
export const identity = (s: Pick<Product, "name" | "barcode" | "code">) =>
  s.name + (s.barcode || s.code ? " · " + (s.barcode || s.code) : "");
export const endpoint = (kind: Kind) => "/stock-" + kind + "s";
export const today = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
export const errorText = (e: Error) =>
  e instanceof AdminHttpError && e.status === 401
    ? "Phiên đã hết hạn. Đăng nhập lại để tiếp tục."
    : lookupError(e).message;
export function useInventory() {
  const { session, http } = useAdmin();
  const actor = session?.userId;
  const principal = session?.kind === "http" ? session.principal : null;
  return {
    actor,
    scope: [
      "bibi-admin",
      "erp",
      "inventory",
      actor,
      principal?.revision,
      principal?.permissions,
      principal?.fullAccess,
    ],
    can: (action: string) => canCode(session, "stock." + action),
    api: <T>(path: string, body?: unknown, signal?: AbortSignal) =>
      http!.request<T>("/api/erp" + path, {
        retryOnUnauthorized: false,
        ...(body ? { method: "POST", body } : {}),
        signal,
      }),
  };
}
export function useRead<T>(path: string) {
  const { scope, api } = useInventory();
  return useQuery({
    queryKey: [...scope, path],
    queryFn: ({ signal }) => api<T>(path, undefined, signal),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}
function units(value: string) {
  const [int, fraction = ""] = value.split(".");
  return BigInt(int + fraction.padEnd(4, "0"));
}
export function decimal(n: bigint) {
  const digits = (n < 0n ? -n : n).toString().padStart(5, "0");
  return (n < 0n ? "-" : "") + digits.slice(0, -4) + "." + digits.slice(-4);
}
export const quantity = (n: bigint) => num(decimal(n));
export function band(value: string) {
  const n = units(value);
  return n <= 0n
    ? "empty"
    : n <= BigInt(thresholds[0]) * 10000n
      ? "low"
      : n <= BigInt(thresholds[1]) * 10000n
        ? "medium"
        : "high";
}
export function effects(d: Draft) {
  const groups = new Map<string, { line: Line; total: bigint; before: bigint }>();
  const sign =
    d.action === "adjust"
      ? d.direction
      : d.action === "reverse"
        ? -d.direction
        : d.action === "confirm" || d.action === "create"
          ? 1
          : d.action === "void" && d.doc?.status === "confirmed"
            ? -1
            : 0;
  for (const line of d.lines) {
    const group = groups.get(line.itemId) ?? { line, total: 0n, before: units(line.onHand) };
    if (!line.nonPosting) group.total += units(line.qty);
    groups.set(line.itemId, group);
  }
  return [...groups.values()].map((g) => ({ ...g, after: g.before + BigInt(sign) * g.total }));
}
export function payload(d: Draft, allowNegative: boolean) {
  const { doc, action, reason, day, notes, lines } = d;
  const base = {
    action,
    key: crypto.randomUUID(),
    reason: reason.trim() || (action !== "adjust" ? actions[action] : ""),
    ...(doc ? { id: doc.id, revision: doc.revision } : {}),
  };
  const expectedNegatives = allowNegative
    ? effects(d)
        .filter((r) => r.after < 0n && r.after !== r.before)
        .map((r) => ({ itemId: r.line.itemId, before: decimal(r.before), after: decimal(r.after) }))
    : [];
  if (action === "create" || action === "edit")
    return {
      ...base,
      day,
      notes,
      lines: lines.map(({ itemId, qty }) => ({ itemId, qty })),
      ...(action === "create" ? { confirmNow: true, allowNegative, expectedNegatives } : {}),
    };
  if (action === "adjust")
    return {
      ...base,
      day,
      itemId: lines[0].itemId,
      delta: (d.direction === 1 ? "" : "-") + lines[0].qty,
      allowNegative,
      expectedNegatives,
    };
  return { ...base, allowNegative, expectedNegatives };
}

const drafts = new Map<string, { draft: Draft; error?: Error }>();
export function useDraft(actor: string, receipts: boolean) {
  const key = JSON.stringify([actor, receipts]);
  const current = () => drafts.get(key);
  const value = useSyncExternalStore(subscribe, current, current);
  return {
    value,
    set: (draft?: Draft, error?: Error) => {
      if (draft) drafts.set(key, { draft, error });
      else drafts.delete(key);
      listeners.forEach((fn) => fn());
    },
  };
}
export function mayWrite(can: (action: string) => boolean, d: Draft) {
  const grant = {
    create: "receive",
    edit: "update_receipt",
    void: "void",
    confirm: "confirm",
    adjust: "adjust",
    reverse: "void",
  }[d.action];
  return (
    can(grant) &&
    (d.action !== "create" || can("confirm")) &&
    (d.action !== "reverse" || can("adjust"))
  );
}
// Only the operation key survives a reload. A missing body permits lookup, never reconstruction.
type Pending = {
  key: string;
  body?: Command;
  receipts?: boolean;
  draft?: Draft;
  busy: boolean;
  error?: Error;
};
const pending = new Map<string, Pending>();
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export function useRecovery(actor: string) {
  const storageKey = "erp.stock.pending:" + actor;
  const current = () => {
    if (!pending.has(actor)) {
      try {
        const key = sessionStorage.getItem(storageKey);
        if (key) pending.set(actor, { key, busy: false });
      } catch {
        /* Writes fail closed if session storage is unavailable. */
      }
    }
    return pending.get(actor);
  };
  const value = useSyncExternalStore(subscribe, current, current);
  return {
    value,
    current,
    set: (next?: Pending) => {
      if (next) {
        if (!pending.has(actor)) {
          try {
            sessionStorage.setItem(storageKey, next.key);
          } catch {
            return false;
          }
        }
        pending.set(actor, next);
      } else {
        try {
          sessionStorage.removeItem(storageKey);
        } catch {
          /* A leftover marker permits lookup only. */
        }
        pending.delete(actor);
      }
      listeners.forEach((fn) => fn());
      return true;
    },
  };
}
