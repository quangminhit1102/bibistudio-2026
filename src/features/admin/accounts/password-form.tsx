import { useId, useRef, useState } from "react";
import { Button, Field } from "../shared/ui/primitives";
import { passwordRequirements } from "./password-requirements";
import { AdminHttpError } from "@/lib/admin-http";
import { PasswordRules } from "./password-rules";

const empty = { current: "", next: "", again: "" };
function refusal({ current, next, again }: typeof empty, username: string): string {
  if (next !== again) return "Hai ô mật khẩu mới không khớp";
  if (next === current) return "Mật khẩu mới phải khác mật khẩu hiện tại";
  return passwordRequirements(next, username).find((rule) => !rule.met)?.text ?? "";
}
export function PasswordForm({
  onChange,
  requiredChange = false,
  username = "",
}: {
  requiredChange?: boolean;
  username?: string;
  onChange: (currentPassword: string, newPassword: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState(empty),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const sending = useRef(false);
  const rulesId = useId();
  const [submitted, setSubmitted] = useState(false);
  const [visible, setVisible] = useState(false);
  const filled = (requiredChange || !!draft.current) && !!draft.next && !!draft.again;
  const input = (key: keyof typeof empty, autoComplete: string) => (
    <input
      type={visible ? "text" : "password"}
      value={draft[key]}
      autoComplete={autoComplete}
      aria-describedby={key === "next" ? rulesId : undefined}
      disabled={busy}
      onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
    />
  );
  return (
    <form
      className="a-account-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setSubmitted(true);
        if (!filled || sending.current) return;
        const problem = refusal(draft, username);
        setError(problem);
        if (problem) return;
        sending.current = true;
        setBusy(true);
        try {
          await onChange(draft.current, draft.next);
          setDraft(empty);
          setSubmitted(false);
        } catch (cause) {
          const details =
            cause instanceof AdminHttpError && Array.isArray(cause.details) ? cause.details : [];
          setError(
            details.find((item) => typeof item?.message === "string")?.message ??
              (cause instanceof Error ? cause.message : "Không thể đổi mật khẩu"),
          );
        } finally {
          sending.current = false;
          setBusy(false);
        }
      }}
    >
      <div className="a-form-grid">
        {!requiredChange && (
          <Field label="Mật khẩu hiện tại">{input("current", "current-password")}</Field>
        )}
        <Field label="Mật khẩu mới">{input("next", "new-password")}</Field>
        <Field label="Nhập lại mật khẩu mới">{input("again", "new-password")}</Field>
      </div>
      <label>
        <input
          type="checkbox"
          checked={visible}
          onChange={(event) => setVisible(event.target.checked)}
        />{" "}
        Hiện mật khẩu
      </label>
      <PasswordRules id={rulesId} value={draft.next} username={username} submitted={submitted} />
      <p className="a-password-hint">
        Tránh mật khẩu phổ biến. Sau khi đổi, bạn cần đăng nhập lại trên mọi thiết bị.
      </p>
      <div className="a-form-footer">
        <Button variant="primary" type="submit" disabled={!filled} loading={busy}>
          Đổi mật khẩu
        </Button>
      </div>
      {error && (
        <div role="alert" className="a-error">
          {error}
        </div>
      )}
    </form>
  );
}
