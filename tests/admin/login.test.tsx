import { AdminHttpError } from "../../src/lib/admin-http";
import { expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { Login } from "../../src/features/admin/accounts/pages/login";
const login = vi.fn().mockRejectedValue(new Error("Thông tin đăng nhập không đúng."));
vi.mock("../../src/features/admin/services/context", () => ({
  useAdmin: () => ({ login, authNotice: "Vui lòng đăng nhập lại" }),
}));
it("submits credentials and preserves username after failure, allows password visibility", async () => {
  render(<Login />);
  fireEvent.change(screen.getByLabelText("Tên tài khoản"), { target: { value: "bibi.admin" } });
  fireEvent.change(screen.getByLabelText("Mật khẩu", { exact: true }), {
    target: { value: "wrong" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Hiện mật khẩu" }));
  expect(screen.getByLabelText("Mật khẩu", { exact: true })).toHaveAttribute("type", "text");
  fireEvent.submit(screen.getByRole("button", { name: "Đăng nhập" }).closest("form")!);
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent("Thông tin đăng nhập không đúng."),
  );
  expect(screen.getByLabelText("Tên tài khoản")).toHaveValue("bibi.admin");
  expect(login).toHaveBeenCalledWith({ username: "bibi.admin", password: "wrong" });
});

it("asks for a six digit OTP only when requested, clears failures and resets on account change", async () => {
  login
    .mockRejectedValueOnce(new AdminHttpError(401, "MFA_REQUIRED", "Mã"))
    .mockRejectedValueOnce(new AdminHttpError(401, "MFA_INVALID", "Mã không hợp lệ"));
  render(<Login />);
  const username = screen.getByLabelText("Tên tài khoản");
  fireEvent.change(username, { target: { value: "user01" } });
  fireEvent.change(screen.getByLabelText("Mật khẩu", { exact: true }), {
    target: { value: "sample" },
  });
  const form = screen.getByRole("button", { name: "Đăng nhập" }).closest("form")!;
  expect(screen.queryByLabelText("Mã Authenticator")).toBeNull();
  fireEvent.submit(form);
  const otp = await screen.findByLabelText("Mã Authenticator");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(otp).toHaveAttribute("autocomplete", "one-time-code");
  fireEvent.change(otp, { target: { value: "012345" } });
  fireEvent.submit(form);
  expect(await screen.findByRole("alert")).toHaveTextContent("Mã không hợp lệ");
  expect(login).toHaveBeenLastCalledWith({ username: "user01", password: "sample", otp: "012345" });
  expect(otp).toHaveValue("");
  fireEvent.change(username, { target: { value: "user02" } });
  expect(screen.queryByLabelText("Mã Authenticator")).toBeNull();
});
