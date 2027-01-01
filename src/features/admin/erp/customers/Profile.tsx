import { SaleBadge } from "../sales/SaleBadge";
import { ArrowLeft } from "lucide-react";
import { DeletionProvider } from "../Deletion";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Route } from "@/routes/admin.erp.customers.$id.index";
import { AdminHttpError } from "@/lib/admin-http";
import { customers } from "@/platform/site";
import { customerKinds } from "../../customers/fields";
import { isCustomerId } from "../../shell/navigation";
import { Badge, Button, Card, EmptyState, ErrorState, Skeleton } from "../../shared/ui/primitives";
import {
  allowRefresh,
  customerKeys,
  failure,
  states,
  customerVat,
  useCustomerApi,
  useCustomerActions,
  type Detail,
  type Page,
  type Range,
  type Tab,
} from "./api";
import { CustomerActions, CustomerConfirmation } from "./Actions";
import "../workspace.css";

const labels = {
  info: "Thông tin",
  prices: "Giá riêng",
  orders: "Phiếu bán",
  history: "Lịch sử thay đổi",
};
const related: Tab[] = ["prices", "orders", "history"];
const missing = "-";
const fields = {
  name: "Tên khách",
  kind: "Loại khách",
  representative: "Người đại diện",
  phone: "Điện thoại",
  email: "Email",
  address: "Địa chỉ",
  companyName: "Tên công ty",
  billingAddress: "Địa chỉ xuất hóa đơn",
  invoiceEmails: "Email nhận hóa đơn",
  taxCode: "Mã số thuế",
  notes: "Ghi chú",
  code: "Mã",
  vat: "VAT",
  vatRate: "Thuế suất (%)",
  state: "Trạng thái",
  updatedAt: "Cập nhật lần cuối",
  revision: "Phiên bản",
};
const actions = {
  create: "Tạo mới",
  update: "Cập nhật",
  activate: "Mở lại",
  deactivate: "Ngừng",
  delete: "Xóa",
  restore: "Khôi phục",
};
const formatDate = new Intl.DateTimeFormat("vi-VN", {
  timeZone: "Asia/Ho_Chi_Minh",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
function date(value: string) {
  const time = new Date(value.includes(" ") ? value.replace(" ", "T") + "Z" : value);
  return Number.isNaN(+time) ? missing : formatDate.format(time);
}
function readableCode(code: string) {
  return code.replace(/^ERP-([a-f0-9]{8})-[a-f0-9-]{27}$/i, (_, s) => "KH-" + s.toUpperCase());
}
function display(field: string, value: unknown) {
  if (value == null || value === "") return missing;
  if (field === "kind") return customerKinds.find((k) => k.value === value)?.label ?? missing;
  if (field === "state" && (value === "active" || value === "inactive" || value === "deleted"))
    return states[value][0];
  if (field === "code") return readableCode(String(value));
  if (field === "updatedAt") return date(String(value));
  if (typeof value === "boolean") return value ? "Có" : "Không";
  return String(value);
}
function Information({ customer: c }: { customer: Detail }) {
  function row(key: keyof typeof fields) {
    return (
      <div key={key}>
        <dt>
          {fields[key]} {c.lockedFields.includes(key) && <small>Đã khóa</small>}
        </dt>
        <dd>
          {key === "vat"
            ? customerVat(c)
            : key === "code"
              ? readableCode(c.code)
              : display(key, c[key])}
          {key === "kind" && c.source === "excel_import" && <small>Loại khách chưa xác minh</small>}
        </dd>
      </div>
    );
  }
  return (
    <div className="erp-profile-grid">
      <div className="erp-panel">
        <Card>
          <h2>Nhận diện</h2>
          <dl>
            {row("name")}
            {row("kind")}
            {row("representative")}
          </dl>
        </Card>
        <Card>
          <h2>Liên hệ</h2>
          <dl>
            {row("phone")}
            {row("email")}
            {row("address")}

            {row("notes")}
            {customers.extraFields.map((f) => (
              <div key={f.key}>
                <dt>{f.label}</dt>
                <dd>{display("extra", c.extra?.[f.key])}</dd>
              </div>
            ))}
          </dl>
        </Card>
      </div>
      <Card>
        <h2>Thông tin xuất hóa đơn</h2>
        <dl>
          {row("companyName")}
          {row("billingAddress")}
          {row("taxCode")}
          {row("invoiceEmails")}
        </dl>
        <h2>Hồ sơ</h2>
        <dl>
          {row("code")}
          {row("vat")}
          {row("updatedAt")}
          {row("revision")}
        </dl>
      </Card>
    </div>
  );
}
const readOptions = { networkMode: "offlineFirst", retry: false, gcTime: 0 } as const;
type Api = ReturnType<typeof useCustomerApi>;
export function CustomerProfile() {
  const { id } = Route.useParams();
  const api = useCustomerApi(id);
  if (api.denial && !api.missingProfile) return <ErrorState error={api.denial} />;
  if (!api.scope) return null;
  return (
    <section className="erp-panel erp-profile">
      <Link className="a-btn a-btn-outline a-btn-md" to="/admin/erp/customers">
        <ArrowLeft size={16} aria-hidden /> Danh sách khách hàng
      </Link>
      {isCustomerId(id) ? (
        <GuardedProfile key={api.scope + id} id={id} api={api} scope={api.scope} />
      ) : (
        <ErrorState error={new Error("Không tìm thấy khách")} />
      )}
    </section>
  );
}

type ProfileProps = { id: string; scope: string; api: Api };
type DenialHandler = { onDenied: (error: Error, tab?: Tab) => void };

function GuardedProfile(props: ProfileProps) {
  const [revoked, setRevoked] = useState<Tab[]>([]);
  const [reset, setReset] = useState<Tab>();
  const client = useQueryClient();
  const { scope, id, api } = props;
  const [rechecking, setRechecking] = useState(false);
  const keys = customerKeys(scope, id);
  const navigate = Route.useNavigate();
  const [afterSave, setAfterSave] = useState(
    () => client.getQueryData([...keys, "saved"]) === true,
  );
  useLayoutEffect(() => {
    client.removeQueries({ queryKey: [...customerKeys(scope, id), "saved"] });
  }, [client, scope, id]);
  function refresh() {
    void client.cancelQueries({ queryKey: keys, exact: true });
    void client.refetchQueries({ queryKey: keys, exact: true, type: "active" });
  }
  const actionsMenu = useCustomerActions({
    id,
    api,
    refresh,
    rechecking: !!reset || rechecking,
    onSaved: (action) => {
      if (action === "delete") {
        client.setQueryData([...customerKeys(scope), "listSaved"], true);
        void navigate({ to: "/admin/erp/customers", replace: true });
      } else {
        setAfterSave(true);
        refresh();
      }
    },
  });
  const onRead = useCallback(() => {
    setAfterSave(false);
    setRechecking(false);
  }, []);
  const { resetRead } = actionsMenu;
  useLayoutEffect(() => {
    if (reset) {
      resetRead();
      setRechecking(true);
      client.removeQueries({ queryKey: customerKeys(scope, id) });
      setRevoked((previous) => [...previous, reset]);
      setReset(undefined);
    }
  }, [client, scope, id, reset, resetRead]);
  function deny(error: Error, tab?: Tab) {
    if (tab && error instanceof AdminHttpError && error.status === 403) setReset(tab);
    else actionsMenu.denyRead(error);
  }
  if (api.denial) return <ErrorState error={api.denial} />;
  if (reset) return <Skeleton />;
  return (
    <DeletionProvider
      onRemoved={() => {
        client.setQueryData([...customerKeys(scope), "listSaved"], true);
        void navigate({ to: "/admin/erp/customers", replace: true });
      }}
    >
      <Profile
        actionsMenu={actionsMenu}
        afterSave={afterSave}
        onRead={onRead}
        key={revoked.length}
        {...props}
        revoked={revoked}
        onDenied={deny}
      />
    </DeletionProvider>
  );
}

function useDenial(error: Error | null, onDenied: DenialHandler["onDenied"], tab?: Tab) {
  useLayoutEffect(() => {
    if (error && !allowRefresh(error)) onDenied(error, tab);
  }, [onDenied, error, tab]);
}

function Profile({
  id,
  scope,
  api,
  onDenied,
  revoked,
  actionsMenu,
  afterSave,
  onRead,
}: ProfileProps &
  DenialHandler & {
    revoked: Tab[];
    actionsMenu: ReturnType<typeof useCustomerActions>;
    afterSave: boolean;
    onRead: () => void;
  }) {
  const keys = customerKeys(scope, id);
  const result = useQuery({
    refetchOnReconnect: !actionsMenu.active,
    refetchOnWindowFocus: !actionsMenu.active,
    ...readOptions,
    queryKey: keys,
    queryFn: ({ signal }) => api.detail(id, signal),
    enabled: (q) => allowRefresh(q.state.error),
  });
  const valid =
    result.data?.id.toLowerCase() === id.toLowerCase() &&
    (result.data.state !== "deleted" || api.restore);
  useLayoutEffect(() => {
    if (valid && result.isSuccess && !result.isFetching) onRead();
  }, [valid, result.isSuccess, result.isFetching, result.dataUpdatedAt, onRead]);
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const tabs: ("info" | Tab)[] = [
    "info",
    ...related.filter((t) => api.access[t] && !revoked.includes(t)),
  ];
  const current = search.tab && tabs.includes(search.tab) ? search.tab : "info";
  useLayoutEffect(() => {
    if (result.isSuccess && search.tab && revoked.includes(search.tab))
      void navigate({ search: {}, replace: true, resetScroll: false });
  }, [navigate, result.isSuccess, search.tab, revoked]);
  const { error } = result;
  useDenial(error, onDenied);
  const { resetRead } = actionsMenu;
  useLayoutEffect(() => {
    resetRead(!error && valid && result.data ? [result.data] : undefined);
  }, [resetRead, error, valid, result.data]);
  if (error)
    return (
      <ErrorState
        error={
          afterSave && allowRefresh(error)
            ? new Error("Đã lưu, chưa tải được hồ sơ mới. " + failure(error).message)
            : failure(error)
        }
        onRetry={allowRefresh(error) ? () => void result.refetch() : undefined}
      />
    );
  if (!result.data) return <Skeleton />;
  const c = result.data;
  if (!valid) return <ErrorState error={new Error("Không tìm thấy khách")} />;
  function select(tab: Tab | "info") {
    void navigate({ search: tab === "info" ? {} : { tab }, replace: true, resetScroll: false });
  }
  const [state, tone] = states[c.state];
  return (
    <>
      <header className="customer-profile-header">
        <div className="erp-detail-heading">
          <h1>{c.name}</h1>
          <Badge tone={tone}>{state}</Badge>
        </div>
        <p>{readableCode(c.code)}</p>
      </header>
      <div className="customer-profile-actions">
        <div className="customer-profile-edit">
          {api.update && c.state !== "deleted" && c.allowedActions.includes("update") && (
            <Link
              className="a-btn a-btn-outline a-btn-md"
              to="/admin/erp/customers/$id/edit"
              params={{ id: c.id }}
            >
              Chỉnh sửa
            </Link>
          )}
        </div>
        <div role="tablist" aria-label="Hồ sơ khách hàng" className="customer-profile-tabs">
          {tabs.map((t, i) => (
            <Button
              key={t}
              id={"tab-" + t}
              role="tab"
              aria-selected={current === t}
              tabIndex={current === t ? 0 : -1}
              aria-controls={"panel-" + t}
              variant={current === t ? "primary" : "outline"}
              onClick={() => select(t)}
              onKeyDown={(e) => {
                const next =
                  e.key === "ArrowRight"
                    ? i + 1
                    : e.key === "ArrowLeft"
                      ? i - 1
                      : e.key === "Home"
                        ? 0
                        : e.key === "End"
                          ? tabs.length - 1
                          : null;
                if (next === null) return;
                e.preventDefault();
                const target = tabs[(next + tabs.length) % tabs.length];
                document.getElementById("tab-" + target)?.focus();
                select(target);
              }}
            >
              {labels[t]}
            </Button>
          ))}
        </div>
        <CustomerActions customer={c} {...actionsMenu.menu} />
      </div>
      {actionsMenu.dialog && <CustomerConfirmation {...actionsMenu.dialog} />}
      {tabs.map((t) => (
        <div
          key={t}
          role="tabpanel"
          id={"panel-" + t}
          aria-labelledby={"tab-" + t}
          hidden={current !== t}
          tabIndex={0}
        >
          {current === t &&
            (t === "info" ? (
              <Information customer={c} />
            ) : (
              <Related
                key={c.revision}
                customer={c}
                tab={t}
                api={api}
                scope={scope}
                onDenied={onDenied}
              />
            ))}
        </div>
      ))}
    </>
  );
}

function month() {
  const now = new Date(Date.now() + 7 * 3600000);
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0));
  return { from: now.toISOString().slice(0, 7) + "-01", to: end.toISOString().slice(0, 10) };
}
function Related({
  customer,
  tab,
  api,
  scope,
  onDenied,
}: {
  customer: Detail;
  tab: Tab;
  api: Api;
  scope: string;
} & DenialHandler) {
  const [range, setRange] = useState<Range | undefined>(() =>
    tab === "orders" ? month() : undefined,
  );
  const [draft, setDraft] = useState(range);
  const start = useRef<HTMLInputElement>(null);
  const [pages, setPages] = useState<string[]>([]);
  const cursor = pages.at(-1) ?? null;
  const result = useQuery<Page>({
    ...readOptions,
    enabled: (q) => allowRefresh(q.state.error),
    queryKey: [...customerKeys(scope, customer.id), customer.revision, tab, range, cursor],
    queryFn: ({ signal }) => api.tab(customer.id, tab, cursor, range, signal),
  });
  useDenial(result.error, onDenied, tab);
  function retry() {
    const error = result.error;
    if (
      cursor &&
      error instanceof AdminHttpError &&
      error.status === 409 &&
      error.code === "ERP_READ_CHANGED"
    )
      setPages([]);
    else void result.refetch();
  }
  const next = result.data?.nextCursor;
  return (
    <Card>
      {draft && (
        <form
          className="erp-tools"
          onSubmit={(e) => {
            e.preventDefault();
            setRange(draft);
            setPages([]);
          }}
        >
          <label>
            Từ ngày
            <input
              ref={start}
              required
              type="date"
              min="1000-01-02"
              max={draft.to}
              value={draft.from}
              onChange={(e) => setDraft({ ...draft, from: e.target.value })}
            />
          </label>
          <label>
            Đến ngày
            <input
              required
              type="date"
              min={draft.from}
              max="9999-12-30"
              value={draft.to}
              onChange={(e) => setDraft({ ...draft, to: e.target.value })}
            />
          </label>
          <Button type="submit">Áp dụng</Button>
        </form>
      )}
      {tab === "prices" && customer.state !== "active" && (
        <p>Giá đã lưu, không áp dụng cho phiếu mới.</p>
      )}
      {result.isPending ? (
        <Skeleton />
      ) : result.error ? (
        <ErrorState error={failure(result.error)} onRetry={retry} />
      ) : result.data.items.length ? (
        <Records page={result.data} />
      ) : (
        <EmptyState
          title={
            tab === "orders"
              ? "Không có phiếu bán trong kỳ"
              : tab === "prices"
                ? "Dùng giá mặc định của sản phẩm"
                : "Chưa có lịch sử được lưu"
          }
          description=""
          action={
            tab === "orders" ? (
              <Button onClick={() => start.current?.focus()}>Đổi kỳ</Button>
            ) : undefined
          }
        />
      )}
      <div className="erp-tools">
        <Button disabled={!pages.length} onClick={() => setPages(pages.slice(0, -1))}>
          Trước
        </Button>
        Trang {pages.length + 1}
        <Button
          disabled={!next || !result.isSuccess}
          onClick={() => next && setPages([...pages, next])}
        >
          Tiếp theo
        </Button>
      </div>
    </Card>
  );
}

