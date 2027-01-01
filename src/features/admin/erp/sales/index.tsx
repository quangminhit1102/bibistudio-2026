import { BatchStatus } from "./BatchStatus";
import { Impact } from "./Impact";
import { DeleteButton, DeletionProvider } from "../Deletion";
import { PageCsv } from "../PageCsv";
import { SheetImport } from "../sheet-import";
import { ServerTable } from "../ServerTable";
import { pagingParams, type Paging } from "../paging";
import { useDeletion } from "../useDeletion";
import { SaleBadge } from "./SaleBadge";
import { ActionMenu } from "../../shared/ui/primitives";
import { Undo2, Plus, Pencil, Copy, Printer, Ban, FileText, RefreshCw } from "lucide-react";
import { CustomerEditorPaused } from "../../shell/editor-gate";
import { useContext, useEffect, useRef, useState } from "react";
import { PrintEditor } from "../../sales/components/slip-print";
import { site } from "@/platform/site";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useUnsavedChanges } from "../../shared/forms/unsaved-guard";
import { Button, Modal } from "../../shared/ui/primitives";
import { AdminHttpError } from "../../../../lib/admin-http";
import {
  actions,
  day,
  errorText,
  money,
  num,
  payload,
  state,
  useSales,
  type Action,
  type Command,
  type Mode,
  type Order,
  type Page,
  type Pin,
  type Preview,
  type Slip,
} from "./model";
import { Document } from "./Paper";
import { Editor } from "./Editor";
import { CustomerFilter } from "./CustomerFilter";
import "../workspace.css";
import "./sales.css";

