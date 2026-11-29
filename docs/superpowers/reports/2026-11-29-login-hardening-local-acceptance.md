# Login Hardening — Biên bản nghiệm thu local

Ngày: 2026-11-29. Phạm vi: triển khai + kiểm chứng **local** (chưa phát hành production, không đụng dữ liệu/credential production).

Spec: `docs/superpowers/specs/2026-11-27-login-hardening-design.md`
Plan: `docs/superpowers/plans/2026-11-27-login-hardening.md`

## Kết quả kiểm chứng tự động

| Lệnh | Kết quả |
|---|---|
| `node --test backend/test/*.test.mjs` | **307 pass · 0 fail · 3 skip** |
| `vitest run --config vitest.admin.config.ts` | **521 pass · 0 fail** |
| `node --test scripts/auth-release.test.mjs scripts/auth-rollback.test.mjs scripts/auth-deploy.test.mjs` | **7 pass · 0 fail** |
| `tsc --noEmit` (FE) + `tsc -p backend/tsconfig.build.json` (BE) | pass |
| `node scripts/build.mjs` | thành công — manifest `schemaVersion: 8`, `database.requiredMin/compatibleMax: 5` (có `005_login_security.sql`) |

Lưu ý ESLint: chạy local trên Windows báo 20261 lỗi `Delete ␍` (prettier/prettier) thuần CRLF do `core.autocrlf=true`; **0 lỗi thực**. CI chạy Linux (LF) sẽ pass.

## Kiểm chứng UI thực tế (Playwright, `npm run dev`)

Đã chạy FE/BE/MySQL local (`http://localhost:5173`), đăng nhập bằng tài khoản seed local.

1. **Bắt buộc đổi mật khẩu (Task 3)**: đăng nhập `admin` bằng mật khẩu cũ (không đạt policy) → chuyển form "Đổi mật khẩu để tiếp tục" (challenge), không cấp access token.
2. **Chính sách mật khẩu (Task 1/5)**: nhập `weakpass` → checklist báo thiếu "Ít nhất 12 ký tự/hoa/thường/số/đặc biệt"; submit bị chặn client-side với lỗi "Ít nhất 12 ký tự".
3. **Đổi mật khẩu thành công (Task 3)**: nhập `AnToanMatKhau2026!@` → "Đã cập nhật mật khẩu. Vui lòng đăng nhập lại." → đăng nhập lại bằng mật khẩu mới → vào dashboard đầy đủ.
4. **Khóa đăng nhập (Task 2)**: `user01` sai 5 lần → khi nhập đúng mật khẩu, trả "Tài khoản đang bị khóa. Vui lòng liên hệ quản trị viên để mở khóa." (sai mật khẩu vẫn chỉ báo generic, không lộ trạng thái khóa).
5. **Mở khóa admin (Task 4)**: bảng Tài khoản hiển thị badge "Đã khóa đăng nhập" tách biệt với "Hoạt động"; menu "Mở khóa đăng nhập" → xác nhận → badge biến mất.

Screenshots (`.superpowers/evidence/`):
- `login-hardening-mandatory-change.png` — form bắt buộc đổi mật khẩu.
- `login-hardening-dashboard-relogin.png` — dashboard sau đăng nhập lại.
- `login-hardening-account-locked.png` — thông báo tài khoản bị khóa.
- `login-hardening-admin-unlock.png` — bảng tài khoản sau mở khóa.

## File đã thay đổi (commit `d7e3ce6`)

- Migration: `backend/migrations/005_login_security.sql` (tables `user_login_security`, `password_change_challenges`).
- Backend auth: `backend/src/auth/{login-security,password-change,service,routes,cleanup}.ts` (thêm `password-policy.ts` ở commit trước `3d4ce97`).
- Accounts/unlock: `backend/src/accounts/{routes,service,repository}.ts`, `backend/src/authorization/registry.ts`.
- Seed/probe/release: `backend/src/db/{seed,probe-cli,probe-identity,release-probe}.ts`, `backend/src/http/contracts.ts`, `backend/src/profile/service.ts`.
- Ops release: `ops/{deploy,database-lifecycle,database-metadata}.cjs`.
- Frontend UI: `src/features/admin/accounts/**` (`login.tsx`, `password-form.tsx`, `password-requirements.ts`, `server-accounts.tsx`, `server-profile.tsx`, `account-form.tsx`, `http-api.ts`, `profile-api.ts`), `src/features/admin/shell/admin-layout.tsx`, `src/lib/admin-http.ts`.
- Tests: `backend/test/*` (login-security, password-change, account-unlock, runtime, migrations, schema-status, release-acceptance…), `tests/admin/*` (password-form, server-profile, server-navigation), `scripts/auth-{release,rollback,deploy}.test.mjs`.

## Các gate còn lại trước production

1. **Xoay credential `bibi_release_probe`**: probe cũng bị ép đổi mật khẩu; cần quy trình xoay credential + đồng bộ `RELEASE_PROBE_PASSWORD`/probe secret trên hosting trước khi phát hành (không được miễn trừ probe).
2. **Bản rollback giữ enforcement**: rollback về code cũ sẽ bỏ qua khóa/chính sách mới (dù DB tương thích). Cần một bản rollback đã kiểm thử giữ đầy đủ enforcement; không dùng restore DB làm rollback mặc định (mất dữ liệu mới).
3. **Không phát hành production trong đợt này**; không sửa dữ liệu/credential production.

## Giới hạn

- Chỉ kiểm chứng local (MySQL disposable + seed local). Chưa kiểm chứng ngưỡng thời gian Master (60/300/900/3600s) bằng UI thật — đã phủ bằng test clock trong `backend/test/login-security.test.mjs`.
- Chưa kiểm chứng giao diện mobile bằng browser thật (đã phủ bằng `tests/admin/*.test.tsx`).
