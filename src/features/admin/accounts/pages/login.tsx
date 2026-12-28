import { useEffect, useRef, useState } from "react";
import { AdminHttpError } from "@/lib/admin-http";
import { FactorInput } from "../factor-input";
import { PasswordForm } from "../password-form";
import { useAdmin } from "../../services/context";
import { Button, Card, Field } from "../../shared/ui/primitives";
import { Leaf, Eye, EyeOff, ArrowRight } from "lucide-react";
import { site } from "@/platform/site";
export function Login() {
  const { login, logout, http, authNotice } = useAdmin();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [otp, setOtp] = useState<string[] | null>(null);
  const [recovery, setRecovery] = useState<string | null>(null);
  const incomplete =
    otp !== null && (recovery === null ? otp.some((digit) => !digit) : recovery.length !== 19);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [requiredChange, setRequiredChange] = useState(false);
  const [status, setStatus] = useState("");
  const [retryAt, setRetryAt] = useState(0);
  const [now, setNow] = useState(Date.now);
  const [lockedUsername, setLockedUsername] = useState("");
  const waiting = username.trim().toLowerCase() === lockedUsername && retryAt > now;
  const checking = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    checking.current = controller;
    http
      ?.passwordChangePending(controller.signal)
      .then((pending) => {
        if (!controller.signal.aborted) setRequiredChange(pending);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [http]);
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [waiting]);
  return (
    <div className="a-login">
      <div className="a-login-story">
        <Leaf size={30} />
        <p>{site.name} · Không gian quản trị</p>
        <h1>
          Một nơi gọn gàng.
          <br />
          Cho mọi ý tưởng lớn.
        </h1>
        <p>Sản phẩm, nội dung và công việc hằng ngày — kết nối trong một không gian.</p>
      </div>
      <div className="a-login-form">
        <Card>
          <span className="a-wordmark">
            {site.admin.title.charAt(0)}
            <span>{site.admin.title}</span>
          </span>
          {status && <p role="status">{status}</p>}
          {requiredChange && http ? (
            <>
              <h2>Đổi mật khẩu để tiếp tục</h2>
              <PasswordForm
                requiredChange
                username={username}
                onChange={async (_, newPassword) => {
                  try {
                    await http.changeRequiredPassword(newPassword, newPassword);
                  } catch (cause) {
                    if (!(cause instanceof AdminHttpError) || cause.status !== 401) throw cause;
                    setRequiredChange(false);
                    setError("Yêu cầu đổi mật khẩu đã hết hạn. Vui lòng đăng nhập lại.");
                    return;
                  }
                  setRequiredChange(false);
                  setStatus("Đã cập nhật mật khẩu. Vui lòng đăng nhập lại.");
                }}
              />
              <Button
                variant="ghost"
                onClick={async () => {
                  await logout();
                  setRequiredChange(false);
                }}
              >
                Quay lại đăng nhập
              </Button>
            </>
          ) : (
            <>
              <h2>Chào mừng trở lại</h2>
              <p>Đăng nhập để quản lý công việc của bạn.</p>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (busy || waiting || incomplete) return;
                  checking.current?.abort();
                  setStatus("");
                  setBusy(true);
                  setError("");
                  try {
                    await login(
                      otp === null
                        ? { username, password }
                        : { username, password, otp: recovery ?? otp.join("") },
                    );
                  } catch (e) {
                    if (
                      e instanceof AdminHttpError &&
                      (e.code === "MFA_REQUIRED" || e.code === "MFA_INVALID")
                    ) {
                      setVisible(false);
                      setRecovery((value) => (value === null ? null : ""));
                      setOtp(Array<string>(6).fill(""));
                      if (e.code === "MFA_INVALID") setError(e.message);
                      return;
                    }
                    setOtp(null);
                    setRecovery(null);
                    if (e instanceof AdminHttpError && e.code === "PASSWORD_CHANGE_REQUIRED") {
                      setPassword("");
                      setRequiredChange(true);
                    } else if (e instanceof AdminHttpError && e.code === "LOGIN_LOCKED") {
                      setPassword("");
                      const lock = e.details as
                        { retryAt?: string; adminUnlockRequired?: boolean } | undefined;
                      if (lock?.retryAt) {
                        setLockedUsername(username.trim().toLowerCase());
                        setRetryAt(Date.parse(lock.retryAt));
                        setNow(Date.now());
                      } else
                        setError(
                          "Tài khoản đang bị khóa. Vui lòng liên hệ quản trị viên để mở khóa.",
                        );
                    } else setError(e instanceof Error ? e.message : "Không thể đăng nhập.");
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <Field label="Tên tài khoản">
                  <input
                    autoComplete="username"
                    required
                    value={username}
                    disabled={busy}
                    onChange={(e) => {
                      setUsername(e.target.value);
                      setOtp(null);
                      setRecovery(null);
                      setError("");
                    }}
                  />
                </Field>
                <Field label="Mật khẩu">
                  <span className="a-password-control">
                    <input
                      type={visible ? "text" : "password"}
                      autoComplete="current-password"
                      required
                      value={password}
                      disabled={busy}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        setOtp(null);
                        setRecovery(null);
                        setError("");
                      }}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={visible ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
                      onClick={() => setVisible(!visible)}
                    >
                      {visible ? <EyeOff size={18} /> : <Eye size={18} />}
                    </Button>
                  </span>
                </Field>
                {otp !== null && (
                  <FactorInput
                    recovery={recovery}
                    digits={otp}
                    invalid={!!error}
                    disabled={busy}
                    onChange={(next, code) => {
                      setRecovery(code);
                      setOtp(next);
                      setError("");
                    }}
                  />
                )}
                {(error || (otp === null && authNotice)) && (
                  <p role="alert" className="a-error">
                    {error || authNotice}
                  </p>
                )}
                {waiting && (
                  <p role="status">Có thể thử lại sau {Math.ceil((retryAt - now) / 1000)} giây.</p>
                )}
                <Button
                  type="submit"
                  variant="primary"
                  loading={busy}
                  disabled={waiting || incomplete}
                >
                  Đăng nhập <ArrowRight size={16} />
                </Button>
              </form>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}
