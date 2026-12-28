import { AdminHttpError } from "../../src/lib/admin-http";
import { expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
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
  expect(screen.queryByRole("group", { name: "Mã Authenticator" })).toBeNull();
  fireEvent.submit(form);
  const group = await screen.findByRole("group", { name: "Mã Authenticator" });
  const digits = within(group).getAllByRole("textbox");
  expect(digits).toHaveLength(6);
  const [otp, second] = digits;
  await waitFor(() => expect(otp).toHaveFocus());
  const submit = screen.getByRole("button", { name: "Đăng nhập" });
  expect(submit).toBeDisabled();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(otp).toHaveAttribute("autocomplete", "one-time-code");
  fireEvent.change(otp, { target: { value: "0" } });
  expect(second).toHaveFocus();
  fireEvent.change(second, { target: { value: "x" } });
  expect(second).toHaveValue("");
  fireEvent.keyDown(second, { key: "Backspace" });
  await waitFor(() => expect(otp).toHaveFocus());
  expect(otp).toHaveValue("");
  fireEvent.paste(second, { clipboardData: { getData: () => "012 345" } });
  expect(digits.map((d) => (d as HTMLInputElement).value)).toEqual([..."012345"]);
  expect(submit).toBeEnabled();
  fireEvent.keyDown(digits[5], { key: "ArrowLeft" });
  expect(digits[4]).toHaveFocus();
  fireEvent.submit(form);
  expect(await screen.findByRole("alert")).toHaveTextContent("Mã không hợp lệ");
  expect(login).toHaveBeenLastCalledWith({ username: "user01", password: "sample", otp: "012345" });
  digits.forEach((d) => expect(d).toHaveValue(""));
  await waitFor(() => expect(otp).toHaveFocus());
  fireEvent.change(otp, { target: { value: "012345" } });
  expect(submit).toBeEnabled();
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.change(username, { target: { value: "user02" } });
  expect(screen.queryByRole("group", { name: "Mã Authenticator" })).toBeNull();
});

it("formats a recovery code, clears it on rejection and switches back to six digits", async () => {
  login
    .mockRejectedValueOnce(new AdminHttpError(401, "MFA_REQUIRED", "Mã"))
    .mockRejectedValueOnce(new AdminHttpError(401, "MFA_INVALID", "Mã không hợp lệ"));
  render(<Login />);
  fireEvent.change(screen.getByLabelText("Tên tài khoản"), { target: { value: "user01" } });
  fireEvent.change(screen.getByLabelText("Mật khẩu", { exact: true }), {
    target: { value: "sample" },
  });
  const submit = screen.getByRole("button", { name: "Đăng nhập" });
  fireEvent.submit(submit.closest("form")!);
  fireEvent.click(await screen.findByRole("button", { name: "Dùng mã khôi phục" }));
  const input = screen.getByLabelText("Mã khôi phục");
  fireEvent.change(input, { target: { value: "1234-abcd-5678-ef90" } });
  expect(input).toHaveValue("1234-ABCD-5678-EF90");
  fireEvent.submit(submit.closest("form")!);
  await waitFor(() => expect(input).toHaveValue(""));
  expect(login).toHaveBeenLastCalledWith({
    username: "user01",
    password: "sample",
    otp: "1234-ABCD-5678-EF90",
  });
  fireEvent.click(screen.getByRole("button", { name: "Dùng ứng dụng Authenticator" }));
  expect(
    within(screen.getByRole("group", { name: "Mã Authenticator" })).getAllByRole("textbox"),
  ).toHaveLength(6);
});
