import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { PasswordForm } from "@/features/admin/accounts/password-form";
import { AccountForm } from "@/features/admin/accounts/account-form";
import { profile } from "./helpers/http-client";

const rules = () =>
  within(screen.getByRole("list", { name: "Yêu cầu mật khẩu" })).getAllByRole("listitem");

it("keeps every rule neutral until typing, then announces progress without exposing the password", () => {
  render(<PasswordForm onChange={vi.fn()} username="staff" />);
  expect(rules()).toHaveLength(6);
  expect(rules().every((rule) => rule.dataset.state === "neutral")).toBe(true);
  expect(screen.getByRole("status")).toHaveAttribute("aria-live", "polite");
  fireEvent.change(screen.getByLabelText("Mật khẩu mới"), { target: { value: "short" } });
  expect(rules().filter((rule) => rule.dataset.state === "met")).toHaveLength(2);
  expect(rules().filter((rule) => rule.dataset.state === "unmet")).toHaveLength(4);
  expect(screen.getByRole("status")).toHaveTextContent("Đạt 2/6 yêu cầu");
  expect(screen.getByRole("status")).not.toHaveTextContent("short");
  fireEvent.change(screen.getByLabelText("Mật khẩu mới"), {
    target: { value: "Only-test-Form!99" },
  });
  expect(rules().every((rule) => rule.dataset.state === "met")).toBe(true);
  expect(screen.getByLabelText("Mật khẩu mới")).toHaveAttribute(
    "aria-describedby",
    screen.getByRole("list").id,
  );
});

it("uses the same checklist on forced change without requiring the old password", () => {
  render(<PasswordForm requiredChange onChange={vi.fn()} />);
  expect(screen.queryByLabelText("Mật khẩu hiện tại")).not.toBeInTheDocument();
  expect(rules()).toHaveLength(5);
});

it.each([false, true])(
  "shares rules in account creation/reset (existing=%s), preserving optional empty resets",
  (existing) => {
    render(
      <AccountForm
        initial={existing ? { ...profile, active: true, createdAt: "", updatedAt: "" } : undefined}
        roles={[]}
        onSave={vi.fn()}
      />,
    );
    expect(rules().every((rule) => rule.dataset.state === "neutral")).toBe(true);
    const input = screen.getByLabelText(existing ? /^Mật khẩu mới/ : "Mật khẩu");
    fireEvent.change(input, { target: { value: "Only-test-Form!99" } });
    expect(rules().every((rule) => rule.dataset.state === "met")).toBe(true);
    fireEvent.change(input, { target: { value: "" } });
    expect(rules().every((rule) => rule.dataset.state === "neutral")).toBe(true);
  },
);

it("marks failing empty rules on submit without sending an account", () => {
  const save = vi.fn();
  const view = render(<AccountForm roles={[]} onSave={save} />);
  fireEvent.submit(view.container.querySelector("form")!);
  expect(rules().some((rule) => rule.dataset.state === "unmet")).toBe(true);
  expect(screen.getByRole("alert")).toHaveTextContent("Ít nhất 12 ký tự");
  expect(save).not.toHaveBeenCalled();
});

it("also reveals empty failures when native required-field validation prevents submit", () => {
  const save = vi.fn();
  render(<AccountForm roles={[]} onSave={save} />);
  fireEvent.invalid(screen.getByLabelText("Mật khẩu"));
  expect(rules().some((rule) => rule.dataset.state === "unmet")).toBe(true);
  expect(save).not.toHaveBeenCalled();
});

it("does not expose password controls or a checklist for read-only accounts", () => {
  render(<AccountForm roles={[]} readOnly onSave={vi.fn()} />);
  expect(screen.queryByRole("list", { name: "Yêu cầu mật khẩu" })).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Mật khẩu")).not.toBeInTheDocument();
});