function money(value: string) {
  const [whole, part] = value.split(".");
  const fraction = part?.replace(/0+$/, "");
  return BigInt(whole).toLocaleString("vi-VN") + (fraction ? "," + fraction : "") + " ₫";
}
function Records({ page }: { page: Page }) {
  return (
    <ul className="erp-records">
      {page.items.map((item, index) => {
        if ("changes" in item)
          return (
            <li key={index} className="erp-change">
              <header>
                <strong>{actions[item.action]}</strong>
                <time>{date(item.createdAt)}</time>
              </header>
              <span>{item.actor || missing}</span>
              <p>Lý do: {item.reason || missing}</p>
              {item.changes.map(
                ({ field, before, after }) =>
                  Object.hasOwn(fields, field) && (
                    <div key={field}>
                      <b>{fields[field]}</b>
                      <span>{display(field, before)}</span>
                      <span aria-label="thành">→</span>
                      <strong>{display(field, after)}</strong>
                    </div>
                  ),
              )}
            </li>
          );
        if ("occurredAt" in item)
          return (
            <li key={item.code}>
              <strong>{item.code}</strong> · {date(item.occurredAt)}
              <div className="erp-tools">
                <SaleBadge
                  status={(["draft", "confirmed", "void"] as const)[item.status]}
                  visible={item.visible}
                />
                {item.status !== 1 && !item.visible && <Badge tone="neutral">Ẩn</Badge>}
                <strong>Tổng in: {money(item.grandTotal)}</strong>
                {item.customerSubtotal !== item.lineSubtotal && (
                  <span>
                    Doanh thu khách (C): {money(item.customerSubtotal)} · Tổng dòng trước VAT (D):{" "}
                    {money(item.lineSubtotal)}
                  </span>
                )}
              </div>
            </li>
          );
        return (
          <li key={item.code ?? index}>
            <strong>{item.name}</strong> · SKU {item.code || item.barcode || missing} ·{" "}
            {item.unit || missing}
            <div>
              {item.price === "X"
                ? "Không bán"
                : item.price
                  ? "Giá riêng: " + money(item.price)
                  : "Dùng giá mặc định của sản phẩm"}{" "}
              · Mặc định: {money(item.defaultPrice)}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
