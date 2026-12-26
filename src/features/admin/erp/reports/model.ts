import { useState, useRef, useEffect, useCallback } from "react";
import { lookupError } from "@/lib/admin-http";
import { num } from "../sales/model";
export type Summary = { c: string; d: string; difference: string; qty: string };
type Entry = { name: string; months: string[]; amount: string };
type Line = {
  price?: string;
  key: string;
  name: string;
  qty: string;
  amount: string;
  sku: string | null;
  policy: "only" | "mapped" | "unknown";
};
export type Order = {
  vat?: boolean;
  total?: string;
  code: string;
  day: string;
  customer: string;
  version: string;
  origin: string;
  lines: Line[];
  c: string;
  d: string;
  difference: string;
};
export type Report = Summary & {
  voidCount: number;
  customerOptions: { code?: string | null; id: string; name: string }[];
  customerId?: string;
  revision: string;
  from: string;
  to: string;
  monthlyC: string[];
  monthlyD: string[];
  monthlyQty: string[];
  onlyAmount: string;
  onlyQty: string;
  customers: Entry[];
  products: (Line & Entry & { quantities: string[] })[];
  orders: Order[];
};
export const vnDay = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
export const date = (day: string) => day.split("-").reverse().join("/");
export const value = (v?: string | null) => (v == null ? "—" : num(v));
// File contents and receipt details live only for the lifetime of this authorized view.
export function usePrivate<T>() {
  const active = useRef<AbortController | null>(null);
  const [state, set] = useState<{ data?: T; error?: Error; loading?: boolean }>({});
  useEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    [],
  );
  const reset = useCallback(() => {
    active.current?.abort();
    active.current = null;
    set({});
  }, []);
  const run = useCallback(async (work: (signal: AbortSignal) => Promise<T>) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    set({ loading: true });
    try {
      const data = await work(controller.signal);
      if (!controller.signal.aborted) set({ data });
    } catch (error) {
      if (!controller.signal.aborted) set({ error: lookupError(error as Error) });
    } finally {
      if (active.current === controller) active.current = null;
    }
  }, []);
  return { ...state, reset, run };
}
