import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import { ShieldCheck } from "lucide-react";
import { site } from "@/platform/site";
import { useAdmin } from "../services/context";
import { Button, Card, Field, useNotice } from "../shared/ui/primitives";
import { AuthenticatorCode } from "./authenticator-code";
import { FactorInput } from "./factor-input";

interface Status {
  enabled: boolean;
  managed: boolean;
  required: boolean;
  available: boolean;
  remaining?: number;
}
interface Setup {
  seed: string;
  codes: string[];
  ticket: string;
}
const emptyOtp = () => Array<string>(6).fill("");
const path = "/api/auth/mfa";
function SetupQr({ seed, username }: { seed: string; username: string }) {
  const issuer = encodeURIComponent(site.admin.title);
  const uri = `otpauth://totp/${issuer}:${encodeURIComponent(username)}?secret=${seed}&issuer=${issuer}&digits=6&period=30`;
  return (
    <>
      <strong>1 · Thêm tài khoản vào Authenticator</strong>
      <p>Mở Google Authenticator, nhấn dấu + và quét mã QR. Hoàn tất trong 10 phút.</p>
      <QRCodeSVG value={uri} size={212} marginSize={4} title="Mã QR thiết lập Authenticator" />
      <details>
        <summary>Đang dùng cùng điện thoại? Nhập khóa thủ công</summary>
        <code>{seed}</code>
      </details>
    </>
  );
}
export function MfaSettings({ username, blocked }: { username: string; blocked: boolean }) {
  const { http, session, logout } = useAdmin();
  const notice = useNotice();
  const status = useQuery({
    queryKey: ["bibi-admin", "self-mfa", session?.userId],
    queryFn: ({ signal }) => http!.request<Status>(path, { signal }),
    retry: false,
  });
  const [editing, setEditing] = useState(false);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [scanned, setScanned] = useState(false);
  const [saved, setSaved] = useState(false);
  const [password, setPassword] = useState("");
  const [digits, setDigits] = useState(emptyOtp);
  const [recovery, setRecovery] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const info = status.data;
  const enabled = info?.enabled;
  function reset() {
    setEditing(false);
    setSetup(null);
    setScanned(false);
    setSaved(false);
    setPassword("");
    setDigits(emptyOtp());
    setRecovery(null);
    setError("");
  }
  useEffect(() => {
    if (!setup) return;
    const timer = window.setTimeout(() => {
      reset();
      setError("Thiết lập đã hết hạn. Vui lòng bắt đầu lại.");
    }, 600000);
    return () => window.clearTimeout(timer);
  }, [setup]);
  const otp = recovery ?? digits.join("");
  const ready = setup
    ? saved && digits.join("").length === 6
    : password.length > 0 && (!enabled || otp.length === (recovery === null ? 6 : 19));
  async function submit() {
    if (busy || blocked || !ready) return;
    setBusy(true);
    setError("");
    try {
      if (!enabled && !setup) {
        const result = await http!.request<Setup>(path, {
          method: "POST",
          body: { action: "start", password },
        });
        setPassword("");
        setSetup(result);
        return;
      }
      await http!.request(path, {
        method: "POST",
        body: setup
          ? { action: "confirm", ticket: setup.ticket, otp }
          : { action: "disable", password, otp },
      });
      reset();
      await logout();
      notice(
        enabled
          ? "Đã tắt xác thực hai bước. Vui lòng đăng nhập lại."
          : "Đã bật xác thực hai bước. Đăng nhập lại với mã mới.",
      );
    } catch (e) {
      setDigits(emptyOtp());
      setRecovery((value) => (value === null ? null : ""));
      setError(e instanceof Error ? e.message : "Không thể thay đổi xác thực.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card>
      <section className="a-mfa-settings" aria-label="Bảo mật tài khoản">
        <h2 className="a-profile-section-title">
          <ShieldCheck size={19} />
          Xác thực hai bước
        </h2>
        {status.isError ? (
          <Button onClick={() => void status.refetch()}>Tải lại trạng thái bảo mật</Button>
        ) : !info ? (
          <p>Đang kiểm tra…</p>
        ) : (
          <>
            <strong>
              {enabled ? "Đã bật" : "Chưa bật"}
              {info.remaining !== undefined && ` · Còn ${info.remaining} mã khôi phục`}
            </strong>
            {info.managed ? (
              <p>
                Authenticator do quản trị viên thiết lập. Liên hệ quản trị viên nếu cần đổi thiết
                bị.
              </p>
            ) : !info.available ? (
              <p>Máy chủ chưa được cấu hình để tự thiết lập Authenticator.</p>
            ) : enabled && info.required ? (
              <p>Tài khoản này bắt buộc dùng xác thực hai bước.</p>
            ) : !editing ? (
              <>
                <p>
                  Khi đăng nhập, bạn cần thêm mã 6 chữ số từ ứng dụng Authenticator sau khi nhập mật
                  khẩu.
                </p>
                <Button
                  disabled={blocked}
                  variant={enabled ? "outline" : "primary"}
                  onClick={() => {
                    reset();
                    setEditing(true);
                  }}
                >
                  {enabled ? "Tắt xác thực hai bước" : "Bật xác thực hai bước"}
                </Button>
              </>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void submit();
                }}
              >
                {!setup ? (
                  <>
                    <Field label="Xác nhận mật khẩu hiện tại">
                      <input
                        type="password"
                        autoComplete="current-password"
                        required
                        disabled={busy}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                      />
                    </Field>
                    {enabled && (
                      <FactorInput
                        digits={digits}
                        recovery={recovery}
                        disabled={busy}
                        invalid={!!error}
                        onChange={(d, r) => {
                          setDigits(d);
                          setRecovery(r);
                          setError("");
                        }}
                      />
                    )}
                  </>
                ) : !scanned ? (
                  <SetupQr seed={setup.seed} username={username} />
                ) : (
                  <>
                    <strong>2 · Lưu mã khôi phục</strong>
                    <p>
                      Mỗi mã dùng được một lần khi mất điện thoại. Hãy lưu ở nơi an toàn. Bạn sẽ
                      không xem lại được các mã này.
                    </p>
                    <div className="a-mfa-codes">
                      {setup.codes.map((code) => (
                        <code key={code}>{code}</code>
                      ))}
                    </div>
                    <label>
                      <input
                        type="checkbox"
                        checked={saved}
                        onChange={(e) => setSaved(e.target.checked)}
                      />{" "}
                      Tôi đã lưu các mã khôi phục
                    </label>
                    <strong>3 · Xác nhận mã từ ứng dụng</strong>
                    <AuthenticatorCode
                      digits={digits}
                      disabled={busy}
                      invalid={!!error}
                      onChange={(d) => {
                        setDigits(d);
                        setError("");
                      }}
                    />
                  </>
                )}
                {(enabled || scanned) && (
                  <p>
                    Thao tác này sẽ đăng xuất tất cả thiết bị. Khi đăng nhập lại, hãy đợi mã mới.
                  </p>
                )}
                <div className="a-mfa-actions">
                  <Button type="button" disabled={busy} onClick={reset}>
                    Hủy
                  </Button>
                  {setup && !scanned ? (
                    <Button type="button" variant="primary" onClick={() => setScanned(true)}>
                      Đã thêm tài khoản
                    </Button>
                  ) : (
                    <Button
                      type="submit"
                      variant={enabled ? "destructive" : "primary"}
                      disabled={!ready || blocked}
                      loading={busy}
                    >
                      {enabled ? "Xác nhận tắt" : setup ? "Xác nhận bật" : "Tiếp tục"}
                    </Button>
                  )}
                </div>
              </form>
            )}
            {blocked && <p>Hãy lưu thay đổi hồ sơ trước khi tiếp tục.</p>}
          </>
        )}
        {error && (
          <p className="a-error" role="alert">
            {error}
          </p>
        )}
      </section>
    </Card>
  );
}
