import { VndInput } from "@/features/admin/shared/forms/VndInput";
import { useDeletion } from "../useDeletion";
import { DeleteTable, DeletionProvider } from "../Deletion";
import { useSaveMarker } from "../useSaveMarker";
import { SheetImport } from "../sheet-import";
import { useState, useEffect, useRef } from "react";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Plus } from "lucide-react";
import { useAdmin } from "../../services/context";
import { canCode } from "../../accounts/permissions";
import { type TableState } from "../../shared/tables/data-table";
import { Pencil, CirclePause, CirclePlay } from "lucide-react";
import {
  Badge,
  ActionMenu,
  Button,
  Card,
  Field,
  Modal,
  PageTitle,
} from "../../shared/ui/primitives";
import { makeCsv, downloadBlob } from "../../shared/lib/text";
import { AdminHttpError } from "../../../../lib/admin-http";
import "./items.css";

const labels = {
  code: "Mã SKU",
  name: "Tên sản phẩm",
  itemType: "Loại sản phẩm",
  unit: "Đơn vị",
  barcode: "Mã vạch",
  defaultPrice: "Giá mặc định",
  state: "Trạng thái",
};
const states = { active: "Hoạt động", inactive: "Ngừng", deleted: "Đã xóa" };
const actions = {
  create: "Thêm mới",
  update: "Sửa",
  deactivate: "Ngừng hoạt động",
  activate: "Kích hoạt",
};
type Item = {
  id: string;
  revision: string;
  code: string | null;
  name: string;
  barcode: string | null;
  itemType?: string;
  unit: string | null;
  defaultPrice: string;
  defaultRevision: string;
  state: keyof typeof states;
};
type Result = { items: Item[]; total: number };
type Action = keyof typeof actions;
type Edit = { action: "create" } | { action: Exclude<Action, "create">; item: Item };
type Command = {
  action: Action;
  key: string;
  id?: string;
  expectedRevision?: number;
  code?: string;
  name?: string;
  itemType?: string;
  unit?: string | null;
  barcode?: string | null;
  defaultPrice?: string;
  priceChange?: { price: string; defaultRevision: number };
};
type Pending = { body: Command; busy: boolean; edit: Edit };
const path = "/api/erp/items";
const fields = Object.keys(labels) as (keyof typeof labels)[];
const initial: TableState = {
  page: 1,
  pageSize: 20,
  search: "",
  filters: { status: "all" },
  sort: { field: "name", direction: "asc" },
};
function display(item: Item, key: keyof typeof labels) {
  if (key === "state") return states[item.state];
  if (key === "defaultPrice")
    return (
      new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 4 }).format(
        Number(item.defaultPrice),
      ) + " ₫"
    );
  return item[key] || "-";
}
function message(error: unknown) {
  if (error instanceof AdminHttpError) {
    if (error.status === 403 || error.status === 401)
      return "Bạn không còn quyền thực hiện thao tác này.";
    if (error.status < 500) return error.message;
  }
  return "Không thể kết nối máy chủ. Vui lòng thử lại.";
}

export function Items() {
  const { session, http } = useAdmin();
  if (!http || session?.kind !== "http" || !canCode(session, "sales_items.view"))
    return <p role="alert">Bạn không có quyền xem sản phẩm.</p>;
  const identity = [
    session.userId,
    session.principal.revision,
    session.principal.permissions,
    session.principal.fullAccess,
  ];
  return <ItemTable key={JSON.stringify(identity)} identity={identity} />;
}

