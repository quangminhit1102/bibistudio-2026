import { useDeletion } from "../Deletion";
import { useRouter } from "@tanstack/react-router";
import { Pencil, CirclePause, CirclePlay, Trash2, Undo2 } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { AdminHttpError } from "@/lib/admin-http";
import { ActionMenu, Button, ConfirmDialog, ErrorState, Field } from "../../shared/ui/primitives";
import {
  allowRefresh,
  type LifecycleOption,
  lifecycleVersion,
  failure,
  lookupError,
  reasonError,
  states,
  type useCustomerActions,
  type Command,
  type Detail,
  type LifecycleIntent,
  type Summary,
} from "./api";

type Action = LifecycleIntent["action"];
const transitions: Record<Detail["state"], Action[]> = {
  active: ["deactivate"],
  inactive: ["activate", "delete"],
  deleted: ["restore"],
};
const targets = {
  deactivate: "inactive",
  activate: "active",
  delete: "deleted",
  restore: "inactive",
} as const;
const labels = {
  deactivate: "Ngừng hoạt động",
  activate: "Mở lại",
  delete: "Xóa",
  restore: "Khôi phục",
};

function questions(code: string) {
  return {
    deactivate: `Ngừng hoạt động ${code}?`,
    activate: `Mở lại ${code}? Giá riêng cũ sẽ có hiệu lực trở lại.`,
    delete: `Xóa ${code} khỏi danh sách sử dụng? Có thể khôi phục.`,
    restore: `Khôi phục ${code}? Khách vẫn ngừng hoạt động cho đến khi mở lại.`,
  };
}
type Controls = ReturnType<typeof useCustomerActions>;
function intentFor(
  customer: LifecycleOption["customer"],
  action: Action,
  reason: string,
): LifecycleIntent {
  return { id: customer.id, expectedRevision: customer.revision, action, reason };
}

export function CustomerActions({
  customer,
  api,
  onDenied,
  select,
  focusId,
  refresh,
  disabled,
}: Controls["menu"] & { customer: Detail | Summary }) {
  const deletion = useDeletion({
    kind: "customers",
    id: customer.id,
    revision: Number(customer.revision),
  });
  const direct = deletion.length > 0 && api.permitted("delete") && customer.state !== "deleted";
  const trigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!disabled && focusId.current === customer.id && trigger.current) {
      focusId.current = null;
      trigger.current.focus();
    }
  }, [customer.id, disabled, focusId]);
  const pending = useRef<AbortController | null>(null);
  const router = useRouter({ warn: false });
  const [editable, setEditable] = useState(false);
  const [options, setOptions] = useState<LifecycleOption[]>([]);
  const [problem, setProblem] = useState<Error>();
  useLayoutEffect(() => () => pending.current?.abort(), []);
  async function load(open: boolean) {
    pending.current?.abort();
    if (!open) return;
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setEditable(false);
    setOptions([]);
    setProblem(undefined);
    try {
      const detail =
        "allowedActions" in customer ? customer : await api.detail(customer.id, signal);
      if (signal.aborted) return;
      if (detail.id !== customer.id || (detail.state === "deleted" && !api.restore))
        return onDenied(
          new AdminHttpError(404, "CUSTOMER_NOT_FOUND", "Không tìm thấy khách"),
          customer.id,
        );
      // allowedActions omits some business restrictions. Only preview explains them.
      const actions = transitions[detail.state]
        .filter(api.permitted)
        .filter((a) => !direct || a !== "delete");
      const next = await Promise.all(
        actions.map(async (action) => {
          // Preflight requires a reason. Never reuse its token for a write.
          const preview = await api
            .preview(intentFor(detail, action, labels[action]), signal)
            .catch((error: unknown) => {
              // Promise.all may already have rejected on a sibling's transient error.
              if (!signal.aborted && error instanceof Error && !allowRefresh(error)) {
                controller.abort();
                onDenied(error, customer.id);
              }
              throw error;
            });
          return {
            action,
            customer: detail,
            blocked: preview.blockers.map((b) => b.message).join(" "),
          };
        }),
      );
      if (signal.aborted) return;
      const edit =
        !!router &&
        api.update &&
        detail.state !== "deleted" &&
        detail.allowedActions.includes("update");
      setEditable(edit);
      if (!direct && !edit && !next.length) setProblem(new Error("Khách đã được cập nhật."));
      setOptions(next);
    } catch (e) {
      if (signal.aborted) return;
      const error = e instanceof Error ? e : new Error();
      if (!allowRefresh(error)) onDenied(error, customer.id);
      else setProblem(failure(error));
    }
  }
  if (
    !direct &&
    !(router && api.update && customer.state !== "deleted") &&
    !transitions[customer.state].some(api.permitted)
  )
    return null;
  const sourceVersion = lifecycleVersion(customer);
  return (
    <ActionMenu
      key={sourceVersion}
      disabled={disabled}
      label={"Thao tác " + customer.code}
      triggerRef={trigger}
      className="erp-customer-menu"
      onOpenChange={(open) => void load(open)}
      items={
        options.length || editable || (direct && !problem && options.length === 0 && !api.update)
          ? [
              ...(editable
                ? [
                    {
                      label: "Sửa",
                      icon: <Pencil size={16} />,
                      onSelect: () =>
                        void router.navigate({
                          to: "/admin/erp/customers/$id/edit",
                          params: { id: customer.id },
                        }),
                    },
                  ]
                : []),
              ...options.map((option) => ({
                icon: {
                  activate: <CirclePlay size={16} />,
                  deactivate: <CirclePause size={16} />,
                  delete: <Trash2 size={16} />,
                  restore: <Undo2 size={16} />,
                }[option.action],
                label: labels[option.action],
                onSelect: () => select({ option, trigger, sourceVersion }),
                danger: option.action === "delete" && !option.blocked,
              })),
              ...(direct ? deletion : []),
            ]
          : problem
            ? [{ label: problem.message + " Tải lại", onSelect: refresh }]
            : [{ label: "Đang kiểm tra…", disabled: true, onSelect: () => {} }]
      }
    />
  );
}

