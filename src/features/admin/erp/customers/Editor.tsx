import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CustomerEditorPaused } from "../../shell/editor-gate";
import { useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod/v4";
import { Route } from "@/routes/admin.erp.customers.$id.edit";
import { AdminHttpError } from "@/lib/admin-http";
import { customerKinds } from "../../customers/fields";
import { isCustomerId } from "../../shell/navigation";
import { useUnsavedChanges } from "../../shared/forms/unsaved-guard";
import {
  Button,
  Card,
  ErrorState,
  Field,
  Modal,
  PageTitle,
  Skeleton,
  useNotice,
} from "../../shared/ui/primitives";
import {
  allowRefresh,
  definitiveFailure,
  failure,
  fields,
  labels,
  reasonError,
  customerKeys,
  lookupError,
  useCustomerApi,
  type Command,
  type Detail,
  type Editable,
  type Intent,
  type Preview,
  type Result,
} from "./api";
import { CompareEdits, CustomerReview } from "./Review";
import "../workspace.css";

type Api = ReturnType<typeof useCustomerApi>;
type Key = keyof Editable | "reason";
import { EmailTags, validEmails } from "../Invoice";
type Draft = Record<Key, string>;
type Errors = Partial<Draft>;
const editableFields = fields.filter((k) => !["phone", "email", "representative"].includes(k));
const keys: Key[] = [...editableFields, "reason"];
function initial(c?: Detail): Draft {
  return {
    name: c?.name ?? "",
    kind: c?.kind ?? "",
    vatRate: String(c?.vat ? (c.vatRate ?? 10) : 10),
    vat: c ? String(c.vat) : "",
    representative: c?.representative ?? "",
    email: c?.email ?? "",
    phone: c?.phone ?? "",
    address: c?.address ?? "",
    companyName: c?.companyName ?? "",
    billingAddress: c?.billingAddress ?? "",
    invoiceEmails: c?.invoiceEmails ?? "",
    taxCode: c?.taxCode ?? "",
    notes: c?.notes ?? "",
    reason: "",
  };
}
function patch(draft: Draft, c?: Detail) {
  const changes: Partial<Editable> = {};
  const original = initial(c);
  for (const k of editableFields) {
    const value = draft[k].trim();
    if (c?.lockedFields.includes(k) || value === original[k].trim()) continue;
    if (k === "vatRate") {
      if (draft.vat === "true") {
        changes.vat = true;
        changes.vatRate = Number(value);
      }
      continue;
    }
    if (k === "vat") {
      changes.vat = value === "true";
    } else if (k === "kind") changes.kind = value as Detail["kind"];
    else if (k === "name") changes.name = value;
    else changes[k] = value || null;
  }
  return changes;
}
const email = z.email();
function validate(key: Key, raw: string) {
  const v = raw.trim(),
    n = Array.from(v).length;
  switch (key) {
    case "name":
      return !v ? "Nhập tên khách hàng." : n > 255 ? "Tên không quá 255 ký tự." : undefined;
    case "kind":
      if (!customerKinds.some((k) => k.value === v)) return "Chọn loại khách hàng.";
      break;
    case "vatRate":
      return /^(0|[1-9]\d?|100)$/.test(v) ? undefined : "Nhập số nguyên từ 0 đến 100.";
    case "vat":
      if (!["true", "false"].includes(v)) return "Chọn có áp dụng VAT hay không.";
      break;
    case "phone":
      if (n > 50) return "Điện thoại không quá 50 ký tự.";
      if (v && (!/^\+?[0-9 ().-]+$/.test(v) || !/[0-9]/.test(v)))
        return "Số điện thoại không hợp lệ.";
      break;
    case "email":
      if (n > 255) return "Email không quá 255 ký tự.";
      if (v && !email.safeParse(v).success) return "Nhập email đúng dạng tên@tên-miền.";
      break;
    case "representative":
      if (n > 255) return "Tên người đại diện không quá 255 ký tự.";
      break;
    case "address":
      if (n > 1000) return "Địa chỉ không quá 1.000 ký tự.";
      break;
    case "companyName":
      return n > 255 ? "Tên công ty quá dài." : undefined;
    case "billingAddress":
      return n > 1000 ? "Địa chỉ quá dài." : undefined;
    case "invoiceEmails":
      return n > 2000 || !validEmails(v) ? "Kiểm tra email nhận hóa đơn." : undefined;
    case "taxCode":
      if (/\p{Cc}/u.test(raw)) return "Mã số thuế chứa ký tự điều khiển.";
      if (n > 50) return "Mã số thuế không quá 50 ký tự.";
      break;
    case "notes":
      if (n > 2000) return "Ghi chú không quá 2.000 ký tự.";
      break;
    case "reason":
      return v.trim() ? reasonError(v) : undefined;
  }
}
function editable(c: Detail, id: string) {
  return (
    c.id.toLowerCase() === id.toLowerCase() &&
    c.state !== "deleted" &&
    c.allowedActions.includes("update")
  );
}

export function EditCustomer() {
  return <CustomerEditor id={Route.useParams().id} />;
}
export function CustomerEditor({ id }: { id?: string }) {
  const api = useCustomerApi(id ?? "");
  if (api.denial) return <ErrorState error={api.denial} />;
  if (!api.scope || !(id === undefined ? api.create : api.update))
    return <ErrorState error={new Error("Không có quyền")} />;
  if (id !== undefined && !isCustomerId(id))
    return <ErrorState error={new Error("Không tìm thấy khách")} />;
  return (
    <section className="erp-panel erp-profile erp-editor" key={api.scope + id}>
      {id ? <LoadEditor id={id} api={api} /> : <Editor api={api} />}
    </section>
  );
}
function LoadEditor({ id, api }: { id: string; api: Api }) {
  const paused = useContext(CustomerEditorPaused);
  const { denyAccess } = api;
  const result = useQuery({
    queryKey: [...customerKeys(api.scope!, id), "edit"],
    queryFn: ({ signal }) => api.detail(id, signal),
    networkMode: "offlineFirst",
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
    enabled: (q) => !paused && allowRefresh(q.state.error),
  });
  useLayoutEffect(() => {
    if (result.error && !allowRefresh(result.error)) {
      denyAccess(result.error, id);
    }
  }, [denyAccess, id, result.error]);
  if (paused && (result.error || !result.data || !editable(result.data, id))) return null;
  if (result.error)
    return (
      <ErrorState
        error={failure(result.error)}
        onRetry={allowRefresh(result.error) ? () => void result.refetch() : undefined}
      />
    );
  if (!result.data)
    return (
      <div aria-busy="true">
        <Skeleton />
      </div>
    );
  if (!editable(result.data, id))
    return <ErrorState error={new Error("Không thể chỉnh sửa khách hàng này.")} />;
  return <Editor api={api} customer={result.data} />;
}

type Review = { preview: Preview; intent: Intent };
type Step =
  | { kind: "form"; error?: Error }
  | { kind: "review"; review: Review }
  | { kind: "retryPreview"; direct: boolean; intent: Intent; error: Error; previous?: Preview }
  | { kind: "uncertain"; command: Command; error: Error }
  | { kind: "conflict"; error: Error }
  | { kind: "compare"; latest: Detail; selected: (keyof Editable)[] }
  | { kind: "stop"; error: Error }
  | { kind: "denied"; error: Error }
  | { kind: "ready"; command: Command }
  | { kind: "saved"; result: Result };
type Work = "preview" | "save" | "compare";

function Editor({ api, customer }: { api: Api; customer?: Detail }) {
  const paused = useContext(CustomerEditorPaused);
  const navigate = useNavigate();
  const notify = useNotice();
  const client = useQueryClient();
  const [base, setBase] = useState(customer);
  const [draft, setDraft] = useState(() => initial(customer));
  const [errors, setErrors] = useState<Errors>({});
  const [submitted, setSubmitted] = useState(false);
  const [step, setStep] = useState<Step>({ kind: "form" });
  const [busy, setBusy] = useState<Work>();
  const [tooLarge, setTooLarge] = useState<{ intent: string; error: Error }>();
  const running = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const changes = patch(draft, base);
  const changed = Object.keys(changes).length > 0;
  const intent: Intent = base
    ? {
        action: "update",
        id: base.id,
        expectedRevision: base.revision,
        changes,
        reason: draft.reason.trim() || "Cập nhật khách hàng",
      }
    : {
        action: "create",
        changes: {
          ...changes,
          name: draft.name.trim(),
          kind: draft.kind as Detail["kind"],
          vat: draft.vat === "true",
        },
      };
  const requireChange = tooLarge !== undefined && tooLarge.intent === JSON.stringify(intent);
  const original = initial(base);
  const dirty = keys.some((k) => draft[k] !== original[k]);
  const guard = useUnsavedChanges(dirty && step.kind !== "saved" && step.kind !== "denied");
  const focusError = useRef<Key | undefined>(undefined);
  function report(next: Errors) {
    setStep({ kind: "form" });
    setErrors(next);
    setSubmitted(true);
    focusError.current = keys.find((k) => next[k]);
  }
  useLayoutEffect(() => {
    if (paused || busy || !focusError.current) return;
    const control = document.getElementById("customer-" + focusError.current);
    if (!control) return;
    control.focus();
    focusError.current = undefined;
  }, [errors, paused, busy]);
  function problem(k: Key, value: string) {
    if (
      k !== "reason" &&
      base &&
      (base.lockedFields.includes(k) || value.trim() === original[k].trim())
    )
      return;
    return validate(k, value);
  }
  function submit(direct = false) {
    const next: Errors = {};
    for (const k of keys) {
      if (
        (k === "reason" && (!base || !draft.reason.trim())) ||
        (k === "vatRate" && draft.vat !== "true")
      )
        continue;
      const message = problem(k, draft[k]);
      if (message) next[k] = message;
    }
    if (Object.keys(next).length) return report(next);
    if (!changed) return;
    void preview(intent, undefined, direct);
  }

  function failed(error: AdminHttpError) {
    if (!allowRefresh(error)) {
      setBase(undefined);
      setDraft(initial());
      setTooLarge(undefined);
      setErrors({});
      setStep({ kind: "denied", error: failure(error) });
      api.denyAccess(error, base?.id);
      return;
    }
    const details = error.details as { fields?: unknown };
    const next: Errors = {};
    if (Array.isArray(details?.fields)) {
      for (const issue of details.fields) {
        const k = keys.find((k) => k === issue?.field);
        if (k && (base || k !== "reason") && typeof issue.message === "string")
          next[k] = issue.message;
      }
    }
    if (Object.keys(next).length) return report(next);
    if (error.code === "CUSTOMER_REVISION" && base)
      return setStep({ kind: "conflict", error: lookupError(error) });
    if (error.code === "IDEMPOTENCY_CONFLICT" || error.code.startsWith("OPERATION_"))
      return setStep({ kind: "stop", error: lookupError(error) });
    if (error.status === 413) {
      setTooLarge({
        intent: JSON.stringify(intent),
        error: lookupError(error, "Yêu cầu vượt giới hạn 64 KiB. Hãy rút ngắn nội dung."),
      });
      setStep({ kind: "form" });
      return;
    }
    setStep({
      kind: "form",
      error: lookupError(error),
    });
  }
  async function perform<T>(
    work: Work,
    request: () => Promise<T>,
    success: (data: T) => void,
    retry: (error: Error) => Step,
  ) {
    if (paused || running.current) return;
    running.current = true;
    setBusy(work);
    try {
      const data = await request();
      if (mounted.current) success(data);
    } catch (error) {
      if (!mounted.current) return;
      if (definitiveFailure(error, step.kind === "uncertain")) failed(error);
      else setStep(retry(lookupError(error instanceof Error ? error : new Error())));
    } finally {
      running.current = false;
      if (mounted.current) setBusy(undefined);
    }
  }
  function preview(intent: Intent, previous?: Preview, direct = false) {
    return perform(
      "preview",
      () => api.preview(intent),
      (result) => {
        if (previous && JSON.stringify(previous.duplicates) !== JSON.stringify(result.duplicates)) {
          setStep({
            kind: "form",
            error: new Error("Danh sách trùng đã đổi. Vui lòng xem lại thay đổi."),
          });
          return;
        }
        if (
          direct &&
          intent.action === "create" &&
          !result.blockers.length &&
          !result.duplicates.length &&
          result.token &&
          Date.parse(result.expiresAt) > Date.now()
        ) {
          setStep({
            kind: "ready",
            command: { intent, token: result.token, key: crypto.randomUUID() },
          });
          return;
        }
        setStep({ kind: "review", review: { intent, preview: result } });
      },
      (error) => ({ kind: "retryPreview", direct, intent, previous, error }),
    );
  }
  function compare() {
    void perform(
      "compare",
      () => api.detail(base!.id),
      (latest) => {
        if (!editable(latest, base!.id))
          setStep({ kind: "denied", error: new Error("Không thể chỉnh sửa khách hàng này.") });
        else setStep({ kind: "compare", latest, selected: [] });
      },
      (error) => ({ kind: "conflict", error }),
    );
  }
  function save(command: Command) {
    void perform(
      "save",
      () => api.save(command),
      (result) => {
        if (!result || !isCustomerId(result.id) || !result.code) throw new Error();
        void client.invalidateQueries({ queryKey: ["bibi-admin", "erp"], refetchType: "none" });
        setStep({ kind: "saved", result });
      },
      (error) => ({
        kind: "uncertain",
        command,
        error: new Error("Chưa xác nhận được kết quả lưu. " + error.message),
      }),
    );
  }
  useEffect(() => {
    if (!paused && step.kind === "ready" && !busy) save(step.command);
  });
  const announced = useRef(false);
  useEffect(() => {
    if (paused || step.kind !== "saved" || announced.current) return;
    announced.current = true;
    const { result } = step;
    notify((base ? "Đã cập nhật" : "Đã tạo") + " khách hàng " + result.code + ".");
    client.setQueryData([...customerKeys(api.scope!, result.id), "saved"], true);
    void navigate({
      to: "/admin/erp/customers/$id",
      params: { id: result.id },
      replace: true,
      ignoreBlocker: true,
    });
  }, [paused, step, notify, base, client, api.scope, navigate]);
  function content() {
    switch (step.kind) {
      case "ready":
      case "saved":
        return <Skeleton />;
      case "denied":
      case "stop":
        return <ErrorState error={step.error} />;
      case "uncertain":
        return (
          <ErrorState error={step.error} onRetry={busy ? undefined : () => save(step.command)} />
        );
      case "retryPreview":
        return (
          <>
            <ErrorState
              error={step.error}
              onRetry={
                busy ? undefined : () => void preview(step.intent, step.previous, step.direct)
              }
            />
            <Button disabled={!!busy} onClick={() => setStep({ kind: "form" })}>
              Quay lại
            </Button>
          </>
        );
      case "conflict":
        return (
          <>
            <ErrorState error={step.error} />
            <Button disabled={!!busy} onClick={compare}>
              So sánh bản mới
            </Button>
          </>
        );
      case "compare":
        return (
          <CompareEdits
            latest={step.latest}
            changes={changes}
            selected={step.selected}
            setSelected={(selected) => setStep({ ...step, selected })}
            onApply={() => {
              const next = initial(step.latest);
              next.reason = draft.reason;
              for (const k of step.selected) next[k] = draft[k];
              setBase(step.latest);
              setDraft(next);
              setErrors({});
              setSubmitted(false);
              setStep({ kind: "form" });
            }}
          />
        );
      case "review": {
        const { intent, preview: result } = step.review;
        return (
          <CustomerReview
            key={result.token}
            preview={result}
            intent={intent}
            customer={base}
            busy={!!busy}
            saving={busy === "save"}
            reason={draft.reason}
            setReason={(reason) => setDraft({ ...draft, reason })}
            onBack={() => setStep({ kind: "form" })}
            onConfirm={(reason) => {
              if (reason) return void preview({ ...intent, keepSeparate: true, reason }, result);
              if (!result.token || !(Date.parse(result.expiresAt) > Date.now()))
                return setStep({
                  kind: "form",
                  error: new Error("Mã xem lại đã hết hạn. Vui lòng xem lại thay đổi."),
                });
              save({ intent, token: result.token, key: crypto.randomUUID() });
            }}
          />
        );
      }
      case "form":
        return form(step);
    }
  }

  function field(k: Key) {
    const locked = base?.lockedFields.includes(k);
    const required = ["name", "kind", "vat", "vatRate"].includes(k);
    const props = {
      id: "customer-" + k,
      value: draft[k],
      required,
      disabled: locked || !!busy,
      "aria-invalid": !!errors[k],
      onChange: (
        e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>,
      ) => {
        const value = e.target.value;
        setDraft({ ...draft, [k]: value });
        if (errors[k] || submitted) setErrors({ ...errors, [k]: problem(k, value) });
        if (step.kind === "form" && step.error) setStep({ kind: "form" });
      },
      onBlur: () => {
        if (!errors[k]) setErrors((prev) => ({ ...prev, [k]: problem(k, draft[k]) }));
      },
    };
    return (
      <Field
        key={k}
        label={labels[k]}
        required={required}
        error={k === "invoiceEmails" ? undefined : errors[k]}
        description={locked ? "Trường đã khóa, không thể chỉnh sửa trực tiếp." : undefined}
      >
        {k === "invoiceEmails" ? (
          <EmailTags
            id={props.id}
            error={errors[k]}
            disabled={props.disabled}
            value={draft[k]}
            change={(value) => {
              setDraft((prev) => ({ ...prev, invoiceEmails: value }));
              setErrors((prev) => ({ ...prev, invoiceEmails: problem(k, value) }));
            }}
          />
        ) : k === "kind" ? (
          <select {...props}>
            <option value="">Chọn loại</option>
            {customerKinds.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        ) : k === "vat" ? (
          <select {...props}>
            <option value="">Chọn VAT</option>
            <option value="true">Có</option>
            <option value="false">Không</option>
          </select>
        ) : k === "vatRate" ? (
          <input {...props} type="number" min={0} max={100} step={1} />
        ) : k === "notes" || k === "address" || k === "reason" ? (
          <textarea {...props} rows={3} />
        ) : (
          <input {...props} type={k === "phone" ? "tel" : k === "email" ? "email" : "text"} />
        )}
      </Field>
    );
  }
  function form(current: Extract<Step, { kind: "form" }>) {
    const invalid = keys.filter((k) => errors[k]);
    return (
      <form
        className="erp-panel"
        noValidate
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && !requireChange && !(submitted && invalid.length)) submit(!base);
        }}
      >
        <PageTitle
          title={base ? "Chỉnh sửa khách hàng" : "Thêm khách hàng"}
          description={
            base
              ? base.name +
                " · " +
                base.code.replace(
                  /^ERP-([a-f0-9]{8})-[a-f0-9-]{27}$/i,
                  (_, s) => "KH-" + s.toUpperCase(),
                )
              : "Mã sẽ được cấp sau khi lưu"
          }
        />
        {current.error && <ErrorState error={current.error} />}
        {requireChange && <ErrorState error={tooLarge.error} />}
        {submitted && invalid.some((k) => k !== "invoiceEmails") && (
          <Card>
            <h2>Kiểm tra thông tin</h2>
            {invalid
              .filter((k) => k !== "invoiceEmails")
              .map((k) => (
                <a
                  className="a-error"
                  key={k}
                  href={"#customer-" + k}
                  onClick={(e) => {
                    e.preventDefault();
                    document.getElementById("customer-" + k)?.focus();
                  }}
                >
                  {labels[k]}: {errors[k]}
                </a>
              ))}
          </Card>
        )}
        <Card>
          <h2>Thông tin chính</h2>
          <div className="a-form-grid customer-primary">
            {fields.slice(0, 3).map(field)}
            {field("address")}
            {field("notes")}
          </div>
        </Card>
        <Card>
          <h2>Thông tin xuất hóa đơn</h2>
          <div className="a-form-grid">
            {field("companyName")}
            {field("billingAddress")}
            {field("taxCode")}
            {field("invoiceEmails")}
          </div>
        </Card>
        {base && (
          <details>
            <summary>Ghi chú thay đổi (tùy chọn)</summary>
            {field("reason")}
          </details>
        )}
        <div className="erp-tools">
          <Button
            disabled={!!busy}
            onClick={() =>
              void (base
                ? navigate({ to: "/admin/erp/customers/$id", params: { id: base.id } })
                : navigate({ to: "/admin/erp/customers" }))
            }
          >
            Hủy
          </Button>
          {!base && (
            <Button
              disabled={!!busy || requireChange || !!(submitted && invalid.length)}
              onClick={() => submit()}
            >
              Xem lại
            </Button>
          )}
          <Button
            variant="primary"
            type="submit"
            loading={!!busy}
            disabled={requireChange || !!(submitted && invalid.length) || !!(base && !changed)}
          >
            {base ? "Xem lại" : "Tạo khách hàng"}
          </Button>
        </div>
      </form>
    );
  }
  useLayoutEffect(() => {
    if (step.kind === "form" && !focusError.current && !submitted)
      document
        .querySelector<HTMLElement>(".erp-editor :is(input,select,textarea):enabled")
        ?.focus();
  }, [step.kind, submitted, paused]);
  const mayHaveSaved = busy === "save" || step.kind === "uncertain" || step.kind === "stop";
  return (
    <div className="erp-panel" aria-busy={!!busy}>
      {!paused && content()}
      {!paused && busy === "save" && step.kind !== "review" && <p role="status">Đang lưu…</p>}
      {guard.status === "blocked" && step.kind !== "saved" && step.kind !== "denied" && (
        <Modal
          open
          className="erp-edit-confirm"
          title={mayHaveSaved ? "Chưa xác nhận kết quả lưu" : "Bỏ thay đổi chưa lưu?"}
          description={
            step.kind === "stop"
              ? "Thay đổi có thể đã được lưu. Kiểm tra kết quả trước khi tạo yêu cầu mới."
              : mayHaveSaved
                ? "Thay đổi có thể đã được lưu. Rời trang sẽ mất khả năng thử lại cùng yêu cầu. Không tạo yêu cầu mới khi chưa kiểm tra kết quả."
                : "Nội dung đang chỉnh sửa sẽ không được lưu."
          }
          onOpenChange={(open) => {
            if (!open) guard.reset();
          }}
        >
          <div className="a-dialog-body erp-tools">
            <Button onClick={guard.reset}>Ở lại</Button>
            {step.kind === "uncertain" && !paused && (
              <Button
                disabled={!!busy}
                onClick={() => {
                  guard.reset();
                  save(step.command);
                }}
              >
                Thử lại cùng yêu cầu
              </Button>
            )}
            <Button variant="primary" disabled={busy === "save"} onClick={guard.proceed}>
              {mayHaveSaved ? "Vẫn rời trang" : "Bỏ thay đổi"}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
