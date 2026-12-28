import { createContext, useContext, useState, useRef, useEffect, type ReactNode } from "react";
import { Trash2, Trash, Undo2 } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useAdmin } from "../services/context";
import { Modal, Button } from "../shared/ui/primitives";
type Target = { kind: "customers" | "items"; id: string; revision: number };
type Row = Target & { name: string; code: string | null; deleted: string };
type Mode = "trash" | "restore" | "purge";
type Review = {
  hold?: string;
  backup?: { id: string; revision: string } | null;
  drafts?: { id: string; code: string; revision: number }[];
  token: string;
  details: (Target & {
    name: string;
    code: string | null;
    cells: number;
    versions: number;
    block: string;
  })[];
};
const titles = { trash: "Xóa", restore: "Khôi phục", purge: "Xóa vĩnh viễn" };
const context = createContext<null | ((mode: Mode, rows: Target[]) => void)>(null);
export function useDeletion(row: Target) {
  const start = useContext(context);
  const { session } = useAdmin();
  if (!start || session?.kind !== "http") return [];
  const actions: Mode[] = ["trash"];
  return actions.map((mode) => ({
    label: titles[mode],
    onSelect: () => start(mode, [row]),
    danger: true,
    icon: mode === "trash" ? <Trash2 size={16} /> : <Trash size={16} />,
  }));
}
const path = "/api/erp/records/";
function display(code: string | null) {
  return code?.match(/^ERP-[a-f0-9-]{36}$/i) ? "KH-" + code.slice(4, 12).toUpperCase() : code;
}
export function DeletionProvider({
  children,
  manage = false,
  onRemoved,
}: {
  manage?: boolean;
  children: ReactNode;
  onRemoved?: (ids: string[]) => void;
}) {
  const { http, session } = useAdmin();
  const cache = useQueryClient();
  const admin = session?.kind === "http" && session.principal.fullAccess;
  const [review, setReview] = useState<{ mode: Mode; rows: Target[]; data?: Review }>();
  const [consent, agree] = useState(false);
  const [live, switchList] = useState(false);
  const [from, setFrom] = useState(""),
    [to, setTo] = useState(""),
    [batch, setBatch] = useState("");
  const [kind, filterKind] = useState(""),
    [actor, filterActor] = useState("");
  const [bin, setBin] = useState<{
    rows: Row[];
    more: boolean;
    history?: { id: string; action: string; actor: string; stamp: string; target: string }[];
    batches?: { id: string; stamp: string; action: string; total: number }[];
  }>();
  const [selected, select] = useState<Row[]>([]);
  const [page, setPage] = useState(0),
    [q, search] = useState("");
  const [error, fail] = useState(""),
    [busy, setBusy] = useState(false),
    [notice, notify] = useState("");
  const [undo, setUndo] = useState<Target[]>();
  const pending = useRef(false);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (undo) {
      const t = setTimeout(() => {
        setUndo(undefined);
        notify("");
      }, 10000);
      return () => clearTimeout(t);
    }
  }, [undo]);
  function request<T>(route: string, body: object) {
    return http!.request<T>(path + route, { method: "POST", body, retryOnUnauthorized: false });
  }
  async function run(work: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    fail("");
    notify("");
    try {
      await work();
    } catch (e) {
      fail(e instanceof Error ? e.message : "Không thể hoàn tất thao tác. Hãy tải lại.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  function load(index: number, active = live) {
    void run(async () => {
      setReview(undefined);
      switchList(active);
      setBin({ rows: [], more: false });
      select([]);
      setPage(index);
      setBin(
        await request("trash", {
          page: index,
          kind: kind || undefined,
          actor: active ? undefined : actor.trim() || undefined,
          q,
          live: active,
          from: from || undefined,
          to: to || undefined,
          batch: batch || undefined,
        }),
      );
    });
  }
  useEffect(() => {
    if (manage && admin && !bin && !review && !busy && !error) load(0, false);
  }, [manage, admin, bin, review, busy, error]);
  function start(mode: Mode, list: Target[]) {
    const rows = list.map(({ id, kind, revision }) => ({ id, kind, revision }));
    void run(async () => {
      setUndo(undefined);
      agree(false);
      setReview({ rows, mode });
      const data = await request<Review>("change", { rows, mode });
      setReview({ rows, mode, data });
    });
  }
  const linked = !!review?.data?.drafts?.length;
  function commit() {
    if (review?.mode === "purge" || review?.data?.hold || (linked && !consent)) return;
    const cmd = review?.data
      ? {
          mode: review.mode,
          rows: review.rows,
          token: review.data.token,
          ...(linked ? { cancelDrafts: true } : {}),
        }
      : undo
        ? { mode: "undo", rows: undo }
        : null;
    if (!cmd) return;
    void run(async () => {
      const result = await request<{ saved: boolean; replayed?: boolean }>("change", cmd);
      if (!result.saved) throw new Error("Hãy tải lại để kiểm tra kết quả.");
      setReview(undefined);
      setBin(undefined);
      select([]);
      setUndo(
        cmd.mode === "trash" && !linked && !result.replayed
          ? cmd.rows.map((r) => ({ ...r, revision: r.revision + 1 }))
          : undefined,
      );
      notify(
        cmd.mode === "trash"
          ? linked
            ? "Đã chuyển vào thùng rác và hủy nháp. Mở phiếu đã hủy để tạo nháp mới."
            : "Đã chuyển vào thùng rác."
          : cmd.mode === "purge"
            ? "Đã xóa vĩnh viễn."
            : cmd.mode === "undo"
              ? "Đã hoàn tác."
              : "Đã khôi phục ở trạng thái ngừng hoạt động.",
      );
      if (cmd.mode === "trash" || cmd.mode === "purge")
        onRemoved?.(cmd.rows.filter((x) => x.kind === "customers").map((x) => x.id));
      await cache.invalidateQueries({ queryKey: ["bibi-admin", "erp"] });
    });
  }
  const back = () => {
    if (!pending.current) {
      fail("");
      if (review) setReview(undefined);
      else setBin(undefined);
    }
  };
  const warning = error && (
    <p className="a-error" role="alert">
      {error}
    </p>
  );
  return (
    <context.Provider value={start}>
      <div className="a-actions" style={{ justifyContent: "flex-end", marginBottom: 8 }}>
        {!review && !bin && warning}
        {notice && <span role="status">{notice}</span>}
        {undo && (
          <Button disabled={busy} onClick={commit}>
            <Undo2 size={16} />
            Hoàn tác
          </Button>
        )}
        {admin && manage && (
          <>
            <Button disabled={busy} onClick={() => load(0, true)}>
              Xóa hàng loạt
            </Button>
            <Button onClick={() => load(0, false)} disabled={busy}>
              <Trash2 size={16} />
              Thùng rác
            </Button>
          </>
        )}
      </div>
      {children}
      {review ? (
        <Modal
          open
          initialFocus={cancel}
          title={
            titles[review.mode] +
            (review.rows.length > 1 ? " " + review.rows.length + " bản ghi" : "")
          }
          onOpenChange={(v) => {
            if (!v) back();
          }}
        >
          <div className="a-dialog-body erp-delete-body">
            {warning}
            {review.data?.details.map((x) => (
              <div key={x.kind + x.id}>
                <strong>{x.name}</strong> · {display(x.code)}
                {x.block ? (
                  <p role="alert" className="a-error">
                    {x.block}
                  </p>
                ) : review.mode === "purge" ? (
                  <p>
                    Xóa cả {x.cells} ô giá cùng lịch sử giá và {x.versions} phiên bản thông tin.
                    Nhật ký thao tác vẫn được giữ.
                  </p>
                ) : null}
              </div>
            ))}
            {review.mode === "purge" && review.data && (
              <div>
                {review.data.backup && (
                  <p>
                    Đã kiểm tra bản sao lưu ERP9 · {review.data.backup.id} · Phiên bản dữ liệu{" "}
                    {review.data.backup.revision}
                  </p>
                )}
                <p role="alert" className="a-error">
                  {review.data.hold || "Xóa vĩnh viễn đang khóa."}
                </p>
              </div>
            )}
            {linked && (
              <div>
                <strong>Phiếu nháp liên quan</strong>
                <p>{review.data?.drafts?.map((d) => d.code).join(", ")}</p>
                <label>
                  <input
                    type="checkbox"
                    checked={consent}
                    onChange={(e) => agree(e.target.checked)}
                  />{" "}
                  Đồng ý hủy {review.data?.drafts?.length} phiếu nháp. Không đổi doanh thu hoặc tồn
                  kho. Sau khi hủy chỉ có thể tạo nháp mới từ phiếu cũ.
                </label>
              </div>
            )}
            {review.data && !review.data.hold && !review.data.details.some((x) => x.block) && (
              <p>
                {
                  {
                    purge: "Không thể hoàn tác.",
                    trash: "Ẩn khỏi danh sách. Giữ giá và lịch sử giao dịch.",
                    restore:
                      "Khôi phục ở trạng thái ngừng hoạt động. Giá riêng sẽ có hiệu lực khi mở lại.",
                  }[review.mode]
                }
              </p>
            )}
            {busy && <p role="status">Đang xử lý…</p>}
            <div className="a-actions erp-delete-footer">
              <Button ref={cancel} onClick={back}>
                Quay lại
              </Button>
              {review.data && !review.data.details.some((x) => x.block) && (
                <Button
                  variant={review.mode === "restore" ? "primary" : "destructive"}
                  disabled={
                    busy ||
                    !!error ||
                    review.mode === "purge" ||
                    !!review.data.hold ||
                    (linked && !consent)
                  }
                  onClick={commit}
                >
                  {titles[review.mode]}
                </Button>
              )}
              {review.mode === "purge" && review.data && !bin && (
                <Button disabled={busy} onClick={() => start("trash", review.rows)}>
                  Xem phương án xóa mềm
                </Button>
              )}
            </div>
          </div>
        </Modal>
      ) : bin ? (
        <section className="erp-panel" aria-label={live ? "Xóa hàng loạt" : "Thùng rác"}>
          <h2>{live ? "Xóa hàng loạt" : "Khách hàng và sản phẩm đã xóa"}</h2>
          <div className="a-dialog-body erp-delete-body">
            <form
              className="a-actions"
              onSubmit={(e) => {
                e.preventDefault();
                load(0);
              }}
            >
              <select
                aria-label="Loại danh mục"
                value={kind}
                onChange={(e) => filterKind(e.target.value)}
              >
                <option value="">Tất cả danh mục</option>
                <option value="customers">Khách hàng</option>
                <option value="items">Sản phẩm</option>
              </select>
              {!live && (
                <input
                  placeholder="Người xóa"
                  aria-label="Người xóa"
                  maxLength={100}
                  value={actor}
                  onChange={(e) => filterActor(e.target.value)}
                />
              )}
              <input
                placeholder="Tên hoặc mã"
                aria-label="Tên hoặc mã"
                maxLength={100}
                value={q}
                onChange={(e) => search(e.target.value)}
              />
              <label>
                {live ? "Ngày tạo từ" : "Ngày xóa từ"}{" "}
                <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              </label>
              <label>
                đến{" "}
                <input type="date" min={from} value={to} onChange={(e) => setTo(e.target.value)} />
              </label>
              <select
                aria-label="Lần nhập Excel"
                value={batch}
                onChange={(e) => setBatch(e.target.value)}
              >
                <option value="">Tất cả nguồn</option>
                {bin.batches?.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.action === "sheet.items" ? "Sản phẩm" : "Khách hàng"} · {b.stamp} · {b.total}{" "}
                    dòng · {b.id.slice(0, 6)}
                  </option>
                ))}
              </select>
              <Button type="submit" disabled={busy}>
                Tìm
              </Button>
            </form>
            {warning}
            {busy ? "Đang tải…" : !bin.rows.length && !error ? "Không có bản ghi." : null}
            {!!bin.history?.length && (
              <details>
                <summary>Nhật ký xóa và khôi phục gần đây</summary>
                {bin.history.map((h) => (
                  <p key={h.id}>
                    {h.stamp} · {h.actor || "Tài khoản cũ"} ·{" "}
                    {h.action.startsWith("customers.") ? "Khách hàng" : "Sản phẩm"} {h.target} ·{" "}
                    {
                      (
                        {
                          trash: "Xóa mềm",
                          restore: "Khôi phục",
                          purge: "Xóa vĩnh viễn",
                          undo: "Hoàn tác",
                        } as Record<string, string>
                      )[h.action.split(".")[1]]
                    }
                  </p>
                ))}
              </details>
            )}
            {bin.rows.length > 1 && (
              <Button onClick={() => select(selected.length === bin.rows.length ? [] : bin.rows)}>
                {selected.length === bin.rows.length ? "Bỏ chọn" : "Chọn trang này"}
              </Button>
            )}
            {bin.rows.map((x) => (
              <label
                key={x.kind + x.id}
                style={{ display: "flex", gap: 10, padding: "12px 0", alignItems: "center" }}
              >
                <input
                  type="checkbox"
                  checked={selected.includes(x)}
                  onChange={(e) =>
                    select(e.target.checked ? [...selected, x] : selected.filter((y) => y !== x))
                  }
                />
                <span>
                  <b>{x.name}</b> · {display(x.code)}
                  <br />
                  {x.kind === "items" ? "Sản phẩm" : "Khách hàng"} · {x.deleted}
                </span>
              </label>
            ))}
            <div className="a-actions">
              <Button disabled={busy || !page} onClick={() => load(page - 1)}>
                Trước
              </Button>
              {page + 1}
              <Button disabled={busy || !bin.more} onClick={() => load(page + 1)}>
                Sau
              </Button>
              <Button
                disabled={!selected.length || busy}
                onClick={() => start(live ? "trash" : "restore", selected)}
              >
                {live ? "Xóa" : "Khôi phục"} ({selected.length})
              </Button>
              {!live && selected.length === 1 && (
                <Button
                  variant="destructive"
                  disabled={busy}
                  onClick={() => start("purge", selected)}
                >
                  Xóa vĩnh viễn
                </Button>
              )}
            </div>
          </div>
        </section>
      ) : null}
    </context.Provider>
  );
}

