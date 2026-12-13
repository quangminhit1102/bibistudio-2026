import { expect, test, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AdminProvider } from "../../src/features/admin/services/context";
import { createHttpAuthService } from "../../src/features/admin/accounts/auth/http-service";
import { createAdminHttp } from "../../src/lib/admin-http";
import { NoticeProvider } from "../../src/features/admin/shared/ui/primitives";
import Permissions from "../../src/features/admin/accounts/pages/permissions";
import { profile, grant, json, immediateLock } from "./helpers/http-client";
import * as adminModules from "../../src/features/admin/modules";
vi.mock("@tanstack/react-router", () => ({ useBlocker: () => ({ status: "idle" }) }));

test.each([false, true])(
  "ERP grant visibility follows module enablement (%s) without dropping hidden grants",
  async (erpEnabled) => {
    const original = adminModules.moduleEnabled;
    const toggle = vi
      .spyOn(adminModules, "moduleEnabled")
      .mockImplementation((id, enabled) => (id === "erp" ? erpEnabled : original(id, enabled)));
    localStorage.clear();
    const principal = { ...profile, fullAccess: true, isMaster: true };
    const erpCodes = [
      "sales_items.view",
      "customers.import",
      "pricing.update",
      "sales.confirm",
      "stock.override",
      "reports.view",
      "imports.commit",
      "catalogue_erp.read",
    ];
    const permissions = [
      "customer_access.view",
      "account.assign_role",
      "sales_slip.view",
      "customer.view",
      ...erpCodes,
    ].map((code) => ({ id: code, code, description: code }));
    const role = {
      id: "system-user",
      name: "Người dùng",
      description: "",
      isSystem: true,
      fullAccess: false,
      revision: 1,
      permissionIds: ["customer_access.view", "sales_items.view"],
    };
    let saved: Record<string, unknown> | undefined;
    const client = createAdminHttp({
      origin: "http://localhost",
      refreshLock: immediateLock,
      fetch: async (input, options) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith("refresh")) return json({ ...grant("memory-admin"), profile: principal });
        if (path.endsWith("profile")) return json(principal);
        if (options?.method === "PATCH") {
          saved = JSON.parse(String(options.body));
          return json({ ...role, ...saved, revision: 2 });
        }
        return json(path === "/api/permissions" ? permissions : [role]);
      },
    });
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={query}>
        <AdminProvider authFactory={() => createHttpAuthService({ client })}>
          <NoticeProvider>
            <Permissions />
          </NoticeProvider>
        </AdminProvider>
      </QueryClientProvider>,
    );
    try {
      await screen.findByRole("checkbox", { name: "account.assign_role" });
      for (const code of erpCodes)
        expect(Boolean(screen.queryByRole("checkbox", { name: code }))).toBe(erpEnabled);
      expect(screen.getByRole("checkbox", { name: "sales_slip.view" })).toBeTruthy();
      expect(screen.getByRole("checkbox", { name: "customer.view" })).toBeTruthy();
      await userEvent.setup().click(screen.getByRole("checkbox", { name: "account.assign_role" }));
      await userEvent.setup().click(screen.getByRole("button", { name: "Lưu phân quyền" }));
      expect(saved).toEqual({
        revision: 1,
        permissionIds: ["customer_access.view", "sales_items.view", "account.assign_role"],
      });
    } finally {
      view.unmount();
      query.clear();
      toggle.mockRestore();
    }
  },
);

test("permission editor uses server-defined actions and saves permission IDs with a role revision", async () => {
  localStorage.clear();
  const principal = { ...profile, fullAccess: true, isMaster: true };
  let saved: Record<string, unknown> | undefined;
  const roles = [
    {
      id: "system-user",
      name: "Người dùng",
      description: "",
      isSystem: true,
      fullAccess: false,
      revision: 1,
      permissionIds: ["customer_access.view"],
    },
  ];
  const permissions = [
    { id: "customer_access.view", code: "customer_access.view", description: "Xem khách truy cập" },
    {
      id: "account.assign_role",
      code: "account.assign_role",
      description: "Cấp vai trò cho tài khoản",
    },
  ];
  const client = createAdminHttp({
    origin: "http://localhost",
    refreshLock: immediateLock,
    fetch: async (input, options) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("refresh")) return json({ ...grant("memory-admin"), profile: principal });
      if (path.endsWith("profile")) return json(principal);
      if (options?.method === "PATCH") {
        saved = JSON.parse(String(options.body));
        return json({ ...roles[0], ...saved, revision: 2 });
      }
      return json(path === "/api/permissions" ? permissions : roles);
    },
  });
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={query}>
      <AdminProvider authFactory={() => createHttpAuthService({ client })}>
        <NoticeProvider>
          <Permissions />
        </NoticeProvider>
      </AdminProvider>
    </QueryClientProvider>,
  );
  const item = await screen.findByRole("checkbox", { name: "Cấp vai trò cho tài khoản" });
  await userEvent.setup().click(item);
  await userEvent.setup().click(screen.getByRole("button", { name: "Lưu phân quyền" }));
  expect(saved).toEqual({
    revision: 1,
    permissionIds: ["customer_access.view", "account.assign_role"],
  });
  view.unmount();
  query.clear();
});
