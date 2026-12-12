import { afterEach, expect, test, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { AccountForm } from "../../src/features/admin/accounts/account-form";
import {
  isReleaseProbe,
  protectedAccountMessage,
} from "../../src/features/admin/accounts/protection";
import { saveProfile } from "../../src/features/admin/accounts/profile-service";
import { defaultPermissions } from "../../src/features/admin/accounts/permissions";
import { createAdminStore } from "../../src/features/admin/demo/store";
import { seedBase } from "../../src/features/admin/demo/clock";
import { createEntityService } from "../../src/features/admin/services/entity-service";
import { profile } from "./helpers/http-client";

const store = createAdminStore("protected-probe-test");
afterEach(() => store.reset());

test("probe account form is read-only and explains the protection", () => {
  const save = vi.fn();
  render(
    <AccountForm
      initial={{
        ...profile,
        username: "bibi_release_probe",
        active: true,
        createdAt: "2026-11-04T00:00:00Z",
        updatedAt: "2026-11-04T00:00:00Z",
      }}
      roles={[]}
      onSave={save}
    />,
  );
  expect(screen.getByRole("textbox", { name: "Tên tài khoản" })).toHaveAttribute("readonly");
  expect(screen.getByRole("textbox", { name: "Tên hiển thị" })).toHaveAttribute("readonly");
  expect(screen.queryByLabelText("Mật khẩu mới")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Lưu thông tin" })).not.toBeInTheDocument();
  expect(screen.getByText(protectedAccountMessage)).toBeInTheDocument();
  expect(save).not.toHaveBeenCalled();
});

test("reserved-name recognition handles missing and normal accounts without protecting them", () => {
  expect(isReleaseProbe()).toBe(false);
  expect(isReleaseProbe({})).toBe(false);
  expect(isReleaseProbe({ username: "user01" })).toBe(false);
  expect(isReleaseProbe({ username: " BIBI_RELEASE_PROBE " })).toBe(true);
});

test("demo probe cannot be created, renamed, edited, promoted, deactivated or deleted", async () => {
  const probe = {
    ...seedBase("probe"),
    name: "Kiểm tra phát hành",
    username: "bibi_release_probe",
    email: "probe@example.test",
    roleId: "viewer",
    active: true,
    lastLogin: null,
  };
  await store.transaction(["roles", "users"], async (tx) => {
    await tx.put("roles", {
      ...seedBase("super-admin"),
      name: "Super Admin",
      permissions: defaultPermissions("super-admin"),
    });
    await tx.put("roles", { ...seedBase("viewer"), name: "Viewer", permissions: {} });
    await tx.put("users", probe);
    await tx.put("users", {
      ...probe,
      id: "ordinary",
      username: "ordinary",
      email: "ordinary@example.test",
    });
  });
  const service = createEntityService(store, "users", () => ({
    userId: "admin",
    roleId: "super-admin",
  }));
  for (const input of [
    { name: "Changed" },
    { username: "renamed" },
    { active: false },
    { roleId: "super-admin" },
    { email: "changed@example.test" },
  ]) {
    await expect(service.update(probe.id, input, probe.revision)).rejects.toMatchObject({
      code: "forbidden",
      message: protectedAccountMessage,
    });
  }
  await expect(service.remove(probe.id, probe.revision)).rejects.toMatchObject({
    code: "forbidden",
  });
  await expect(
    service.create({ ...probe, username: " BIBI_RELEASE_PROBE " }),
  ).rejects.toMatchObject({ code: "forbidden" });
  await expect(
    service.update("ordinary", { username: "BIBI_RELEASE_PROBE" }, 1),
  ).rejects.toMatchObject({ code: "forbidden" });
  await expect(
    saveProfile(
      store,
      { userId: probe.id, roleId: "viewer" },
      {
        name: "Changed",
        email: probe.email,
      },
      probe.revision,
    ),
  ).rejects.toMatchObject({ code: "forbidden" });
  expect(await store.get("users", probe.id)).toEqual(probe);
  expect((await service.get(probe.id)).username).toBe("bibi_release_probe");
  const updated = await service.update("ordinary", { name: "Allowed" }, 1);
  expect(updated.name).toBe("Allowed");
});