type DocumentRow = {
  id: string;
  code: string;
  state: "draft" | "void" | "archived";
  actor: string | null;
  stamp: string;
  revision: number;
};
function DocumentList({ kind }: { kind: "sales" | "receipts" }) {
  const { http } = useAdmin();
  const [filters, setFilters] = useState({ q: "", actor: "", from: "", to: "", page: 0 });
  const [form, setForm] = useState(filters);
  const [result, setResult] = useState<{ documents: DocumentRow[]; more: boolean }>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let valid = true;
    setResult(undefined);
    setError(false);
    http!
      .request<{ documents: DocumentRow[]; more: boolean }>(path + "trash", {
        method: "POST",
        retryOnUnauthorized: false,
        body: {
          ...filters,
          from: filters.from || undefined,
          to: filters.to || undefined,
          documents: kind,
        },
      })
      .then((r) => {
        if (valid) setResult(r);
      })
      .catch(() => {
        if (valid) setError(true);
      });
    return () => {
      valid = false;
    };
  }, [kind, filters, http?.request]);
  return (
    <section className="erp-panel">
      <h2>{kind === "sales" ? "Phiếu bán" : "Phiếu nhập kho"}</h2>
      <p>
        Mở phiếu để xem lịch sử và thao tác theo quyền. Phiếu đã hủy vẫn giữ nguyên lịch sử. Không
        tự ghi sổ lại.
      </p>
      <form
        className="a-actions"
        onSubmit={(e) => {
          e.preventDefault();
          setFilters({ ...form, page: 0 });
        }}
      >
        {(["q", "actor", "from", "to"] as const).map((k) => (
          <label key={k}>
            {{ q: "Mã phiếu", actor: "Người cập nhật", from: "Từ ngày", to: "Đến ngày" }[k]}{" "}
            <input
              maxLength={100}
              type={k === "from" || k === "to" ? "date" : "search"}
              value={form[k]}
              onChange={(e) => setForm({ ...form, [k]: e.target.value })}
            />
          </label>
        ))}
        <Button type="submit">Tìm kiếm</Button>
      </form>
      {error ? (
        <p role="alert">Không thể tải chứng từ. Hãy thử lại.</p>
      ) : !result ? (
        <p role="status">Đang tải…</p>
      ) : (
        <>
          {result.documents.length === 0 ? (
            <p>Không có chứng từ phù hợp.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Mã phiếu</th>
                  <th>Trạng thái</th>
                  <th>Người cập nhật</th>
                  <th>Thời gian</th>
                </tr>
              </thead>
              <tbody>
                {result.documents.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <a
                        href={
                          "/admin/erp/" +
                          (kind === "sales" ? "sales-orders" : "receipts") +
                          "?record=" +
                          encodeURIComponent(r.id)
                        }
                      >
                        {r.code}
                      </a>
                    </td>
                    <td>{{ draft: "Bản nháp", void: "Đã hủy", archived: "Lưu trữ" }[r.state]}</td>
                    <td>{r.actor || "—"}</td>
                    <td>{r.stamp}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <Button
            disabled={!filters.page}
            onClick={() => setFilters({ ...filters, page: filters.page - 1 })}
          >
            Trang trước
          </Button>{" "}
          Trang {filters.page + 1}{" "}
          <Button
            disabled={!result.more}
            onClick={() => setFilters({ ...filters, page: filters.page + 1 })}
          >
            Trang sau
          </Button>
        </>
      )}
    </section>
  );
}
export function TrashPage() {
  const [tab, setTab] = useState<"catalog" | "sales" | "receipts">("catalog");
  const { session } = useAdmin();
  if (session?.kind !== "http" || !session.principal.fullAccess)
    return <p role="alert">Chỉ quản trị viên được xem Thùng rác.</p>;
  return (
    <main className="erp-trash">
      <h1>Thùng rác</h1>
      <p>Khôi phục danh mục ở trạng thái ngừng hoạt động. Không tự động xóa vĩnh viễn.</p>
      <div className="a-actions">
        {(["catalog", "sales", "receipts"] as const).map((k) => (
          <Button key={k} aria-pressed={tab === k} onClick={() => setTab(k)}>
            {{ catalog: "Danh mục", sales: "Phiếu bán", receipts: "Nhập kho" }[k]}
          </Button>
        ))}
      </div>
      {tab === "catalog" ? (
        <DeletionProvider manage>{null}</DeletionProvider>
      ) : (
        <DocumentList key={tab} kind={tab} />
      )}
    </main>
  );
}
