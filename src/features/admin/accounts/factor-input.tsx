import { Button, Field } from "../shared/ui/primitives";
import { AuthenticatorCode } from "./authenticator-code";
export function FactorInput({
  digits,
  recovery,
  disabled,
  invalid,
  onChange,
}: {
  digits: string[];
  recovery: string | null;
  disabled: boolean;
  invalid: boolean;
  onChange: (digits: string[], recovery: string | null) => void;
}) {
  return (
    <div className="a-factor-input">
      {recovery === null ? (
        <AuthenticatorCode
          digits={digits}
          disabled={disabled}
          invalid={invalid}
          onChange={(next) => onChange(next, null)}
        />
      ) : (
        <Field label="Mã khôi phục">
          <input
            required
            autoComplete="off"
            type="password"
            disabled={disabled}
            placeholder="XXXX-XXXX-XXXX-XXXX"
            value={recovery}
            onChange={(e) =>
              onChange(
                digits,
                e.target.value
                  .toUpperCase()
                  .replace(/[^A-F0-9]/g, "")
                  .slice(0, 16)
                  .match(/.{1,4}/g)
                  ?.join("-") ?? "",
              )
            }
          />
        </Field>
      )}
      <Button
        variant="link"
        type="button"
        disabled={disabled}
        onClick={() =>
          onChange(
            digits.map(() => ""),
            recovery === null ? "" : null,
          )
        }
      >
        {recovery === null ? "Dùng mã khôi phục" : "Dùng ứng dụng Authenticator"}
      </Button>
    </div>
  );
}