type Write = Command<LifecycleIntent>;
type Step =
  | { kind: "reason"; error?: Error }
  | { kind: "review"; command: Write; expiresAt: string }
  | { kind: "uncertain"; command: Write; error: Error }
  | { kind: "stop"; error: Error; stale?: boolean };

export function CustomerConfirmation({
  option,
  trigger,
  api,
  preview: review,
  close,
  refresh,
  begin,
  settle,
  recovery,
  rejected,
}: NonNullable<Controls["dialog"]>) {
  const { customer, action, blocked } = option;
  const back = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  const [reason, setReason] = useState("");
  const [invalid, setInvalid] = useState<string>();
  const [draftStep, setStep] = useState<Step>(
    recovery
      ? {
          kind: "uncertain",
          command: recovery,
          error: new Error("Chưa xác nhận được kết quả lưu."),
        }
      : blocked
        ? { kind: "stop", error: new Error(blocked) }
        : { kind: "reason" },
  );
  const step: Step = rejected
    ? { kind: "stop", error: failure(rejected), stale: rejected.code === "CUSTOMER_REVISION" }
    : draftStep;
  const inline = useRef<HTMLElement>(null);
  const [collapsed, setCollapsed] = useState(!!recovery);
  const [submitting, setBusy] = useState(false);
  const busy = submitting || !!api.pending?.busy;
  const running = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    if (busy) return;
    if (collapsed && !rejected) inline.current?.querySelector("button")?.focus();
    else back.current?.focus();
  }, [draftStep, rejected, busy, collapsed]);
  async function submit() {
    if (running.current || step.kind === "stop") return;
    const command = step.kind === "reason" ? undefined : step.command;
    if (!command) {
      const error = reasonError(reason);
      if (error) {
        setInvalid(error);
        input.current?.focus();
        return;
      }
    }
    if (step.kind === "review" && !(Date.parse(step.expiresAt) > Date.now())) {
      setStep({
        kind: "reason",
        error: new Error("Mã xem lại đã hết hạn. Vui lòng xem lại thay đổi."),
      });
      return;
    }
    running.current = true;
    setBusy(true);
    try {
      if (!command) {
        const intent = intentFor(customer, action, reason.trim());
        const preview = await review(intent);
        if (!mounted.current) return;
        if (preview.blockers.length) {
          setStep({
            kind: "stop",
            error: new Error(preview.blockers.map((b) => b.message).join(" ")),
          });
          return;
        }
        if (!preview.token) throw new Error();
        setStep({
          kind: "review",
          command: { intent, key: crypto.randomUUID(), token: preview.token },
          expiresAt: preview.expiresAt,
        });
        return;
      }
      if (!begin(command, customer.code, step.kind === "uncertain")) return;
      const result = await api.save(command);
      if (
        result.id !== customer.id ||
        result.code !== customer.code ||
        result.state !== targets[action] ||
        result.revision !== customer.revision + 1
      )
        throw new Error();
      settle(command, result.code);
    } catch (e) {
      const error = e instanceof Error ? e : new Error();
      const outcome = command && settle(command, error, step.kind === "uncertain");
      if (!mounted.current || (command && !outcome)) return;
      if (!allowRefresh(error)) return;
      if (command && outcome === "uncertain") {
        setStep({
          kind: "uncertain",
          command,
          error: new Error("Chưa xác nhận được kết quả lưu. " + lookupError(error).message),
        });
      } else {
        setCollapsed(false);
        const stale = error instanceof AdminHttpError && error.code === "CUSTOMER_REVISION";
        setStep({ kind: stale ? "stop" : "reason", error: failure(error), stale });
      }
    } finally {
      running.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  const uncertain = step.kind === "uncertain";
  function cancel() {
    if (running.current) return;
    if (uncertain) return setCollapsed(true);
    close();
    if (step.kind === "stop" && step.stale) refresh();
  }
  if (collapsed && step.kind === "uncertain")
    return (
      <section ref={inline} className="erp-lifecycle" aria-busy={busy}>
        <strong>
          {labels[action]} · {customer.code}
        </strong>
        <ErrorState error={step.error} onRetry={busy ? undefined : () => void submit()} />
        {busy && <p role="status">Đang lưu…</p>}
      </section>
    );
  return (
    <ConfirmDialog
      open
      title={questions(action === "deactivate" ? customer.name : customer.code)[action]}
      description={
        action === "deactivate"
          ? "Giữ phiếu cũ và nháp. Mở lại khách để lập hoặc xác nhận phiếu."
          : customer.name + " · " + customer.code + " → " + states[targets[action]][0]
      }
      initialFocus={back}
      returnFocus={trigger}
      onCancel={cancel}
    >
      <div className="erp-lifecycle" aria-busy={busy}>
        {step.kind === "reason" && (
          <Field required label="Lý do thay đổi" error={invalid}>
            <textarea
              ref={input}
              value={reason}
              disabled={busy}
              aria-invalid={!!invalid}
              onChange={(event) => {
                setReason(event.target.value);
                setInvalid(undefined);
              }}
            />
          </Field>
        )}
        {(step.kind === "review" || uncertain) && (
          <p>Lý do thay đổi: {step.command.intent.reason}</p>
        )}
        {step.kind === "uncertain" ? (
          <ErrorState error={step.error} onRetry={busy ? undefined : () => void submit()} />
        ) : (
          "error" in step &&
          step.error && (
            <p className="a-error" role="alert">
              {step.error.message}
            </p>
          )
        )}
        {busy && <p role="status">{step.kind === "reason" ? "Đang kiểm tra…" : "Đang lưu…"}</p>}
        <div className="a-actions a-right">
          <Button ref={back} onClick={cancel} disabled={busy}>
            Quay lại
          </Button>
          {(step.kind === "reason" || step.kind === "review") && (
            <Button
              loading={busy}
              variant={
                step.kind === "review" && (action === "delete" || action === "deactivate")
                  ? "destructive"
                  : "primary"
              }
              onClick={(event) => {
                if (event.detail > 1) back.current?.focus();
                else void submit();
              }}
            >
              {step.kind === "reason" ? "Xem lại" : "Xác nhận"}
            </Button>
          )}
        </div>
      </div>
    </ConfirmDialog>
  );
}
