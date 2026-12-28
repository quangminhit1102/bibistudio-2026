import { afterEach, onTestFinished, expect, test, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, Outlet, RouterProvider } from "@tanstack/react-router";
import { getRouter } from "@/router";
import { AdminLayout } from "@/features/admin/shell/admin-layout";
import { AdminProvider, useAdmin } from "@/features/admin/services/context";
import { createHttpAuthService } from "@/features/admin/accounts/auth/http-service";
import { enabledModules } from "@/features/admin/modules";
import { buildNavigation, navigation } from "@/features/admin/shell/navigation";
import { createAdminHttp } from "@/lib/admin-http";
import type {
  Command,
  Detail,
  Intent,
  LifecycleIntent,
  Preview,
} from "@/features/admin/erp/customers/api";
import { profile } from "./helpers/http-client";

const id = "00000000-0000-4000-8000-000000000001";
const list = "/admin/erp/customers";
const path = list + "/" + id;
const base = "/api/erp/customers";
const code = "ERP-" + id;

function setup(ready: boolean, entry = path, erpEnabled = true) {
  const modules = enabledModules as Set<string>;
  const initial = modules.has("erp");
  const setErp = (enabled: boolean) => {
    if (enabled) modules.add("erp");
    else modules.delete("erp");
  };
  // The shell builds its menu once at module import, before this fixture runs.
  const originalMenu = [...navigation];
  onTestFinished(() => {
    setErp(initial);
    navigation.splice(0, navigation.length, ...originalMenu);
  });
  setErp(erpEnabled);
  navigation.splice(0, navigation.length, ...buildNavigation(modules));
  localStorage.clear();
  vi.stubGlobal("scrollTo", () => {});
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  const client = createAdminHttp({ origin: "http://localhost" });
  const account = {
    ...profile,
    permissions: [
      "view",
      "create",
      "update",
      "deactivate",
      "delete",
      "restore",
      "activate",
      "history",
    ].map((action) => "customers." + action),
  };
  const sales = entry === "/admin/erp/sales-orders";
  if (sales) account.permissions = ["sales.view", "sales.create"];
  function Refresh() {
    const { applyProfile } = useAdmin();
    return (
      <button onClick={() => applyProfile({ ...account, revision: 2 })}>Refresh principal</button>
    );
  }
  vi.spyOn(client, "restore").mockResolvedValue(account);
  const customer: Detail = {
    id,
    code,
    state: "active",
    active: 1,
    deleted: null,
    revision: 0,
    source: "erp_native",
    name: "Nhà sách thử",
    kind: "bookstore",
    phone: null,
    vat: true,
    email: null,
    address: null,
    representative: null,
    notes: null,
    extra: null,
    updatedAt: "2026-12-01 00:00:00",
    lockedFields: ["code", "source"],
    allowedActions: ["update", "deactivate"],
  };
  const targets = {
    create: "active",
    update: "active",
    deactivate: "inactive",
    delete: "deleted",
    restore: "inactive",
    activate: "active",
  } as const;
  const request = vi.spyOn(client, "request").mockImplementation(async (url, options) => {
    if (url.startsWith("/api/erp/sales-orders?")) return { rows: [] };
    if (url === "/api/profile") return { ...account, phone: null, avatar: null };
    if (url === "/api/erp/availability") return { ready };
    if (url.startsWith(base + "?")) {
      const status = new URL(url, "http://localhost").searchParams.get("status");
      const row = { ...customer, vat: Number(customer.vat) };
      return {
        customers: customer.revision && status === customer.state ? [row] : [],
        moreCustomers: false,
      };
    }
    if (url.startsWith(base + "/" + id + "/history"))
      return {
        items: [
          {
            action: "update",
            createdAt: customer.updatedAt,
            actor: "Admin",
            reason: "Bổ sung liên hệ",
            changes: [{ field: "phone", before: null, after: "00123" }],
          },
        ],
        nextCursor: null,
      };
    if (url === base + "/" + id && !options?.method) return { ...customer };
    if (url === base + "/preview") {
      const intent = options?.body as Intent | LifecycleIntent;
      return {
        changes:
          intent.action === "create"
            ? [{ field: "name", before: null, after: customer.name }]
            : intent.action === "update"
              ? [{ field: "phone", before: null, after: "00123" }]
              : [{ field: "state", before: customer.state, after: targets[intent.action] }],
        token: "preview-" + customer.revision,
        blockers: [],
        duplicates: [],
        expiresAt: "2099-01-01",
      } satisfies Preview;
    }
    const { intent } = options?.body as Command<Intent | LifecycleIntent>;
    const state = targets[intent.action];
    if ("changes" in intent) Object.assign(customer, intent.changes);
    customer.state = state;
    customer.active = Number(state === "active");
    customer.deleted = state === "deleted" ? "2026-12-01" : null;
    customer.allowedActions =
      state === "deleted"
        ? ["restore"]
        : state === "active"
          ? ["update", "deactivate"]
          : ["activate", "delete"];
    return { id, code, state, revision: ++customer.revision };
  });
  const router = getRouter({ history: createMemoryHistory({ initialEntries: [entry] }) });
  const testRoot = { component: Outlet, shellComponent: undefined };
  router.routeTree.update(testRoot);
  router.routesById["/admin"].update({
    component: () => (
      <AdminProvider authFactory={() => createHttpAuthService({ client })}>
        {sales && <Refresh />}
        <AdminLayout />
      </AdminProvider>
    ),
  });
  render(
    <QueryClientProvider client={router.options.context.queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { request, router };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test.each(["module off", "R0"])(
  "%s hides the ERP workspace on direct profile navigation",
  async (gate) => {
    const { request, router } = setup(gate !== "R0", path, gate !== "module off");
    await waitFor(() => expect(router.state.location.pathname).toBe("/admin/settings/profile"));
    expect(
      request.mock.calls.filter(([url]) => url.startsWith("/api/erp/")).map(([url]) => url),
    ).toEqual(gate === "R0" ? ["/api/erp/availability"] : []);
    expect(screen.queryByRole("link", { name: "Kinh doanh (ERP)" })).toBeNull();
    expect(screen.queryByText("Nhà sách thử")).toBeNull();
  },
);

test("customer lifecycle from HTTP to immutable history", async () => {
  const { request, router } = setup(true, list);
  const user = userEvent.setup();
  const click = async (name: string) => user.click(await screen.findByRole("button", { name }));
  const link = async (name: string) => user.click(await screen.findByRole("link", { name }));
  await link("Thêm khách hàng");
  await user.type(await screen.findByLabelText(/Tên khách/), "Nhà sách thử");
  await user.selectOptions(screen.getByLabelText(/Loại khách/), "bookstore");
  await user.selectOptions(screen.getByLabelText(/VAT/), "true");
  await click("Xem lại");
  await click("Lưu khách hàng");
  await link("Chỉnh sửa");
  await user.type(await screen.findByLabelText(/Điện thoại/), "00123");
  await user.type(screen.getByLabelText(/Lý do/), "Bổ sung liên hệ");
  await click("Xem lại");
  await click("Lưu thay đổi");
  await screen.findByText("00123");

  for (const [label, action, expectedRevision] of [
    ["Ngừng hoạt động", "deactivate", 2],
    ["Xóa", "delete", 3],
    ["Khôi phục", "restore", 4],
    ["Mở lại", "activate", 5],
  ] as const) {
    await click("Thao tác " + code);
    await user.click(await screen.findByRole("menuitem", { name: label }));
    await user.type(await screen.findByLabelText(/Lý do thay đổi/), "Kiểm tra");
    await click("Xem lại");
    await click("Xác nhận");
    const endpoint = base + "/" + id + "/" + action;
    const intent = { action, id, expectedRevision, reason: "Kiểm tra" };
    expect(request.mock.calls.filter(([url]) => url === endpoint)).toEqual([
      [
        endpoint,
        expect.objectContaining({
          method: "POST",
          body: { intent, key: expect.any(String), token: "preview-" + expectedRevision },
        }),
      ],
    ]);
    if (action === "delete") {
      await screen.findByLabelText("Trạng thái");
      expect(screen.queryByRole("option", { name: "Đã xóa" })).toBeNull();
      await router.navigate({ to: "/admin/erp/customers/$id", params: { id } });
      await screen.findByRole("tab", { name: "Thông tin" });
    } else if (action !== "activate") await screen.findByText("Đã ngừng");
  }
  await screen.findByText("Đang hoạt động");
  expect(screen.getByText(/Đã mở lại/)).toBeVisible();
  await user.click(screen.getByRole("tab", { name: "Thay đổi" }));
  expect(await screen.findByText(/Bổ sung liên hệ/)).toBeVisible();
  const writes = request.mock.calls.filter(
    ([url, opts]) => opts?.method && url !== base + "/preview",
  );
  expect(writes).toHaveLength(6);
  expect(writes[0]).toMatchObject([
    base,
    {
      method: "POST",
      body: {
        intent: {
          action: "create",
          changes: { name: "Nhà sách thử", kind: "bookstore", vat: true },
        },
      },
    },
  ]);
  expect(writes[1]).toMatchObject([
    base + "/" + id,
    {
      method: "PATCH",
      body: { intent: { action: "update", expectedRevision: 1, changes: { phone: "00123" } } },
    },
  ]);
});

test("sales-only editor retains unsubmitted notes while rechecking a new principal revision", async () => {
  const { request } = setup(true, "/admin/erp/sales-orders");
  const user = userEvent.setup();
  await user.click(await screen.findByText("Lập phiếu"));
  const notes = screen.getByLabelText("Ghi chú");
  await user.type(notes, "Chưa lưu");
  let finish!: () => void;
  const ready = new Promise<void>((resolve) => {
    finish = resolve;
  });
  request.mockImplementation(async (url) => {
    if (url === "/api/erp/availability") {
      await ready;
      return { ready: true };
    }
    return { rows: [] };
  });
  await user.click(screen.getByText("Refresh principal"));
  await waitFor(() => expect(notes).toBeDisabled());
  finish();
  await waitFor(() => expect(screen.getByLabelText("Ghi chú")).toBeEnabled());
  expect(screen.getByLabelText("Ghi chú")).toHaveValue("Chưa lưu");
});
