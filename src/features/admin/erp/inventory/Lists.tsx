import { useDeletion } from "../useDeletion";
import { DeletionProvider } from "../Deletion";
import { PageCsv } from "../PageCsv";
import { ServerTable } from "../ServerTable";
import { pagingParams } from "../paging";
import { useState, type ReactNode } from "react";
import {
  ChevronLeft,
  ChevronRight,
  FilterX,
  RefreshCw,
  BookOpen,
  SlidersHorizontal,
} from "lucide-react";
import { ActionMenu, Button } from "../../shared/ui/primitives";
import { day, num } from "../sales/model";
import {
  band,
  states,
  identity,
  useInventory,
  useRead,
  endpoint,
  errorText,
  thresholds,
  type Page,
  type Filter,
  type Sku,
  type Pin,
  type Kind,
  type Movement,
  type Slip,
  type Summary,
} from "./model";

export function Failure({ error, retry }: { error: Error; retry: () => void }) {
  return (
    <div role="alert">
      {errorText(error)}{" "}
      <Button onClick={retry}>
        <RefreshCw size={16} /> Thử lại
      </Button>
    </div>
  );
}
export function Results<T>({
  path,
  offset,
  change,
  table,
  render,
}: {
  path: string;
  offset: number;
  change: (n: number) => void;
  table?: (data: Page<T>) => ReactNode;
  render?: (rows: T[]) => ReactNode;
}) {
  const query = useRead<Page<T>>(path);
  if (query.isPending) return <p role="status">Đang tải…</p>;
  if (query.isError) return <Failure error={query.error} retry={() => query.refetch()} />;
  if (table) return table(query.data);
  const { rows, more } = query.data;
  return (
    <>
      {rows.length ? render?.(rows) : <p role="status">Không có kết quả phù hợp.</p>}
      {(offset > 0 || more) && (
        <div className="erp-tools">
          <Button disabled={!offset} onClick={() => change(offset - 25)}>
            <ChevronLeft size={16} /> Trang trước
          </Button>
          <span>Trang {offset / 25 + 1}</span>
          <Button disabled={!more} onClick={() => change(offset + 25)}>
            Trang sau <ChevronRight size={16} />
          </Button>
        </div>
      )}
    </>
  );
}
type ListProps = { filter: Filter; set: (f: Filter) => void; open: (p: Pin) => void };
export function Search({
  filter,
  set,
  kind,
}: {
  filter: Filter;
  set: (f: Filter) => void;
  kind?: "receipt" | "adjustment";
}) {
  return (
    <div className="erp-tools stock-filters">
      <label>
        {kind ? "Tìm phiếu" : "Tìm sản phẩm"}
        <input
          type="search"
          maxLength={191}
          placeholder={kind ? "Mã phiếu, ghi chú, lý do" : "Tên, mã vạch, mã gốc"}
          value={filter.q}
          onChange={(e) => set({ ...filter, q: e.target.value, offset: 0 })}
        />
      </label>
      {kind && (
        <label>
          Trạng thái
          <select
            value={filter.status ?? ""}
            onChange={(e) => set({ ...filter, status: e.target.value, offset: 0 })}
          >
            <option value="">Tất cả</option>
            {Object.entries(states).map(
              ([key, label]) =>
                (kind === "receipt" || key !== "draft") && (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ),
            )}
          </select>
        </label>
      )}
      {!kind && (
        <>
          <label>
            Trạng thái SKU
            <select
              value={filter.state ?? ""}
              onChange={(e) => set({ ...filter, state: e.target.value, offset: 0 })}
            >
              <option value="">Tất cả</option>
              <option value="active">Hoạt động</option>
              <option value="inactive">Ngừng dùng</option>
            </select>
          </label>
          <label>
            Từ ngày ghi sổ
            <input
              type="date"
              max={filter.to}
              value={filter.from ?? ""}
              onChange={(e) => set({ ...filter, from: e.target.value, offset: 0 })}
            />
          </label>
          <label>
            Đến ngày ghi sổ
            <input
              type="date"
              min={filter.from}
              value={filter.to ?? ""}
              onChange={(e) => set({ ...filter, to: e.target.value, offset: 0 })}
            />
          </label>
        </>
      )}
      {(filter.q || filter.status || filter.state || filter.from || filter.to) && (
        <Button onClick={() => set({ q: "", offset: 0, columns: filter.columns })}>
          <FilterX size={16} /> Xóa bộ lọc
        </Button>
      )}
    </div>
  );
}
function params(f: Filter) {
  return new URLSearchParams({
    q: f.q,
    ...pagingParams(f),
    ...(f.from ? { from: f.from } : {}),
    ...(f.to ? { to: f.to } : {}),
    ...(f.state ? { state: f.state } : {}),
    ...(f.status ? { status: f.status } : {}),
  });
}
function DocumentMenu({ row, view }: { row: Summary; view: () => void }) {
  const actions = useDeletion({
    kind: row.kind === "receipt" ? "receipts" : "adjustments",
    id: row.id,
    revision: row.currentRevision,
  });
  return (
    <ActionMenu
      label={"Thao tác " + row.code}
      items={[
        { label: "Xem phiếu", icon: <BookOpen size={16} />, onSelect: view },
        ...(row.imported ? [] : actions.map((a) => ({ ...a, label: "Xóa lịch sử" }))),
      ]}
    />
  );
}
export function Documents({
  filter,
  set,
  open,
  kind,
  history,
}: { kind: Kind; history?: string } & ListProps) {
  const path = endpoint(kind) + (history ? "/" + history + "/versions" : "") + "?" + params(filter);
  return (
    <div className="stock-card">
      <DeletionProvider disabled={!!history}>
        {history ? <h2>Lịch sử phiên bản</h2> : <Search filter={filter} set={set} kind={kind} />}
        <Results<Summary>
          path={path}
          offset={filter.offset}
          change={(offset) => set({ ...filter, offset })}
          table={(data) => (
            <ServerTable<Summary>
              data={data}
              filter={filter}
              change={(next) => set({ ...filter, ...next })}
              columns={[
                {
                  accessorKey: "code",
                  header: "Mã phiếu",
                  enableHiding: false,
                  cell: ({ row: { original: r } }) => (
                    <strong>
                      {r.code}
                      {r.imported ? " · Excel" : ""}
                    </strong>
                  ),
                },
                { accessorKey: "day", header: "Ngày", cell: ({ row }) => day(row.original.day) },
                {
                  accessorKey: "revision",
                  header: "Phiên bản",
                  cell: ({ row: { original: r } }) => (
                    <>
                      Lần {r.revision}
                      {history && <small>{dateTime(r.posted)}</small>}
                    </>
                  ),
                },
                {
                  accessorKey: "status",
                  header: "Trạng thái",
                  cell: ({ row: { original: r } }) => (
                    <>
                      {states[r.status]}
                      {r.nonPosting ? " · Không ghi kho" : ""}
                    </>
                  ),
                },
                {
                  accessorKey: "actor",
                  header: "Người ghi",
                  enableSorting: false,
                  cell: ({ row: { original: r } }) => (
                    <>
                      {r.actorIsLive ? "Tên hiện tại: " : ""}
                      {r.actor}
                      <small>{r.reason}</small>
                    </>
                  ),
                },
                {
                  id: "actions",
                  header: "Thao tác",
                  enableHiding: false,
                  cell: ({ row: { original: r } }) =>
                    history ? (
                      <Button onClick={() => open({ id: r.id, kind, revision: r.revision })}>
                        Xem lần {r.revision}
                      </Button>
                    ) : (
                      <DocumentMenu row={r} view={() => open({ id: r.id, kind })} />
                    ),
                },
              ]}
            />
          )}
        />
      </DeletionProvider>
    </div>
  );
}
const labels = { empty: "Hết", low: "Sắp hết", medium: "Vừa", high: "Nhiều" };
export function Balance({ value }: { value: string }) {
  const level = band(value);
  return (
    <span className={"stock-band " + level}>
      <b>{num(value)}</b> {value.startsWith("-") ? "Âm" : labels[level]}
    </span>
  );
}
export function Inventory({
  filter,
  set,
  ledger,
  adjust,
  readOnly,
}: Omit<ListProps, "open"> & {
  ledger: (s: Sku) => void;
  readOnly?: boolean;
  adjust: (s: Sku) => void;
}) {
  const { can } = useInventory();
  return (
    <div className="stock-card erp-compact-list">
      <Search filter={filter} set={set} />
      <details>
        <summary>Quy ước số dư</summary>
        {filter.from || filter.to
          ? "Tồn đầu + Nhập − Bán + Điều chỉnh = Tồn cuối kỳ (ngày ghi sổ, giờ Việt Nam). Số dư là tồn hiện tại."
          : "Nhập − Bán + Điều chỉnh = Tồn ERP."}{" "}
        Không tính mã chỉ báo cáo. Hết ≤ 0 · Sắp hết ≤ {num(String(thresholds[0]))} · Vừa ≤{" "}
        {num(String(thresholds[1]))} · Nhiều trên mức này.
      </details>
      <Results<Sku>
        path={"/stock?" + params(filter)}
        offset={filter.offset}
        change={(offset) => set({ ...filter, offset })}
        table={(data) => (
          <>
            <PageCsv<Sku>
              resource="stock"
              path={"stock?" + params(filter)}
              fields={{
                Mã: (r) => r.code,
                "Sản phẩm": (r) => r.name,
                "Đơn vị": (r) => r.unit,
                ...(filter.from || filter.to
                  ? { "Tồn đầu": (r: Sku) => r.opening, "Tồn cuối": (r: Sku) => r.closing }
                  : {}),
                Nhập: (r) => r.received,
                Bán: (r) => r.sold,
                "Điều chỉnh": (r) => r.adjusted,
                "Số dư": (r) => r.onHand,
              }}
            />
            <ServerTable<Sku>
              data={data}
              filter={filter}
              change={(next) => set({ ...filter, ...next })}
              columns={[
                {
                  accessorKey: "name",
                  header: "Sản phẩm",
                  enableHiding: false,
                  size: 220,
                  cell: ({ row: { original: s } }) => (
                    <>
                      <strong>{identity(s)}</strong>
                      {!s.active ? " Ngừng dùng" : ""}
                      {!!s.aliases.length && <small>Mã gốc: {s.aliases.join(", ")}</small>}
                    </>
                  ),
                },
                { accessorKey: "code", header: "Mã", cell: ({ row }) => row.original.code || "-" },
                {
                  accessorKey: "unit",
                  header: "Đơn vị",
                  cell: ({ row }) => row.original.unit || "-",
                },
                ...(filter.from || filter.to
                  ? [
                      {
                        accessorKey: "opening",
                        header: "Tồn đầu",
                        enableSorting: false,
                        accessorFn: (s: Sku) => num(s.opening ?? "0"),
                      },
                    ]
                  : []),
                {
                  accessorKey: "received",
                  header: "Nhập",
                  enableSorting: false,
                  cell: ({ row }) => num(row.original.received),
                },
                {
                  accessorKey: "sold",
                  header: "Bán",
                  enableSorting: false,
                  cell: ({ row }) => num(row.original.sold),
                },
                {
                  accessorKey: "adjusted",
                  header: "Điều chỉnh kho",
                  enableSorting: false,
                  cell: ({ row }) => num(row.original.adjusted),
                },
                ...(filter.from || filter.to
                  ? [
                      {
                        accessorKey: "closing",
                        header: "Tồn cuối",
                        enableSorting: false,
                        accessorFn: (s: Sku) => num(s.closing ?? "0"),
                      },
                    ]
                  : []),
                {
                  accessorKey: "onHand",
                  header: "Số dư",
                  cell: ({ row }) => <Balance value={row.original.onHand} />,
                },
                {
                  id: "actions",
                  header: "Thao tác",
                  size: 220,
                  enableHiding: false,
                  cell: ({ row: { original: s } }) => (
                    <div className="stock-actions">
                      {!readOnly && s.active && can("adjust") && (
                        <Button size="sm" variant="outline" onClick={() => adjust(s)}>
                          <SlidersHorizontal size={16} /> Điều chỉnh
                        </Button>
                      )}
                      <ActionMenu
                        label={"Thao tác " + s.name}
                        items={[
                          {
                            label: "Sổ kho",
                            icon: <BookOpen size={16} />,
                            onSelect: () => ledger(s),
                          },
                          ...(!readOnly && s.active && can("adjust")
                            ? [
                                {
                                  label: "Điều chỉnh",
                                  icon: <SlidersHorizontal size={16} />,
                                  onSelect: () => adjust(s),
                                },
                              ]
                            : []),
                        ]}
                      />
                    </div>
                  ),
                },
              ]}
            />
          </>
        )}
      />
    </div>
  );
}
function dateTime(v: string) {
  return day(v.slice(0, 10)) + " " + v.slice(11);
}
export function Ledger({ sku, open }: { sku: Sku; open: ListProps["open"] }) {
  const [offset, set] = useState(0);
  const history = useInventory().can("history");
  return (
    <div className="stock-card">
      <h2>{identity(sku)}</h2>
      <small>
        Theo thứ tự ghi sổ · Giờ Việt Nam · Dữ liệu Excel chỉ đối soát tồn cuối, không xác nhận tồn
        quá khứ.
      </small>
      <Results<Movement>
        path={`/stock-movements?itemId=${sku.id}&offset=${offset}`}
        offset={offset}
        change={set}
        render={(rows) =>
          rows.map((r) => (
            <div key={r.id} className="stock-row">
              <div>
                <strong>
                  {{ receipt: "Nhập", adjustment: "Điều chỉnh", sale: "Bán" }[r.kind]} · {r.code}
                </strong>
                <small>Ghi sổ {dateTime(r.posted)}</small>
                <small>Ngày nghiệp vụ {day(r.occurred.slice(0, 10))}</small>
              </div>
              <div>
                {num(r.before)} → <strong>{num(r.after)}</strong> (
                {r.delta.startsWith("-") ? "" : "+"}
                {num(r.delta)})
                <small>
                  {r.reason} · {r.actor}
                </small>
              </div>
              {r.kind !== "sale" && (
                <Button
                  onClick={() => {
                    if (r.kind !== "sale")
                      open({
                        kind: r.kind,
                        id: r.documentId,
                        ...(history ? { revision: r.revision } : {}),
                      });
                  }}
                >
                  {history ? "Xem lần " + r.revision : "Xem phiếu hiện tại"}
                </Button>
              )}
            </div>
          ))
        }
      />
    </div>
  );
}
export function Detail({
  pin,
  open,
  start,
  readOnly,
}: {
  pin: Pin;
  open: ListProps["open"];
  readOnly?: boolean;
  start: (s: Slip, action: "edit" | "confirm" | "void" | "reverse") => void;
}) {
  const { can } = useInventory();
  const [history, set] = useState<Filter>();
  const q = useRead<Slip>(
    endpoint(pin.kind) + "/" + pin.id + (pin.revision ? "?revision=" + pin.revision : ""),
  );
  if (q.isPending) return <p role="status">Đang tải…</p>;
  if (q.isError) return <Failure error={q.error} retry={() => q.refetch()} />;
  const d = q.data,
    receipt = d.kind === "receipt";
  return (
    <>
      <div className="stock-card">
        <div className="erp-tools">
          <h2>{d.code}</h2>
          <b>
            {states[d.status]} · Lần {d.revision}
          </b>
        </div>
        <p>
          {day(d.day)} · {d.actorIsLive ? "Tên hiện tại: " : ""}
          {d.actor} · {d.reason}
        </p>
        {d.notes && <p>{d.notes}</p>}
        {d.imported && <p>Chứng từ Excel · Chỉ đối soát tồn cuối.</p>}
        {d.lines.map((l, i) => (
          <div className="stock-row" key={i}>
            <strong>
              {i + 1}. {identity(l)}
            </strong>
            <span>
              {!receipt && d.direction === -1 ? "−" : ""}
              {num(l.qty)} {l.unit}
            </span>
            {l.rawKey && <small>Mã gốc: {l.rawKey}</small>}
            {l.nonPosting && <strong>Chỉ làm bằng chứng · Không ghi kho</strong>}
          </div>
        ))}
        <div className="erp-tools">
          {pin.revision ? (
            <Button onClick={() => open({ id: d.id, kind: d.kind })}>Về bản hiện tại</Button>
          ) : (
            <>
              {!readOnly && receipt && d.status === "draft" && (
                <>
                  {!d.imported && can("update_receipt") && (
                    <Button onClick={() => start(d, "edit")}>Sửa nháp</Button>
                  )}
                  {can("confirm") && (
                    <Button variant="primary" onClick={() => start(d, "confirm")}>
                      Xác nhận nhập
                    </Button>
                  )}
                </>
              )}
              {!readOnly && d.status !== "void" && can("void") && (receipt || can("adjust")) && (
                <Button
                  variant="destructive"
                  onClick={() => start(d, receipt ? "void" : "reverse")}
                >
                  {receipt ? "Hủy phiếu" : "Đảo điều chỉnh"}
                </Button>
              )}
            </>
          )}
          {can("history") && (
            <Button onClick={() => set(history ? undefined : { q: "", offset: 0 })}>
              {history ? "Đóng lịch sử" : "Lịch sử"}
            </Button>
          )}
        </div>
      </div>
      {history && (
        <Documents history={pin.id} kind={pin.kind} filter={history} set={set} open={open} />
      )}
    </>
  );
}
