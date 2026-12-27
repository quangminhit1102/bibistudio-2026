import { ShieldCheck } from "lucide-react";
import { useEffect, useId, useRef } from "react";

export function AuthenticatorCode({
  digits,
  disabled,
  invalid,
  onChange,
}: {
  digits: string[];
  disabled: boolean;
  invalid: boolean;
  onChange: (next: string[]) => void;
}) {
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  const hint = useId();

  useEffect(() => {
    if (!disabled) inputs.current[0]?.focus();
  }, [disabled]);

  function insert(index: number, text: string) {
    const value = text.replace(/[\s-]/g, "");
    if (!/^\d{1,6}$/.test(value)) return;
    // A full code from paste or mobile autofill replaces all six slots.
    const start = value.length === digits.length ? 0 : index;
    const next = [...digits];
    next.splice(start, value.length, ...value.slice(0, digits.length - start));
    onChange(next);
    inputs.current[Math.min(start + value.length, digits.length - 1)]?.focus();
  }

  function clear(index: number) {
    onChange(digits.map((digit, i) => (i === index ? "" : digit)));
    inputs.current[index]?.focus();
  }

  return (
    <fieldset className="a-otp" aria-describedby={hint} disabled={disabled}>
      <legend>
        <ShieldCheck size={16} aria-hidden="true" />
        Mã Authenticator
      </legend>
      <div className="a-otp-digits">
        {digits.map((digit, index) => (
          <input
            key={index}
            ref={(input) => {
              inputs.current[index] = input;
            }}
            aria-label={`Chữ số ${index + 1} trên 6`}
            aria-invalid={invalid}
            autoComplete={index === 0 ? "one-time-code" : "off"}
            inputMode="numeric"
            pattern="[0-9]"
            maxLength={index === 0 ? 6 : 1}
            required
            value={digit}
            placeholder="–"
            onFocus={(event) => event.currentTarget.select()}
            onClick={(event) => event.currentTarget.select()}
            onChange={({ target }) => (target.value ? insert(index, target.value) : clear(index))}
            onPaste={(event) => {
              event.preventDefault();
              insert(index, event.clipboardData.getData("text"));
            }}
            onKeyDown={(event) => {
              if (event.key === "Backspace") {
                event.preventDefault();
                clear(!digit && index > 0 ? index - 1 : index);
              } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                event.preventDefault();
                inputs.current[index + (event.key === "ArrowLeft" ? -1 : 1)]?.focus();
              }
            }}
          />
        ))}
      </div>
      <small id={hint}>Nhập hoặc dán mã 6 chữ số từ ứng dụng.</small>
    </fieldset>
  );
}
