import { CheckCircle2, Circle, XCircle } from "lucide-react";
import { passwordRequirements } from "./password-requirements";

export function PasswordRules({
  value,
  username = "",
  submitted = false,
  id,
}: {
  value: string;
  username?: string;
  submitted?: boolean;
  id: string;
}) {
  const rules = passwordRequirements(value, username);
  const active = value.length > 0 || submitted;
  const met = rules.filter((rule) => rule.met).length;
  return (
    <div className="a-password-rules">
      <p className="a-password-rules-status" role="status" aria-live="polite" aria-atomic="true">
        {active ? `Đạt ${met}/${rules.length} yêu cầu` : "Chưa nhập mật khẩu"}
      </p>
      <ul id={id} aria-label="Yêu cầu mật khẩu">
        {rules.map((rule) => {
          const state = !active ? "neutral" : rule.met ? "met" : "unmet";
          const Icon = !active ? Circle : rule.met ? CheckCircle2 : XCircle;
          return (
            <li key={rule.text} data-state={state}>
              <Icon size={16} aria-hidden="true" />
              <span>
                <span className="a-password-rule-state">
                  {!active ? "Chưa kiểm tra: " : rule.met ? "Đạt: " : "Chưa đạt: "}
                </span>
                {rule.text}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