type Pending = { command: Command; busy: boolean };
type Review = { command: Command; data: Preview };
const reads = {
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  gcTime: 0,
} as const;
type QuickAction = "edit" | "clone" | "void" | "unvoid" | "print";
type QuickSelect = (row: Order, action: QuickAction) => void;
function OrderMenu({ row, run }: { row: Order; run: QuickSelect }) {
  const { can } = useSales();
  const deletion = useDeletion({ kind: "orders", id: row.id, revision: row.revision });
  const options = [
    { action: "edit", label: "Chỉnh sửa", icon: <Pencil size={16} /> },
    { action: "void", label: "Hủy phiếu", icon: <Ban size={16} /> },
    { action: "unvoid", label: "Bỏ hủy", icon: <Undo2 size={16} /> },
    { action: "clone", label: "Nhân bản", icon: <Copy size={16} /> },
    { action: "print", label: "In A4", icon: <Printer size={16} /> },
  ] as const;
  const items = options
    .filter(
      ({ action }) =>
        can(action) &&
        (action === "unvoid"
          ? row.status === "void"
          : row.status !== "void" || action === "clone" || action === "print"),
    )
    .map(({ action, label, icon }) => ({ label, icon, onSelect: () => run(row, action) }));
  return items.length || deletion.length ? (
    <ActionMenu
      label={"Thao tác " + row.code}
      items={[...items, ...deletion.map((d) => ({ ...d, label: "Xóa phiếu" }))]}
    />
  ) : null;
}
function Orders({
  run,
  history,
  select,
  active = true,
}: {
  run?: QuickSelect;
  active?: boolean;
  history?: string;
  select: (s: Order) => void;
}) {
  const { key, api, can } = useSales();
  const [message, report] = useState("");
  const batch = !history && active && run && ["confirm", "void", "unhide"].some(can);
  const [q, search] = useState(""),
    [status, filter] = useState("all"),
    [paging, setPaging] = useState<Paging>({ offset: 0 }),
    [criteria, setCriteria] = useState({ vat: "", from: "", to: "", customerId: "" });
  const page = (offset: number) => setPaging({ ...paging, offset });
  function update(field: keyof typeof criteria, value: string) {
    setCriteria({ ...criteria, [field]: value });
    page(0);
  }
  const path =
    (history ? "/" + history + "/versions" : "") +
    "?" +
    new URLSearchParams({
      q,
      status,
      ...pagingParams(paging),
      ...Object.fromEntries(Object.entries(criteria).filter(([, v]) => v)),
    });
  const result = useQuery({
    enabled: active,
    queryKey: [...key, path],
    queryFn: ({ signal }) => api<Page<Order>>(path, undefined, signal),
    ...reads,
  });
  useEffect(() => {
    if (active && paging.offset > 0 && result.isSuccess && !result.data.rows.length) {
      setPaging((previous) => ({
        ...previous,
        offset: Math.max(0, previous.offset - (previous.limit ?? 25)),
      }));
    }
  }, [active, paging.offset, result.isSuccess, result.data]);
  return (
    <div className="sale-card erp-compact-list">
      {history ? (
        <h2>Lịch sử phiên bản</h2>
      ) : (
        <div className="erp-tools sale-filters">
          <label>
            Tìm phiếu
            <input
              type="search"
              placeholder="Mã phiếu, mã nhóm Excel hoặc tên khách"
              value={q}
              maxLength={100}
              onChange={(e) => {
                search(e.target.value);
                page(0);
              }}
            />
          </label>
          <CustomerFilter onChange={(id) => update("customerId", id)} />
          <label>
            Trạng thái
            <select
              value={status}
              onChange={(e) => {
                filter(e.target.value);
                page(0);
              }}
            >
              {Object.entries({
                all: "Tất cả",
                draft: "Nháp",
                confirmed: "Đã xác nhận",
                hidden: "Đã ẩn",
                void: "Đã hủy",
              }).map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Từ ngày
            <input
              type="date"
              value={criteria.from}
              max={criteria.to || undefined}
              onChange={(e) => update("from", e.target.value)}
            />
          </label>
          <label>
            Đến ngày
            <input
              type="date"
              value={criteria.to}
              min={criteria.from || undefined}
              onChange={(e) => update("to", e.target.value)}
            />
          </label>
          <label>
            VAT
            <select
              aria-label="Lọc VAT"
              value={criteria.vat}
              onChange={(e) => update("vat", e.target.value)}
            >
              <option value="">Tất cả</option>
              <option value="yes">Có VAT</option>
              <option value="no">Không</option>
            </select>
          </label>
        </div>
      )}
      {result.isPending ? (
        <p role="status">Đang tải phiếu…</p>
      ) : result.error ? (
        <p role="alert">
          {errorText(result.error)}{" "}
          <Button variant="outline" onClick={() => result.refetch()}>
            <RefreshCw size={16} />
            Thử lại
          </Button>
        </p>
      ) : (
        <>
          {!history && (
            <PageCsv<Order>
              resource="sales"
              path={"sales-orders" + path}
              fields={{
                "Mã phiếu": (r) => r.code,
                Ngày: (r) => r.day,
                "Khách hàng": (r) => r.name,
                "Trạng thái": state,
                VAT: (r) => (r.vat ? (r.vatRate ?? 8) + "%" : "Không"),
                "Tổng tiền": (r) => r.total,
              }}
            />
          )}
          {message && <p role="status">{message}</p>}
          <ServerTable<Order>
            selectionActions={
              batch
                ? (rows, clear) => <BatchStatus rows={rows} clear={clear} report={report} />
                : undefined
            }
            orderRevision={history ? undefined : (s) => s.revision}
            filter={paging}
            change={setPaging}
            data={result.data}
            columns={[
              {
                accessorKey: "code",
                header: history ? "Phiên bản" : "Mã phiếu",
                enableSorting: !history,
                enableHiding: false,
                cell: ({ row: { original: s } }) => (
                  <Button variant="outline" onClick={() => select(s)}>
                    <FileText size={16} aria-hidden />
                    {history ? "Lần " + s.revision : s.code}
                  </Button>
                ),
              },
              {
                accessorKey: "day",
                header: "Ngày",
                enableSorting: !history,
                cell: ({ row: { original: s } }) => (
                  <span className="sale-date">
                    {history && s.createdAt
                      ? new Date(s.createdAt.replace(" ", "T") + "Z").toLocaleString("vi-VN", {
                          timeZone: "Asia/Ho_Chi_Minh",
                        })
                      : day(s.day)}
                  </span>
                ),
              },
              {
                accessorKey: "name",
                header: "Khách hàng",
                size: 220,
                enableSorting: !history,
                cell: ({ row: { original: s } }) => (
                  <>
                    {s.name}
                    {history && (
                      <small>
                        {s.actor} · {s.reason}
                      </small>
                    )}
                  </>
                ),
              },
              {
                accessorKey: "status",
                header: "Trạng thái",
                enableSorting: !history,
                cell: ({ row: { original: s } }) => (
                  <SaleBadge status={s.status} visible={s.visible} />
                ),
              },
              {
                accessorKey: "vat",
                header: "VAT",
                enableSorting: !history,
                cell: ({ row }) => (row.original.vat ? (row.original.vatRate ?? 8) + "%" : "Không"),
              },
              {
                accessorKey: "total",
                header: "Tổng tiền",
                enableSorting: false,
                cell: ({ row }) => <b>{money(row.original.total)}</b>,
              },
              ...(run
                ? [
                    {
                      id: "actions",
                      header: "Thao tác",
                      enableHiding: false,
                      enableSorting: false,
                      cell: ({ row }: { row: { original: Order } }) => (
                        <OrderMenu row={row.original} run={run} />
                      ),
                    },
                  ]
                : []),
            ]}
          />
        </>
      )}
    </div>
  );
}
export function Sales() {
  const { workspaceKey } = useSales();
  return <SalesWorkspace key={workspaceKey} />;
}
function SalesWorkspace() {
  const paused = useContext(CustomerEditorPaused);
  const { key, can, api, recoveryKey } = useSales();
  const [marker, mark] = useState(() => {
    try {
      return sessionStorage.getItem(recoveryKey);
    } catch {
      return null;
    }
  });
  const [checked, setChecked] = useState<"missing" | "restricted">();
  const [manual, setManual] = useState(false);
  const [verified, setVerified] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [discard, askDiscard] = useState(false);
  const cache = useQueryClient(),
    recovery = [...key, "pending"];
  const { data: pending } = useQuery<Pending | null>({
    queryKey: recovery,
    queryFn: skipToken,
    gcTime: Infinity,
  });
  const [pin, open] = useState<{ id: string; revision?: number } | undefined>(() => {
      const id =
        typeof window === "undefined"
          ? null
          : new URLSearchParams(window.location.search).get("record");
      return id && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id) ? { id } : undefined;
    }),
    [editor, edit] = useState<{ mode: Mode; base?: Slip }>(),
    [history, versions] = useState(false);
  const mode = editor?.mode;
  const [review, show] = useState<Review>(),
    [reason, note] = useState(""),
    [acknowledged, acknowledge] = useState(false),
    [basis, accept] = useState(false);
  const [busy, wait] = useState(false),
    [error, fail] = useState<unknown>(),
    [retry, retain] = useState<Command>();
  const [printFailed, failed] = useState(false),
    [paper, render] = useState<{ slip: Slip; preview: boolean }>(),
    [notice, notify] = useState("");
  const title = useRef<HTMLHeadingElement>(null),
    alert = useRef<HTMLDivElement>(null);
  const detail = useQuery({
    queryKey: [...key, "detail", pin],
    queryFn: pin
      ? ({ signal }) =>
          api<Slip>(
            "/" + pin.id + (pin.revision ? "?revision=" + pin.revision : ""),
            undefined,
            signal,
          )
      : skipToken,
    ...reads,
  });
  const order = editor?.base ?? detail.data;
  const current = order && order.currentRevision === order.revision;
  const shortage = review?.data.stock.some((s) => s.requiresOverride);
  const unresolved = !!marker || !!pending;
  const blocked = paused || busy || !!pending?.busy;
  const guard = useUnsavedChanges(dirty || !!reason || unresolved);
  function leaveEditor() {
    askDiscard(false);
    setDirty(false);
    clear();
    edit(undefined);
  }
  const alertText = error ? errorText(error) : "";
  useEffect(() => {
    title.current?.focus();
  }, [pin, mode, review]);
  useEffect(() => {
    if (error || (pending && !pending.busy)) alert.current?.focus();
  }, [error, pending]);
  function clear() {
    note("");
    show(undefined);
    fail(undefined);
    retain(undefined);
    acknowledge(false);
    accept(false);
    failed(false);
    notify("");
    render(undefined);
  }
  function go(next?: { id: string; revision?: number }) {
    leaveEditor();
    open(next);
    versions(false);
  }
  async function preview(command: Command, quick = false) {
    clear();
    if (command === retry) note(reason);
    wait(true);
    try {
      const data = await api<Preview>("/preview", command);
      if (
        quick &&
        command.confirmNow &&
        !data.changeBasis &&
        data.negativeReview &&
        data.stock.some((row) => row.requiresOverride)
      ) {
        await submit({ ...command, allowNegative: true, negativeReview: data.negativeReview });
      } else if (quick && !data.changeBasis && !data.stock.some((row) => row.requiresOverride)) {
        await submit(command);
      } else show({ data, command });
    } catch (e) {
      fail(e);
      retain(command);
    } finally {
      wait(false);
    }
  }
  function command(action: Action): Command {
    return {
      action,
      key: crypto.randomUUID(),
      reason: actions[action],
      ...(order && action !== "create" ? { id: order.id, revision: order.revision } : {}),
    };
  }
  function forget() {
    sessionStorage.removeItem(recoveryKey);
    setChecked(undefined);
    setManual(false);
    setVerified(false);
    mark(null);
    cache.setQueryData(recovery, null);
  }
  function saved(pin: Pin) {
    if (
      typeof pin?.id !== "string" ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(pin.id) ||
      !Number.isSafeInteger(pin.revision) ||
      pin.revision < 1
    )
      throw new Error("Kết quả lưu phiếu không hợp lệ.");
    forget();
    void cache.invalidateQueries({ queryKey: ["bibi-admin"], refetchType: "none" });
    go(pin);
    notify("Đã lưu · Lần " + pin.revision);
  }
  async function reconcile() {
    if (!marker || busy || pending?.busy) return;
    setChecked(undefined);
    wait(true);
    fail(undefined);
    try {
      const result = await api<{ saved: Pin | null }>("/reconcile", { key: marker });
      if (result.saved === null) setChecked("missing");
      else saved(result.saved);
    } catch (e) {
      if (
        e instanceof AdminHttpError &&
        (e.status === 403 || e.code === "OPERATION_RESULT_EXPIRED")
      )
        setChecked("restricted");
      fail(e);
    } finally {
      wait(false);
    }
  }
  async function submit(cmd: Command) {
    if (cache.getQueryData<Pending>(recovery)?.busy) return;
    if (unresolved && (checked !== "missing" || pending?.command !== cmd || marker !== cmd.key))
      return;
    setChecked(undefined);
    try {
      const prior = sessionStorage.getItem(recoveryKey);
      if (prior && prior !== cmd.key) {
        mark(prior);
        return;
      }
      sessionStorage.setItem(recoveryKey, cmd.key);
    } catch {
      notify("Không thể lưu mã tra cứu. Cho phép lưu trữ trong thẻ này trước khi gửi.");
      return;
    }
    mark(cmd.key);
    cache.setQueryData(recovery, { command: cmd, busy: true });
    fail(undefined);
    try {
      saved(await api<Pin>("", cmd));
    } catch (e) {
      if (
        !(e instanceof AdminHttpError) ||
        e.status >= 500 ||
        e.status === 408 ||
        e.status === 401 ||
        pending ||
        ["OPERATION_RESULT_EXPIRED", "OPERATION_INCOMPLETE", "IDEMPOTENCY_CONFLICT"].includes(
          e.code,
        )
      ) {
        go();
        const denied = e instanceof AdminHttpError && [401, 403].includes(e.status);
        cache.setQueryData(recovery, denied ? null : { command: cmd, busy: false });
        if (e instanceof AdminHttpError) fail(e);
        return;
      }
      forget();
      clear();
      fail(e);
      retain(cmd);
    }
  }
  async function quickAction(row: Order, action: QuickAction) {
    if (blocked || unresolved || pin || mode || !can(action)) return;
    clear();
    wait(true);
    try {
      const slip = await api<Slip>(
        "/" + row.id + (action === "print" ? "/print?revision=" + row.revision : ""),
      );
      if (
        slip.id !== row.id ||
        slip.revision !== row.revision ||
        (action !== "print" && slip.currentRevision !== row.revision)
      ) {
        await cache.invalidateQueries({ queryKey: key });
        throw new Error("Phiếu đã thay đổi. Hãy kiểm tra lại.");
      }
      if (action === "print") render({ slip, preview: false });
      else if (action === "void" || action === "unvoid") {
        open({ id: row.id });
        await preview({
          action,
          id: row.id,
          revision: row.revision,
          reason: actions[action],
          key: crypto.randomUUID(),
        });
      } else edit({ mode: action, base: slip });
    } catch (e) {
      fail(e);
    } finally {
      wait(false);
    }
  }
  async function print(draftCommand?: Command) {
    wait(true);
    failed(false);
    fail(undefined);
    try {
      const previewCommand = draftCommand ?? review?.command;
      const slip = previewCommand
        ? await api<Slip>("/preview?print=1", previewCommand)
        : await api<Slip>("/" + order!.id + "/print?revision=" + order!.revision);
      render({ slip, preview: !!previewCommand });
    } catch (e) {
      render(undefined);
      failed(true);
      fail(e);
    } finally {
      wait(false);
    }
  }
  const issue = error instanceof AdminHttpError ? error : undefined;
  const priceChanges =
    issue?.code === "PRICE_CHANGED" && Array.isArray(issue.details) ? issue.details : [];
  const action = review?.command.action;
  const actionLabel = review?.command.confirmNow ? "Tạo phiếu" : action && actions[action];
  const heading = review
    ? "Xem lại phiếu"
    : mode
      ? { create: "Lập phiếu bán", edit: "Chỉnh sửa phiếu", clone: "Nhân bản phiếu" }[mode]
      : order
        ? order.code
        : "Phiếu mua hàng";
  let printPanel = null;
  if (paper && can("print")) {
    const s = paper.slip;
    printPanel = (
      <PrintEditor
        billing={s.invoice}
        initial={{
          company: s.company || site.company?.legalName || site.name,
          companyAddress: site.company?.address ?? "",
          phone: site.contact?.phone ?? "",
          title: "PHIẾU GIAO HÀNG",
          customer: s.name,
          customerAddress: s.address ?? "",
          date: s.day,
          number: s.code ?? "",
          vat: s.vat,
          vatRate: String(s.vatRate ?? 8),
          receiverRole: "Người nhận hàng",
          receiverName: "",
          issuerRole: "Người lập phiếu",
          issuerName: "",
          signatureHint: "Ký và ghi rõ họ tên",
          items: s.lines.map((l, i) => ({
            id: String(i),
            productId: l.itemId ?? "",
            code: l.barcode ?? "",
            name: l.name,
            unit: l.unit ?? "",
            quantity: l.qty,
            price: l.price,
          })),
        }}

        order={{
          subtotal: s.subtotal,
          vatAmount: s.vatAmount,
          total: s.total,
          words: s.words,
          amounts: s.lines.map((l) => l.amount ?? "—"),
        }}
        warnings={[]}
        onClose={() => render(undefined)}
      />
    );
  }
  const printButton = can("print") && (
    <Button variant="outline" onClick={() => print()}>
      {printFailed ? "Thử in lại" : review ? "In nháp" : "In A4"}
    </Button>
  );
  const workspace = (
    <section hidden={!!printPanel} className="erp-panel sales" aria-busy={busy || pending?.busy}>
      <div className="erp-tools">
        <div className="erp-detail-heading">
          <h1 ref={title} tabIndex={-1}>
            {heading}
          </h1>
          {order && !mode && !review && !detail.error && (
            <SaleBadge status={order.status} visible={order.visible} />
          )}
        </div>
        {!pin && !mode && !unresolved && !busy && !paused && (
          <SheetImport
            kind="sales"
            onSuccess={() => void cache.invalidateQueries({ queryKey: key })}
          />
        )}
        {!pin && !mode && !unresolved && can("create") && (
          <Button
            variant="primary"
            disabled={paused}
            onClick={() => {
              clear();
              edit({ mode: "create" });
            }}
          >
            <Plus size={16} aria-hidden /> Lập phiếu
          </Button>
        )}
        {pin && !mode && !review && (
          <Button variant="outline" disabled={busy || paused} onClick={() => go()}>
            Danh sách
          </Button>
        )}
      </div>
      {(discard || guard.status === "blocked") && (
        <Modal
          open
          title={unresolved ? "Chưa xác nhận kết quả lưu" : "Bỏ thay đổi chưa lưu?"}
          description={
            unresolved
              ? "Mã tra cứu được giữ trong thẻ này. Kiểm tra kết quả trước khi lập lại."
              : "Nội dung đang chỉnh sửa sẽ không được lưu."
          }
          onOpenChange={(open) => {
            if (!open) {
              askDiscard(false);
              if (guard.status === "blocked") guard.reset();
            }
          }}
        >
          <div className="a-dialog-body erp-tools">
            <Button
              onClick={() => {
                askDiscard(false);
                if (guard.status === "blocked") guard.reset();
              }}
            >
              Ở lại
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (guard.status === "blocked") guard.proceed();
                else leaveEditor();
              }}
            >
              {unresolved ? "Vẫn rời trang" : "Bỏ thay đổi"}
            </Button>
          </div>
        </Modal>
      )}
      {notice && <p role="status">{notice}</p>}
      {unresolved && (
        <div className="sale-card" role="alert" ref={alert} tabIndex={-1}>
          {pending?.busy ? (
            "Đang lưu…"
          ) : (
            <>
              <b>Chưa rõ kết quả. Chỉ tra cứu, không lập lại phiếu.</b>
              {pending && (
                <p>
                  {actions[pending.command.action]} · {pending.command.reason}
                </p>
              )}
              {checked === "missing" && (
                <p>Máy chủ chưa ghi nhận lệnh. Lệnh có thể vẫn đang xử lý.</p>
              )}
              {checked === "restricted" && (
                <p>Không thể lấy kết quả. Tra cứu danh sách và đối chiếu với quản lý.</p>
              )}
              <div className="erp-tools">
                <Button disabled={paused || busy} onClick={reconcile}>
                  Kiểm tra kết quả
                </Button>
                {pending && checked === "missing" && (
                  <Button disabled={paused || busy} onClick={() => submit(pending.command)}>
                    Thử lại lệnh cũ
                  </Button>
                )}
                {checked && (
                  <Button
                    variant="outline"
                    disabled={paused || busy}
                    onClick={() => setManual(true)}
                  >
                    Đối soát thủ công
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      )}
      {manual && (
        <Modal
          open
          title="Kết thúc đối soát thủ công?"
          description="Lệnh ban đầu vẫn có thể hoàn tất. Chỉ bỏ mã tra cứu khi đã xác minh kết quả với quản lý. Không gửi lại lệnh."
          onOpenChange={(open) => {
            setManual(open);
            setVerified(false);
          }}
        >
          <div className="a-dialog-body sale-card">
            <label>
              <input
                type="checkbox"
                checked={verified}
                onChange={(e) => setVerified(e.target.checked)}
              />{" "}
              Tôi đã kiểm tra và xác minh kết quả, không cần gửi lại.
            </label>
            <div className="erp-tools">
              <Button
                onClick={() => {
                  setManual(false);
                  setVerified(false);
                }}
              >
                Tiếp tục tra cứu
              </Button>
              <Button
                variant="destructive"
                disabled={!verified}
                onClick={() => {
                  forget();
                  go();
                  void cache.invalidateQueries({ queryKey: key });
                  notify("Đã kết thúc đối soát. Không gửi lại lệnh.");
                }}
              >
                Kết thúc đối soát
              </Button>
            </div>
          </div>
        </Modal>
      )}
      {!!error && (
        <div className="sale-warning" ref={alert} role="alert" tabIndex={-1}>
          {alertText}
          {priceChanges.map((r, i) => (
            <p key={i}>
              {r.name}: {money(r.old)} → {r.current ? money(r.current) : "Không còn giá"}
            </p>
          ))}
          {retry && issue?.code === "PRICE_CHANGED" && (
            <Button
              disabled={busy || paused}
              onClick={() => preview({ ...retry, keepPrices: true, key: crypto.randomUUID() })}
            >
              Giữ giá đã chụp
            </Button>
          )}
          {retry && issue?.code === "STOCK_CONFLICT" && (
            <>
              {Array.isArray(issue.details) &&
                issue.details.map((row) => (
                  <p key={row.itemId}>
                    {row.name}: tồn {num(row.before)} → {num(row.after)}
                  </p>
                ))}
              <Button disabled={busy || paused} onClick={() => preview(retry)}>
                Cập nhật tồn và xem lại
              </Button>
            </>
          )}
          {retry && !issue && (
            <Button disabled={busy || paused} onClick={() => preview(retry)}>
              Xem lại
            </Button>
          )}
          {retry && pin && issue?.status === 409 && (
            <Button
              variant="outline"
              disabled={busy || paused}
              onClick={() => {
                go({ id: pin.id });
                void detail.refetch();
              }}
            >
              Bỏ thay đổi và tải lại
            </Button>
          )}
        </div>
      )}
      <fieldset disabled={blocked} hidden={!!pending?.busy}>
        <div hidden={!!pin || !!mode}>
          <Orders
            run={unresolved || blocked ? undefined : quickAction}
            active={!pin && !mode}
            select={(s) => go({ id: s.id })}
          />
        </div>
        {pin && detail.isPending && <p role="status">Đang tải chi tiết…</p>}
        {pin && detail.error && (
          <p role="alert">
            {errorText(detail.error)} <Button onClick={() => detail.refetch()}>Thử lại</Button>
          </p>
        )}
        {order && !detail.error && !mode && !review && (
          <>
            <div className="erp-tools">
              <b>Lần {order.revision}</b>
              {!current && (
                <Button variant="outline" onClick={() => go({ id: order.id })}>
                  Mở bản hiện tại
                </Button>
              )}
              {!unresolved && current && order.status !== "void" && (
                <>
                  {order.status === "draft" && can("confirm") && (
                    <Button variant="primary" onClick={() => preview(command("confirm"), true)}>
                      Xác nhận bán
                    </Button>
                  )}
                  {can("edit") && (
                    <Button
                      variant="outline"
                      onClick={() => {
                        clear();
                        edit({ mode: "edit", base: order });
                      }}
                    >
                      Chỉnh sửa
                    </Button>
                  )}
                  {order.status === "confirmed" && !order.visible && can("unhide") && (
                    <Button variant="outline" onClick={() => preview(command("unhide"))}>
                      Hiện lại
                    </Button>
                  )}
                  {can("void") && (
                    <Button variant="outline" onClick={() => preview(command("void"))}>
                      Hủy phiếu
                    </Button>
                  )}
                </>
              )}
              {!unresolved && current && order.status === "void" && can("unvoid") && (
                <Button variant="primary" onClick={() => preview(command("unvoid"))}>
                  <Undo2 size={16} />
                  Bỏ hủy
                </Button>
              )}
              {!unresolved && can("clone") && (
                <Button
                  variant="outline"
                  onClick={() => {
                    clear();
                    edit({ mode: "clone", base: order });
                  }}
                >
                  {order.status === "void" ? "Tạo nháp mới từ phiếu đã hủy" : "Nhân bản"}
                </Button>
              )}
              {can("history") && (
                <Button
                  variant="outline"
                  aria-expanded={history}
                  onClick={() => versions(!history)}
                >
                  Lịch sử
                </Button>
              )}
              {current && (
                <DeleteButton target={{ kind: "orders", id: order.id, revision: order.revision }} />
              )}
              {printButton}
            </div>
            {history && (
              <Orders history={order.id} select={(s) => go({ id: s.id, revision: s.revision })} />
            )}
            <Document slip={order} />
          </>
        )}
        {mode && (
          <div hidden={!!review}>
            <Editor
              mode={mode}
              onChange={() => {
                setDirty(true);
                fail(undefined);
                retain(undefined);
              }}
              order={order}
              back={() => (dirty ? askDiscard(true) : leaveEditor())}
              review={(form, intent) =>
                intent === "print"
                  ? print({ ...command(mode), form: payload(form) })
                  : preview(
                      {
                        ...command(mode),
                        form: payload(form),
                        ...(intent === "issue"
                          ? { confirmNow: true, reason: "Tạo phiếu bán" }
                          : {}),
                      },
                      intent !== "review",
                    )
              }
            />
          </div>
        )}
        {review && action && (
          <>
            <Document slip={review.data} preview />
            <Impact data={review.data} />
            {action === "unvoid" && (
              <p>
                Giữ mã phiếu và lịch sử. Trạng thái sau khi bỏ hủy là{" "}
                <strong>{state(review.data)}</strong>.
              </p>
            )}
            <div className="sale-card">
              <h2>{actionLabel}</h2>
              {action === "void" && (
                <p className="sale-warning">
                  Phiếu đã bán sẽ được loại khỏi báo cáo và hoàn số lượng thực xuất. Có thể bỏ hủy
                  trên phiếu gốc.
                </p>
              )}
              {review.command.keepPrices && (
                <p className="sale-warning">Giữ giá đã chụp, không dùng giá mới từ bảng giá.</p>
              )}
              {review.data.changeBasis && (
                <label>
                  <input
                    type="checkbox"
                    checked={basis}
                    onChange={(e) => accept(e.target.checked)}
                  />{" "}
                  Xác nhận đổi cơ sở tính hai báo cáo
                </label>
              )}
              {shortage && (
                <label>
                  <input
                    type="checkbox"
                    checked={acknowledged}
                    onChange={(e) => acknowledge(e.target.checked)}
                  />{" "}
                  Vẫn bán đủ số lượng, chỉ trừ tối đa tồn hiện có.
                </label>
              )}
              {action === "void" && (
                <label>
                  Lý do
                  <input
                    value={reason}
                    maxLength={500}
                    onChange={(e) => note(e.target.value)}
                    required
                    placeholder="Bắt buộc"
                  />
                </label>
              )}
              <div className="erp-tools">
                <Button variant="outline" onClick={clear}>
                  Quay lại
                </Button>
                {printButton}
                <Button
                  variant={action === "void" ? "destructive" : "primary"}
                  disabled={
                    (action === "void" && !reason.trim()) ||
                    (shortage && !acknowledged) ||
                    (review.data.changeBasis && !basis)
                  }
                  onClick={() =>
                    submit({
                      ...review.command,
                      reason:
                        reason.trim() ||
                        review.command.reason +
                          (acknowledged ? " · Đã xác nhận số lượng thiếu" : ""),
                      allowNegative: acknowledged,
                      negativeReview: acknowledged ? review.data.negativeReview : undefined,
                      ...(review.command.form ? { acceptBasis: basis } : {}),
                    })
                  }
                >
                  {actionLabel}
                </Button>
              </div>
            </div>
          </>
        )}
      </fieldset>
    </section>
  );
  return (
    <DeletionProvider disabled={unresolved || blocked} onRemoved={() => go()}>
      {workspace}
      {printPanel}
    </DeletionProvider>
  );
}
