import { useSaveMarker } from "../useSaveMarker";
import { useState } from "react";
import { useQuery, skipToken, useQueryClient } from "@tanstack/react-query";
import { useAdmin } from "../../services/context";
import { Button } from "../../shared/ui/primitives";
import { AdminHttpError, allowRefresh, lookupError } from "../../../../lib/admin-http";
import { money, type Draft } from "./model";
type Review = { rows: Draft[]; key: string; reason: string };
type Pending = Review & { busy: boolean };
function body({ rows, key, reason }: Review) {
  const changes = rows.map(({ item, customer, cell, price }) => ({
    itemId: item.id,
    customerId: customer?.id ?? null,
    price,
    defaultRevision: Number(item.defaultRevision),
    generation: Number(cell?.generation ?? 0),
  }));
  return { key, reason, ...(changes.length === 1 ? changes[0] : { changes }) };
}

export function usePriceDraft(enabled: boolean) {
  const { http, session } = useAdmin();
  const cache = useQueryClient();
  const principal = session?.kind === "http" ? session.principal : null;
  const queryKey = [
    "bibi-admin",
    "price-recovery",
    session?.userId,
    principal?.revision,
    principal?.permissions,
    principal?.fullAccess,
  ];
  // Keep a submitted command in this login's cache across route changes, never in local storage.
  const { data: pending } = useQuery<Pending | null>({
    queryKey,
    queryFn: skipToken,
    gcTime: Infinity,
  });
  const [error, fail] = useState<Error>();
  const [saved, notify] = useState(0);
  const marker = useSaveMarker("prices", !!pending);
  async function save(command: Review) {
    const live = () => cache.getQueryData<Pending | null>(queryKey);
    const previous = live();
    if (!enabled || previous?.busy || previous?.key !== pending?.key) return;
    if (!marker.begin(command.key)) return;
    cache.setQueryData(queryKey, { ...command, busy: true });
    fail(undefined);
    try {
      const result = await http!.request<{ revision?: number; count?: number }>("/api/erp/prices", {
        method: "POST",
        body: body(command),
        retryOnUnauthorized: false,
      });
      const n = command.rows.length;
      const first = command.rows[0];
      const revision =
        Number(first.customer ? (first.cell?.generation ?? 0) : first.item.defaultRevision) + 1;
      if (!result || (n === 1 ? result.revision !== revision : result.count !== n))
        throw new Error("INVALID_RESPONSE");
      if (live()?.key !== command.key) return;
      marker.clear(command.key);
      cache.setQueryData(queryKey, null);
      notify(n);
      await cache.invalidateQueries({ queryKey: ["bibi-admin", "erp"] });
    } catch (e) {
      if (live()?.key !== command.key) return;
      const definite =
        e instanceof AdminHttpError &&
        e.status < 500 &&
        ![408, 429].includes(e.status) &&
        (!previous || e.status === 409 || !allowRefresh(e));
      if (definite) {
        marker.clear(command.key);
        cache.setQueryData(queryKey, null);
        void cache.invalidateQueries({ queryKey: ["bibi-admin", "erp"] });
      } else cache.setQueryData(queryKey, { ...command, busy: false });
      fail(e as Error);
    }
  }
  return {
    enabled,

    locked: !!pending || marker.blocked,
    batch(changes: Draft[]) {
      if (!enabled || pending || marker.blocked || cache.getQueryData(queryKey)) return false;
      const next = changes.filter(
        (d) => money(d.price) !== money(d.customer ? (d.cell?.price ?? "0") : d.item.defaultPrice),
      );
      if (next.length > 1000) return false;
      if (next.length) {
        notify(0);
        void save({ rows: next, key: crypto.randomUUID(), reason: "Cập nhật bảng giá" });
      }
      return true;
    },
    panel: (
      <>
        {marker.panel}
        {pending?.busy ? (
          <p role="status">Đang lưu…</p>
        ) : pending ? (
          <Button onClick={() => void save(pending)}>Thử lại cùng yêu cầu</Button>
        ) : (
          saved > 0 && <p role="status">Đã lưu {saved} thay đổi giá.</p>
        )}
        {error && (
          <p role="alert">
            {error instanceof AdminHttpError && error.status === 409
              ? "Giá đã thay đổi. Kiểm tra lại trước khi sửa."
              : lookupError(error, "Không thể lưu bảng giá.").message}
          </p>
        )}
      </>
    ),
  };
}
