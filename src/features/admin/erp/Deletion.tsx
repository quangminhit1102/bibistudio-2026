import { deletionContext as context, useDeletion, type Kind, type Target } from "./useDeletion";
import {
  useContext,
  useRef,
  useState,
  useLayoutEffect,
  type ComponentProps,
  type ReactNode,
} from "react";
import { Trash2, TriangleAlert } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useAdmin } from "../services/context";
import { Modal, Button } from "../shared/ui/primitives";
import { DataTable } from "../shared/tables/data-table";
import "./workspace.css";

const labels = {
  items: "sản phẩm",
  customers: "khách hàng",
  orders: "phiếu",
  receipts: "bản ghi nhập kho",
  adjustments: "bản ghi điều chỉnh",
};
type Detail = Target & {
  name: string;
  code: string | null;
  block: string | null;
  stock?: string;
  orders?: number;
  subtotal?: string;
  total?: string;
  vat?: string;
  status?: number;
  visible?: boolean;
};
export type Review = { hold?: string; token: string; details: Detail[] };
function number(value: string) {
  const [integer, decimal] = value.split(".");
  const fraction = decimal?.replace(/0+$/, "");
  return integer.replace(/\B(?=(\d{3})+(?!\d))/g, ".") + (fraction ? "," + fraction : "");
}
function Effect({ row: r }: { row: Detail }) {
  const code = r.code?.match(/^ERP-[a-f0-9-]{36}$/i)
    ? "KH-" + r.code.slice(4, 12).toUpperCase()
    : r.code;
  const posted = r.status === 1 && r.visible === true;
  const state =
    r.status === 0 ? "Bản nháp" : r.status === 2 ? "Đã hủy" : posted ? "Đã xác nhận" : "Đã ẩn";
  return (
    <article>
      <div className="erp-delete-name">
        <strong>{r.name}</strong>
        {code && <span>{code}</span>}
      </div>
      {r.kind === "orders" && <p className="erp-delete-state">{state}</p>}
      {r.block ? (
        <p role="alert" className="a-error">
          {r.block}
        </p>
      ) : r.kind === "orders" ? (
        posted && r.total != null ? (
          <>
            <div className="erp-delete-value">
              Tổng tiền gồm VAT <b>{number(r.total)} ₫</b>
            </div>
            {r.subtotal != null && (
              <div className="erp-delete-value">
                Giảm doanh thu trước VAT <b>{number(r.subtotal)} ₫</b>
              </div>
            )}
            {r.vat != null && (
              <div className="erp-delete-value">
                Thuế VAT <b>{number(r.vat)} ₫</b>
              </div>
            )}
            <div className="erp-delete-value">
              Số đơn đã bán <b>giảm 1</b>
            </div>
          </>
        ) : (
          <p>Không thay đổi doanh thu và số đơn đã bán.</p>
        )
      ) : (
        <>
          {r.stock != null && (
            <div className="erp-delete-value">
              Tồn kho <b>{number(r.stock)} → 0</b>
            </div>
          )}
          {!!r.orders && <p>Giữ nguyên {r.orders} phiếu liên quan.</p>}
        </>
      )}
    </article>
  );
}
export function DeleteDialog({
  rows,
  data,
  busy = false,
  error = "",
  onCancel,
  onConfirm,
}: {
  rows: Target[];
  data?: Review;
  busy?: boolean;
  error?: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const blocked = error || data?.hold || data?.details.some((r) => r.block);
  const title = rows.length + " " + labels[rows[0].kind];
  const saving = busy && !!data;
  return (
    <Modal
      open
      className="erp-direct"
      initialFocus={cancel}
      title={blocked ? "Chưa thể xóa " + title : "Xóa " + title + "?"}
      description={
        rows[0].kind === "orders"
          ? "Chỉ xóa phiếu đã chọn. Không hoàn hàng vào kho. Tồn kho giữ nguyên."
          : rows[0].kind === "receipts" || rows[0].kind === "adjustments"
            ? "Xóa khỏi lịch sử. Số dư và sổ kho giữ nguyên. Không thể khôi phục."
            : "Chỉ xóa khỏi danh mục kinh doanh. Các phiếu vẫn được giữ nguyên."
      }
      onOpenChange={(open) => {
        if (!open && !saving) onCancel();
      }}
    >
      <div className="erp-delete-list">
        {busy && !data && <p role="status">Đang kiểm tra dữ liệu…</p>}
        {(error || data?.hold) && (
          <p className="a-error" role="alert">
            {error || data?.hold}
          </p>
        )}
        {data?.details.map((row) => (
          <Effect key={row.id} row={row} />
        ))}
      </div>
      <footer>
        {data && !blocked && (
          <p className="erp-delete-alert">
            <TriangleAlert size={17} aria-hidden />
            Không thể hoàn tác sau khi xóa.
          </p>
        )}
        <div className="a-actions">
          <Button ref={cancel} disabled={saving} onClick={onCancel}>
            Quay lại
          </Button>
          {data?.token && !blocked && (
            <Button variant="destructive" disabled={busy} onClick={onConfirm}>
              <Trash2 size={16} aria-hidden />
              {saving ? "Đang xóa…" : "Xóa vĩnh viễn"}
            </Button>
          )}
        </div>
      </footer>
    </Modal>
  );
}

export function DeleteButton({ target }: { target: Target }) {
  const [action] = useDeletion(target);
  return action ? (
    <Button className="erp-delete-trigger" onClick={action.onSelect}>
      {action.icon}{" "}
      {target.kind === "receipts" || target.kind === "adjustments" ? "Xóa lịch sử" : "Xóa phiếu"}
    </Button>
  ) : null;
}

export function DeleteTable<T extends { id: string }>({
  kind,
  revision,
  selectionActions,
  ...props
}: ComponentProps<typeof DataTable<T>> & {
  kind?: Kind;
  revision?: (row: T) => number;
  selectionActions?: (rows: T[], clear: () => void) => ReactNode;
}) {
  const start = useContext(context);
  const items = props.result.items;
  const [picked, setPicked] = useState<{ items: T[]; selection: Record<string, boolean> }>();
  const selection = picked?.items === items ? picked.selection : {};
  const selected = items.filter((row) => selection[row.id]);
  const allowed = !!(
    (start || selectionActions) &&
    kind &&
    revision &&
    !props.error &&
    !props.loading
  );
  return (
    <>
      {allowed && !!selected.length && (
        <div className="a-actions erp-delete-selection">
          <span role="status">
            {selected.length > 25
              ? "Chỉ chọn tối đa 25 dòng mỗi lần."
              : "Đã chọn " + selected.length + " " + labels[kind]}
          </span>
          <Button onClick={() => setPicked(undefined)}>Bỏ chọn</Button>
          {selected.length <= 25 && selectionActions?.(selected, () => setPicked(undefined))}
          {start && (
            <Button
              variant="destructive"
              disabled={selected.length > 25}
              onClick={() =>
                start(selected.map((row) => ({ kind, id: row.id, revision: revision(row) })))
              }
            >
              <Trash2 size={16} aria-hidden /> Xóa ({selected.length})
            </Button>
          )}
        </div>
      )}
      <DataTable<T>
        {...props}
        selectable={allowed}
        hideSelectionSummary={!!selectionActions}
        selection={allowed ? selection : {}}
        onSelectionChange={(selection) => setPicked({ items, selection })}
      />
    </>
  );
}

export function DeletionProvider({
  children,
  onRemoved,
  disabled = false,
}: {
  children: ReactNode;
  onRemoved?: (ids: string[]) => void;
  disabled?: boolean;
}) {
  const { session, http } = useAdmin();
  const cache = useQueryClient();
  const admin = !disabled && session?.kind === "http" && session.principal.fullAccess;
  const [review, setReview] = useState<{ rows: Target[]; data?: Review; error?: string }>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    cancel();
    return () => active.current?.abort();
  }, [admin, session?.userId]);
  function cancel() {
    active.current?.abort();
    active.current = null;
    setReview(undefined);
    setBusy(false);
  }
  async function run(rows: Target[], data?: Review) {
    if (!admin || active.current || !rows.length || rows.length > 25) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setNotice("");
    setReview({ rows, data });
    try {
      const request = <T,>() =>
        http!.request<T>("/api/erp/records/direct", {
          method: "POST",
          retryOnUnauthorized: false,
          body: data ? { rows, token: data.token } : { rows },
          signal: controller.signal,
        });
      if (!data) {
        const preview = await request<Review>();
        if (controller.signal.aborted) return;
        if (
          !preview.token ||
          preview.details.length !== rows.length ||
          !rows.every((r) =>
            preview.details.some(
              (d) => r.kind === d.kind && r.id === d.id && r.revision === d.revision,
            ),
          )
        )
          throw new Error("Dữ liệu đã thay đổi. Hãy tải lại.");
        setReview({ rows, data: preview });
      } else {
        const result = await request<{ saved: boolean }>();
        if (!result.saved) throw new Error("Hãy tải lại để kiểm tra kết quả.");
        if (!controller.signal.aborted) {
          setReview(undefined);
          setNotice("Đã xóa " + rows.length + " " + labels[rows[0].kind] + ".");
          onRemoved?.(rows.map((r) => r.id));
        }
        for (const area of ["erp", "sales"])
          void cache.invalidateQueries({ queryKey: ["bibi-admin", area] });
      }
    } catch (e) {
      if (!controller.signal.aborted)
        setReview({
          rows,
          error: e instanceof Error ? e.message : "Hãy tải lại để kiểm tra kết quả.",
        });
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <context.Provider value={admin ? (rows) => void run(rows) : null}>
      {notice && <p role="status">{notice}</p>}
      {children}
      {admin && review && (
        <DeleteDialog
          {...review}
          busy={busy}
          onCancel={cancel}
          onConfirm={() => void run(review.rows, review.data)}
        />
      )}
    </context.Provider>
  );
}
