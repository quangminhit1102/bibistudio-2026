import { ListFilter, ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAdmin } from "../../services/context";
import { Modal, Button, ErrorState, Skeleton } from "../../shared/ui/primitives";
import { lookupError } from "../../../../lib/admin-http";
import { sku, customerLabel, money, type Entry, type Edit } from "./model";
export function PriceHistory({ edit, close }: { edit?: Edit; close: () => void }) {
  const { http, session } = useAdmin();
  const [filters, set] = useState({ q: "", actor: "", day: "" });
  const [offset, page] = useState(0);
  const params = new URLSearchParams({
    ...(edit ? { itemId: edit.item.id } : {}),
    ...(edit?.customer ? { customerId: edit.customer.id } : {}),
    ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v)),
    offset: String(offset),
  });
  const data = useQuery({
    queryKey: ["bibi-admin", "erp", session?.userId, "price-history", params.toString()],
    queryFn: ({ signal }) =>
      http!.request<{ history: Entry[]; more: boolean }>("/api/erp/prices/history?" + params, {
        signal,
        retryOnUnauthorized: false,
      }),
    retry: false,
    gcTime: 0,
  });
  const groups = new Map<string, Entry[]>();
  data.data?.history.forEach((entry, i) => {
    const key = entry.batch ?? "single" + i;
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  });
  function time(value: string) {
    const date = new Date(value?.replace(" ", "T").replace(/Z?$/, "Z"));
    return Number.isNaN(+date)
      ? "-"
      : date.toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
  }
  return (
    <Modal
      placement="right"
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
      className="erp-price-history"
      title="Lịch sử thay đổi"
      description={
        (edit ? sku(edit.item) + " · " + customerLabel(edit.customer) : "Mọi lần lưu") +
        " · Giờ Việt Nam"
      }
    >
      <div className="erp-price-log erp-panel">
        <form
          className="erp-tools"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            set({
              q: String(f.get("q")),
              day: String(f.get("day")),
              actor: String(f.get("actor")),
            });
            page(0);
          }}
        >
          <input
            name="q"
            aria-label="Tìm lịch sử"
            placeholder="Sản phẩm, khách, lý do"
            maxLength={100}
          />
          <input name="actor" aria-label="Người sửa" placeholder="Người sửa" maxLength={100} />
          <input type="date" name="day" aria-label="Ngày lưu" />
          <Button type="submit">
            <ListFilter size={16} aria-hidden /> Lọc lịch sử
          </Button>
        </form>
        {data.isPending ? (
          <Skeleton />
        ) : data.error ? (
          <ErrorState error={lookupError(data.error)} onRetry={() => void data.refetch()} />
        ) : (
          <>
            {data.data.history.length
              ? Array.from(groups, ([key, group]) => (
                  <details key={key} open>
                    <summary>
                      <strong>
                        {group[0].actor ?? "Không rõ người sửa"} · {time(group[0].created)} ·{" "}
                        {group.length} thay đổi
                      </strong>
                    </summary>
                    <small>{group[0].reason}</small>
                    {group.map((h, i) => (
                      <p key={i}>
                        {h.name} {h.barcode ?? h.skuCode} ·{" "}
                        {h.customerName
                          ? [h.code, h.customerName].filter(Boolean).join(" · ")
                          : "Giá mặc định"}
                        <br />
                        {money(h.beforePrice)} → {money(h.afterPrice)}
                      </p>
                    ))}
                  </details>
                ))
              : "Chưa có thay đổi."}
            {(offset > 0 || data.data.more) && (
              <div className="erp-tools">
                <Button disabled={!offset} onClick={() => page(offset - 50)}>
                  <ChevronLeft size={16} aria-hidden /> Trước
                </Button>
                Trang {offset / 50 + 1}
                <Button disabled={!data.data.more} onClick={() => page(offset + 50)}>
                  <ChevronRight size={16} aria-hidden /> Sau
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
