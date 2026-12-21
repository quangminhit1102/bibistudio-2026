import { useSaveMarker } from "../useSaveMarker";
import { useRef, useState } from "react";
import { useQuery, skipToken, useQueryClient } from "@tanstack/react-query";
import { useAdmin } from "../../services/context";
import { Modal, Button } from "../../shared/ui/primitives";
import { AdminHttpError, allowRefresh, lookupError } from "../../../../lib/admin-http";
import { sku, customerLabel, money, source, same, type Draft, type Edit } from "./model";
import { PriceInput, Reason } from "./fields";
import { Undo2, Redo2 } from "lucide-react";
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
  const opener = useRef<HTMLElement | null>(null);
  const draftKey = ["bibi-admin", "price-draft", ...queryKey.slice(2)];
  type Staged = Pick<Review, "rows" | "reason"> & { past: Draft[][]; future: Draft[][] };
  const { data: staged } = useQuery<Staged | null>({
    queryKey: draftKey,
    queryFn: skipToken,
    gcTime: Infinity,
  });
  const { rows, reason } = staged ?? { rows: [], reason: "" };
  const { past, future } = staged ?? { past: [], future: [] };
  function stage(next: Draft[], note = reason) {
    cache.setQueryData(draftKey, {
      rows: next,
      reason: note,
      past: next === rows ? past : [...past.slice(-49), rows],
      future: next === rows ? future : [],
    });
    notify(0);
  }
  function travel(redo: boolean) {
    const next = (redo ? future : past).at(-1);
    if (!enabled || pending || !next) return;
    cache.setQueryData(draftKey, {
      rows: next,
      reason,
      past: redo ? [...past, rows] : past.slice(0, -1),
      future: redo ? future.slice(0, -1) : [...future, rows],
    });
    fail(undefined);
  }
  const removeButtons = useRef(new Map<Draft, HTMLButtonElement>());
  const [edit, select] = useState<Edit>();
  const [review, confirm] = useState<Review>();
  const [error, fail] = useState<Error>();
  const [saved, notify] = useState(0);
  const [collapsed, collapse] = useState(false);
  const marker = useSaveMarker("prices", !!pending);
  const current = pending ?? review;
  const find = (edit: Edit) => rows.find((row) => same(row, edit));
  const stale = error instanceof AdminHttpError && error.status === 409;
  function check(next: Draft[], note = reason) {
    if (!edit && document.activeElement instanceof HTMLElement)
      opener.current = document.activeElement;
    collapse(false);
    fail(undefined);
    confirm({ rows: next, reason: note.trim(), key: crypto.randomUUID() });
  }
  async function save(command: Review) {
    const live = () => cache.getQueryData<Pending | null>(queryKey);
    const previous = live();
    if (!enabled || previous?.busy || previous?.key !== pending?.key || stale) return;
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
      confirm(undefined);
      cache.setQueryData(draftKey, null);
      notify(n);
      void cache.invalidateQueries({ queryKey: ["bibi-admin", "erp"] });
    } catch (e) {
      if (live()?.key !== command.key) return;
      if (
        e instanceof AdminHttpError &&
        e.status < 500 &&
        ![408, 429].includes(e.status) &&
        (!previous || e.status === 409 || !allowRefresh(e))
      ) {
        collapse(false);
        marker.clear(command.key);
        cache.setQueryData(queryKey, null);
        if (!allowRefresh(e)) {
          cache.setQueryData(draftKey, null);
          confirm(undefined);
          if (e.status !== 401) void cache.invalidateQueries({ queryKey: ["bibi-admin", "erp"] });
        } else {
          stage(command.rows, command.reason);
          confirm(command);
        }
        fail(e);
      } else {
        cache.setQueryData(queryKey, { ...command, busy: false });
      }
    }
  }
  const problem =
    error instanceof AdminHttpError
      ? (error.details as { index?: number; current?: string })
      : undefined;
  const message = error && (
    <p role="alert">
      {stale
        ? error instanceof AdminHttpError && error.code.startsWith("OPERATION_")
          ? "Không thể xác minh kết quả. Kiểm tra lịch sử trước khi sửa tiếp."
          : "Dữ liệu đã thay đổi. Tải lại và kiểm tra các ô trước khi sửa tiếp."
        : error.message === "FULL"
          ? "Tối đa 50 ô thay đổi."
          : lookupError(error, "Không thể lưu bảng giá. Kiểm tra dữ liệu và quyền truy cập.")
              .message}
    </p>
  );
  const panel = marker.blocked
    ? marker.panel
    : enabled && (
        <>
          {marker.panel}
          {!current && (
            <div className="erp-tools price-actions">
              <Button variant="outline" disabled={!past.length} onClick={() => travel(false)}>
                <Undo2 size={16} />
                Hoàn tác
              </Button>
              <Button variant="outline" disabled={!future.length} onClick={() => travel(true)}>
                <Redo2 size={16} />
                Làm lại
              </Button>
              {rows.length > 0 ? (
                <>
                  <strong>{rows.length} thay đổi chưa lưu</strong>
                  <Button onClick={() => stage([])}>Hủy thay đổi</Button>
                  <Button variant="primary" onClick={() => check(rows)}>
                    Xem bản nháp ({rows.length}/50)
                  </Button>
                </>
              ) : (
                <span>Chưa có thay đổi</span>
              )}
            </div>
          )}
          {!!saved && <p role="status">Đã lưu {saved} thay đổi giá.</p>}
          {!current && message}
          {pending && collapsed && (
            <Button onClick={() => collapse(false)}>Kiểm tra yêu cầu đang chờ</Button>
          )}
          {edit && (
            <PriceInput
              edit={edit}
              initial={find(edit)?.price}
              reason={reason}
              fallback={find({ item: edit.item })?.price ?? edit.item.defaultPrice}
              close={() => select(undefined)}
              apply={(price, review, note) => {
                const next = rows.filter((r) => !same(r, edit));
                if (price !== "0" || edit.cell?.price) next.push({ ...edit, price });
                stage(next, note);
                select(undefined);
                fail(undefined);
                if (review && next.length) check(next, note);
              }}
            />
          )}
          {current && !collapsed && (
            <Modal
              open
              returnFocus={opener}
              title="Xác nhận thay đổi"
              description="Lưu tất cả cùng lúc. Nếu một ô đã thay đổi, không ô nào được lưu."
              onOpenChange={(v) => {
                if (!v) {
                  if (pending) collapse(true);
                  else confirm(undefined);
                }
              }}
            >
              <div className="erp-panel erp-prices">
                {current.rows.map((row, index) => {
                  const { item, customer, cell, price } = row;
                  const fallback =
                    current.rows.find((r) => r.item.id === item.id && !r.customer)?.price ??
                    item.defaultPrice;
                  return (
                    <div key={item.id + ":" + customer?.id}>
                      <strong>
                        {sku(item)} · {customerLabel(customer)}
                      </strong>
                      <p>
                        {source(cell?.price)} {money(cell?.price ?? item.defaultPrice)} →{" "}
                        {customer ? source(price) : "Mặc định"}{" "}
                        {money(price === "0" ? fallback : price)}
                      </p>
                      {problem?.index === index && (
                        <strong className="price-conflict">
                          Ô xung đột · Hiện tại:{" "}
                          {problem.current ? money(problem.current) : "Không còn khả dụng"}
                        </strong>
                      )}
                      {!pending && (
                        <Button
                          aria-label={"Bỏ ô này · " + sku(item) + " · " + customerLabel(customer)}
                          ref={(node) => {
                            if (node) removeButtons.current.set(row, node);
                            else removeButtons.current.delete(row);
                          }}
                          onClick={() => {
                            const next = current.rows.filter((r) => r !== row);
                            stage(next, current.reason);
                            if (next.length) {
                              removeButtons.current
                                .get(next[Math.min(index, next.length - 1)])
                                ?.focus();
                              confirm({ ...current, rows: next, key: crypto.randomUUID() });
                            } else confirm(undefined);
                            fail(undefined);
                          }}
                        >
                          Bỏ ô này
                        </Button>
                      )}
                    </div>
                  );
                })}
                {pending ? (
                  <p>Lý do: {pending.reason}</p>
                ) : (
                  <Reason
                    value={current.reason}
                    onChange={(value) => {
                      stage(current.rows, value);
                      confirm({ ...current, reason: value });
                    }}
                  />
                )}
                {pending && !pending.busy && (
                  <p role="alert">Chưa rõ kết quả. Thử lại cùng yêu cầu để tránh lưu trùng.</p>
                )}
                {message}
                <div className="erp-tools">
                  {!pending && (
                    <Button
                      onClick={() => {
                        confirm(undefined);
                        if (stale)
                          void cache.invalidateQueries({ queryKey: ["bibi-admin", "erp"] });
                      }}
                    >
                      {stale ? "Tải lại và giữ bản nháp" : "Tiếp tục sửa"}
                    </Button>
                  )}
                  <Button
                    variant="primary"
                    disabled={!current.reason.trim() || stale}
                    loading={pending?.busy}
                    onClick={() => void save({ ...current, reason: current.reason.trim() })}
                  >
                    {pending ? (pending.busy ? "Đang lưu…" : "Thử lại cùng yêu cầu") : "Lưu"}
                  </Button>
                </div>
              </div>
            </Modal>
          )}
        </>
      );
  return {
    find,
    rows,
    travel,
    batch: (changes: Draft[]) => {
      if (!enabled || pending || marker.blocked) return false;
      const next = rows.filter((r) => !changes.some((d) => same(d, r)));
      for (const d of changes) {
        const original = find(d) ?? d;
        const before = d.customer ? (original.cell?.price ?? "0") : original.item.defaultPrice;
        if (money(d.price) !== money(before)) next.push({ ...original, price: d.price });
      }
      if (next.length > 50) return false;
      if (next.length || rows.length) stage(next);
      fail(undefined);
      return true;
    },
    enabled,

    locked: !!pending || marker.blocked,
    panel,
    select: (row: Edit) => {
      if (rows.length >= 50 && !find(row)) {
        fail(new Error("FULL"));
        return;
      }
      opener.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      notify(0);
      select(row);
      collapse(false);
    },
  };
}