function ItemTable({ identity }: { identity: unknown[] }) {
  const { session, http } = useAdmin();
  const cache = useQueryClient();
  const can = (action: Action | "export") => canCode(session, "sales_items." + action);
  const [state, setState] = useState(initial);
  const [edit, setEdit] = useState<Edit>();
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState("");
  const [discard, setDiscard] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [exporting, setExporting] = useState(false);
  const params = new URLSearchParams({
    page: String(state.page),
    pageSize: String(state.pageSize),
    q: state.search,
    status: state.filters.status,
    sort: state.sort?.field ?? "name",
    direction: state.sort?.direction ?? "asc",
  });
  const query = useQuery({
    queryKey: ["bibi-admin", "erp", ...identity, "items", params.toString()],
    queryFn: ({ signal }) =>
      http!.request<Result>(path + "?" + params, { signal, retryOnUnauthorized: false }),
    retry: false,
    gcTime: 0,
  });
  const total = query.data?.total;
  useEffect(() => {
    if (total !== undefined && state.page > 1 && (state.page - 1) * state.pageSize >= total)
      setState((s) => ({ ...s, page: Math.max(1, Math.ceil(total / s.pageSize)) }));
  }, [total, state.page, state.pageSize]);

  const recovery = ["bibi-admin", "item-recovery", ...identity];
  const { data: pending } = useQuery<Pending | null>({
    queryKey: recovery,
    queryFn: skipToken,
    gcTime: Infinity,
  });
  const marker = useSaveMarker("items", !!pending);
  const current = pending?.edit ?? edit;
  const item = current && current.action !== "create" ? current.item : undefined;
  const priceEditable =
    item?.state === "active" &&
    ["pricing.update", "pricing.view", "customers.view"].every((p) => canCode(session, p));
  const editing = current?.action === "create" || current?.action === "update";
  const stale =
    error instanceof AdminHttpError && error.status === 409 && error.code !== "ITEM_DUPLICATE";
  const actionTrigger = useRef<HTMLButtonElement | null>(null);
  function open(next?: Edit) {
    setEdit(next);
    setError(undefined);
    setDiscard(false);
    setDirty(false);
    setNotice("");
  }
  function cancel() {
    if (pending) return;
    if (dirty) setDiscard(true);
    else open();
  }
  async function save(body: Command) {
    const live = () => cache.getQueryData<Pending | null>(recovery);
    if (
      !current ||
      !can(body.action) ||
      live()?.busy ||
      live()?.body.key !== pending?.body.key ||
      stale
    )
      return;
    if (!marker.begin(body.key)) return;
    cache.setQueryData(recovery, { edit: current, body, busy: true });
    setError(undefined);
    try {
      const result = await http!.request<{ id: string; revision: number }>(path, {
        method: "POST",
        body,
        retryOnUnauthorized: false,
      });
      if (
        !result?.id ||
        (body.id && body.id !== result.id) ||
        result.revision !== (body.expectedRevision ?? 0) + (body.priceChange ? 2 : 1)
      )
        throw new Error();
      if (live()?.body.key !== body.key) return;
      marker.clear(body.key);
      cache.setQueryData(recovery, null);
      open();
      setNotice("Đã lưu sản phẩm.");
      void cache.invalidateQueries({ queryKey: ["bibi-admin", "erp"] });
    } catch (e) {
      if (live()?.body.key !== body.key) return;
      if (e instanceof AdminHttpError && e.status < 500 && ![408, 429].includes(e.status)) {
        marker.clear(body.key);
        cache.setQueryData(recovery, null);
        if ([401, 403, 404].includes(e.status)) open();
        else setEdit(current);
        setError(e);
        if (e.status === 409 || e.status === 403)
          void cache.invalidateQueries({ queryKey: ["bibi-admin", "erp"] });
      } else cache.setQueryData(recovery, { edit: current, body, busy: false });
    }
  }
  function submit(form: HTMLFormElement) {
    if (!current) return;
    if (pending) return void save(pending.body);
    const data = new FormData(form);
    const value = (key: string) => String(data.get(key) ?? "").trim();
    const body: Command = { action: current.action, key: crypto.randomUUID() };
    if (item) {
      body.id = item.id;
      body.expectedRevision = Number(item.revision);
    }
    if (editing) {
      body.name = value("name");

      body.itemType = value("itemType");
      body.unit = value("unit") || null;
      body.barcode = value("barcode") || null;
      if (!item || priceEditable) {
        const price = value("defaultPrice").replace(",", ".");
        if (
          !/^(0|[1-9]\d{0,9})(?:\.\d{1,4})?$/.test(price) ||
          Number(price) <= 0 ||
          Number(price) > 1e9
        ) {
          setError(
            new AdminHttpError(
              400,
              "PRICE",
              "Giá mặc định phải dương, tối đa 1 tỷ đồng và 4 chữ số thập phân.",
            ),
          );
          return;
        }
        if (!item) body.defaultPrice = price;
        else if (Number(item.defaultPrice) !== Number(price))
          body.priceChange = { price, defaultRevision: Number(item.defaultRevision) };
      }
    }
    void save(body);
  }
  async function exportCsv() {
    if (exporting || !can("export")) return;
    setExporting(true);
    setError(undefined);
    try {
      const { items } = await http!.request<Result>(path + "?" + params + "&export=1", {
        retryOnUnauthorized: false,
      });
      const visible = fields.filter((key) => state.columnVisibility?.[key] !== false);
      const rows = items.map((row) =>
        visible.map((key) => (key === "defaultPrice" ? row.defaultPrice : display(row, key))),
      );
      downloadBlob(
        new Blob([makeCsv([visible.map((key) => labels[key]), ...rows])], {
          type: "text/csv;charset=utf-8",
        }),
        "san-pham.csv",
      );
    } catch (e) {
      setError(e);
    } finally {
      setExporting(false);
    }
  }
  // ItemTable remounts on permission changes. Stable cells keep the modal opener mounted.
  const [columns] = useState(() => {
    const columns: ColumnDef<Item, unknown>[] = fields.map((key) => ({
      accessorKey: key,
      header: labels[key],
      sortable: key !== "itemType",
      enableHiding: key !== "code",
      cell: ({ row }) =>
        key === "state" ? (
          <Badge tone={row.original.state === "active" ? "success" : "neutral"}>
            {states[row.original.state]}
          </Badge>
        ) : (
          display(row.original, key)
        ),
    }));
    const rowActions = ["update", "deactivate", "activate"] as const;
    if (rowActions.some(can) || (session?.kind === "http" && session.principal.fullAccess))
      columns.push({
        id: "actions",
        header: "Thao tác",
        enableSorting: false,
        enableHiding: false,
        cell: function RowMenu({ row: { original: item } }) {
          const deletion = useDeletion({
            kind: "items",
            id: item.id,
            revision: Number(item.revision),
          });
          const trigger = useRef<HTMLButtonElement>(null);
          return item.state === "deleted" ? (
            "-"
          ) : (
            <ActionMenu
              triggerRef={trigger}
              label={"Thao tác " + item.name}
              items={[
                ...rowActions
                  .filter(
                    (a) =>
                      can(a) &&
                      !(a === "activate" && item.state === "active") &&
                      !(a === "deactivate" && item.state === "inactive"),
                  )
                  .map((action) => ({
                    label: actions[action],
                    icon: {
                      update: <Pencil size={16} />,
                      activate: <CirclePlay size={16} />,
                      deactivate: <CirclePause size={16} />,
                    }[action],
                    onSelect: () => {
                      actionTrigger.current = trigger.current;
                      open({ item, action });
                    },
                  })),
                ...deletion,
              ]}
            />
          );
        },
      });

    return columns;
  });
  if (marker.blocked) return marker.panel;
  return (
    <DeletionProvider>
      <div className="erp-items">
        {marker.panel}
        <PageTitle
          title="Sản phẩm"
          description="Quản lý SKU kinh doanh. Tìm theo mã, tên hoặc mã vạch."
          actions={
            <div className="a-actions">
              <SheetImport
                kind="items"
                onSuccess={() => void cache.invalidateQueries({ queryKey: ["bibi-admin", "erp"] })}
              />
              {can("create") && (
                <Button variant="primary" onClick={() => open({ action: "create" })}>
                  <Plus size={16} aria-hidden />
                  Thêm mới
                </Button>
              )}
            </div>
          }
        />
        {notice && <p role="status">{notice}</p>}
        {!current && !!error && <p role="alert">{message(error)}</p>}
        <Card>
          <div className="a-toolbar">
            <select
              aria-label="Trạng thái"
              value={state.filters.status}
              onChange={(e) => setState({ ...state, page: 1, filters: { status: e.target.value } })}
            >
              <option value="all">Tất cả trạng thái</option>
              {Object.entries(states)
                .filter(([k]) => k !== "deleted")
                .map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
            </select>
          </div>
          <DeleteTable<Item>
            kind="items"
            revision={(item) => Number(item.revision)}
            columns={columns}
            state={state}
            onStateChange={setState}
            pageSizes={[10, 20, 50]}
            result={{
              items: query.data?.items ?? [],
              total: total ?? 0,
              page: state.page,
              pageSize: state.pageSize,
            }}
            loading={query.isPending}
            error={query.error ? new Error(message(query.error)) : undefined}
            onRetry={() => void query.refetch()}
            onExport={can("export") ? exportCsv : undefined}
          />
          {total === 0 && (state.search || state.filters.status !== "all") && (
            <p role="status">Không có sản phẩm khớp bộ lọc.</p>
          )}
        </Card>
        {current && (
          <Modal
            returnFocus={item ? actionTrigger : undefined}
            open
            title={actions[current.action] + " sản phẩm"}
            className="erp-item-modal"
            description={
              item
                ? item.name + " · " + (item.code || item.barcode || "-")
                : "Nhập giá mặc định khi tạo sản phẩm."
            }
            onOpenChange={(v) => {
              if (!v) cancel();
            }}
          >
            <form
              className="a-dialog-body"
              onSubmit={(e) => {
                e.preventDefault();
                if (!discard) submit(e.currentTarget);
              }}
              onChange={() => setDirty(true)}
            >
              {editing && (
                <>
                  {item && (
                    <Field label="Mã SKU">
                      <input aria-label="Mã SKU" readOnly value={item.code ?? "Chưa có mã"} />
                    </Field>
                  )}
                  <datalist id="erp-units">
                    {[
                      "Cuốn",
                      "Quyển",
                      "Cái",
                      "Tờ",
                      "Bộ",
                      "Hộp",
                      "Gói",
                      "Chiếc",
                      "Tập",
                      "Thùng",
                    ].map((unit) => (
                      <option key={unit} value={unit} />
                    ))}
                  </datalist>
                  <datalist id="erp-kinds">
                    {["Sổ tay", "Thiệp", "Bưu thiếp", "Nhãn dán", "Phong bì", "Giấy", "Khác"].map(
                      (k) => (
                        <option key={k} value={k} />
                      ),
                    )}
                  </datalist>
                  {(["name", "itemType", "unit", "barcode"] as const).map((key) => (
                    <Field
                      key={key}
                      label={labels[key]}
                      required={!(key === "unit" && item?.unit === null)}
                    >
                      <input
                        aria-label={labels[key]}
                        name={key}
                        list={
                          key === "itemType"
                            ? "erp-kinds"
                            : key === "unit"
                              ? "erp-units"
                              : undefined
                        }
                        pattern={key === "barcode" ? ".*[^ ].*" : undefined}
                        required={!(key === "unit" && item?.unit === null)}
                        maxLength={{ name: 255, itemType: 80, unit: 64, barcode: 128 }[key]}
                        defaultValue={pending?.body[key] ?? item?.[key] ?? ""}
                        disabled={!!pending || discard}
                      />
                    </Field>
                  ))}
                  {item && !priceEditable ? (
                    <p>Giá mặc định: {display(item, "defaultPrice")}. Thay đổi tại Bảng giá.</p>
                  ) : (
                    <Field label={labels.defaultPrice} required>
                      <VndInput
                        onValue={() => setDirty(true)}
                        name="defaultPrice"
                        aria-label={labels.defaultPrice}
                        required
                        inputMode="decimal"
                        defaultValue={
                          pending?.body.priceChange?.price ??
                          pending?.body.defaultPrice ??
                          item?.defaultPrice
                        }
                        disabled={!!pending || discard}
                      />
                    </Field>
                  )}
                </>
              )}
              {!editing && <p>{actions[current.action] + " sản phẩm này?"}</p>}
              {!!error && (
                <p role="alert" className="a-error">
                  {message(error)}
                </p>
              )}
              {pending && !pending.busy && (
                <p role="alert">Chưa rõ kết quả lưu. Kiểm tra lại bằng cùng yêu cầu.</p>
              )}
              {discard ? (
                <div role="alert">
                  Bỏ thay đổi chưa lưu?
                  <div className="a-actions a-right">
                    <Button onClick={() => setDiscard(false)}>Tiếp tục sửa</Button>
                    <Button variant="destructive" onClick={() => open()}>
                      Bỏ thay đổi
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="a-actions a-right">
                  {!pending && <Button onClick={cancel}>Hủy</Button>}
                  <Button type="submit" loading={pending?.busy} disabled={stale} variant="primary">
                    {pending ? "Kiểm tra lại" : editing ? "Lưu" : "Xác nhận"}
                  </Button>
                </div>
              )}
            </form>
          </Modal>
        )}
      </div>
    </DeletionProvider>
  );
}
