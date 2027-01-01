import { afterEach, expect, test, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { focusManager, onlineManager, QueryClientProvider } from "@tanstack/react-query";
import { AdminLayout } from "@/features/admin/shell/admin-layout";
import { createMemoryHistory, Outlet, RouterProvider } from "@tanstack/react-router";
import { getRouter } from "@/router";
import { AdminProvider, useAdmin } from "@/features/admin/services/context";
import { createHttpAuthService } from "@/features/admin/accounts/auth/http-service";
import { NoticeProvider } from "@/features/admin/shared/ui/primitives";
import { canAccessAdminPath } from "@/features/admin/shell/navigation";
import { AdminHttpError, createAdminHttp } from "@/lib/admin-http";
import { grant, immediateLock, json, profile } from "./helpers/http-client";

const id = "00000000-0000-4000-8000-000000000001";
const list = "/admin/erp/customers",
  path = list + "/" + id,
  edit = path + "/edit",
  create = list + "/new";
const base = "/api/erp/customers",
  preview = base + "/preview";
const customer = {
  id,
  name: "Tên cũ",
  code: "01",
  source: "erp_native",
  kind: "company",
  vat: true,
  phone: "0900999000",companyName:"0123",
  revision: 4,
  state: "active",
  lockedFields: ["code", "source"],
  allowedActions: ["update"],
};
const reviewed = {
  token: "first",
  expiresAt: "2099-01-01",
  duplicates: [],
  blockers: [],
  changes: [{ field: "name", before: "Tên cũ", after: "Tên mới" }],
};
function setup(
  url = create,
  permissions = ["customers.view", "customers.create", "customers.update"],
  layout = false,
) {
  if (layout) {
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
    permissions = [...permissions, "dashboard.view"];
  }
  const client = createAdminHttp({ origin: "http://localhost" });
  vi.spyOn(client, "restore").mockResolvedValue({ ...profile, permissions });
  vi.spyOn(client, "login").mockResolvedValue({ ...profile, permissions, id: "next" });
  vi.spyOn(client, "logout").mockResolvedValue(undefined);
  const request = vi.spyOn(client, "request").mockImplementation(async (endpoint, options) => {
    if (endpoint === "/api/erp/availability") return { ready: true };
    if (endpoint === preview) return reviewed;
    if (options?.method) return { ...customer, revision: 5 };
    if (endpoint.startsWith(base + "?")) return { customers: [], moreCustomers: false };
    return customer;
  });
  const router = getRouter({ history: createMemoryHistory({ initialEntries: [url] }) });
  const query = router.options.context.queryClient;
  let admin!: ReturnType<typeof useAdmin>;
  function Session() {
    admin = useAdmin();
    return layout ? (
      <AdminLayout />
    ) : admin.session ? (
      <NoticeProvider>
        <Outlet />
      </NoticeProvider>
    ) : null;
  }
  router.routeTree.update({ component: Outlet, shellComponent: undefined });
  router.routesById["/admin"].update({
    component: () => (
      <AdminProvider authFactory={() => createHttpAuthService({ client })}>
        <Session />
      </AdminProvider>
    ),
  });
  render(
    <QueryClientProvider client={query}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return {
    request,
    router,
    query,
    session: () => admin.session,
    admin: () => admin,
    writes: () =>
      request.mock.calls.filter(([endpoint, opt]) => opt?.method && endpoint !== preview),
  };
}
afterEach(() => {
  onlineManager.setOnline(true);
  focusManager.setFocused(undefined);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const field = (label: RegExp) => screen.getByLabelText(label);
const fill = (label: RegExp, value: string) =>
  fireEvent.change(field(label), { target: { value } });
async function start() {
  await screen.findByLabelText(/Tên khách/);
  fill(/Tên khách/, " Tên mới ");
  fill(/Loại khách/, "company");
  fill(/VAT/, "false");
}
test("one click creates a unique customer and opens its profile", async () => {
  const { router, writes } = setup();
  await start();
  click("Tạo khách hàng");
  await waitFor(() => expect(router.state.location.pathname).toBe(list + "/" + customer.id));
  expect(writes()).toHaveLength(1);
  expect(await screen.findByRole("link", { name: "Danh sách khách hàng" })).toHaveAttribute(
    "href",
    list,
  );
});
async function review() {
  click("Xem lại");
  await screen.findByRole("button", { name: "Quay lại" });
}
test("review changes before any write and preserve failed edits", async () => {
  const { request, writes, router } = setup();
  expect(await screen.findByLabelText(/Tên khách/)).toHaveFocus();
  expect(field(/Loại khách/)).toHaveValue("");
  expect(field(/VAT/)).toHaveValue("");
  await start();
  fill(/Tên công ty/, " 012.34 ");
  fill(/Mã số thuế/, " 001-02 ");
  request.mockResolvedValueOnce({
    ...reviewed,
    changes: [...reviewed.changes, { field: "taxCode", before: null, after: "001-02" }],
  });
  await review();
  expect(screen.getByText("Mã số thuế").nextElementSibling).toHaveTextContent("001-02");
  expect(writes()).toHaveLength(0);
  expect(request).toHaveBeenCalledWith(
    preview,
    expect.objectContaining({
      method: "POST",
      retryOnUnauthorized: false,
      body: {
        action: "create",
        changes: {
          name: "Tên mới",
          kind: "company",
          vat: false,
          companyName: "012.34",
          taxCode: "001-02",
        },
      },
    }),
  );
  click("Quay lại");
  expect(field(/Tên công ty/)).toHaveValue(" 012.34 ");
  await review();
  request.mockRejectedValueOnce(new Error("SQL"));
  click("Lưu khách hàng");
  await screen.findByText(/Chưa xác nhận được kết quả lưu/);
  expect(screen.queryByText(/SQL/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Quay lại" })).toBeNull();
  request.mockRejectedValueOnce(new AdminHttpError(503, "UNAVAILABLE", "SQL"));
  click("Thử lại");
  await screen.findByText(/UNAVAILABLE/);
  request.mockResolvedValueOnce(customer).mockRejectedValueOnce(new Error("SQL"));
  click("Thử lại");
  await screen.findByText(/Đã lưu, chưa tải được hồ sơ mới/);
  expect(router.state.location.pathname).toBe(path);
  expect(await screen.findByText("Đã tạo khách hàng 01.")).toBeVisible();
  click("Thử lại");
  await screen.findByRole("tab", { name: "Thông tin" });
  expect(writes()).toHaveLength(3);
  const first = writes()[0];
  expect(first).toEqual([
    base,
    expect.objectContaining({
      method: "POST",
      retryOnUnauthorized: false,
      body: expect.objectContaining({
        key: expect.stringMatching(/^[a-f0-9-]{36}$/),
        token: "first",
      }),
    }),
  ]);
  expect(writes().slice(1)).toEqual([first, first]);
});
test("revision conflict requires selecting edits against fresh data", async () => {
  const { request } = setup(edit, undefined, true);
  await screen.findByLabelText(/Tên khách/);
  expect(button("Xem lại")).toBeDisabled();
  fill(/Tên khách/, "Tên mới");
  fill(/Tên công ty/, "");
  fill(/Lý do/, " Sửa ");
  await review();
  request.mockRejectedValueOnce(
    new AdminHttpError(409, "CUSTOMER_REVISION", "Khách đã được cập nhật."),
  );
  click("Lưu thay đổi");
  expect(await screen.findByRole("alert")).toHaveTextContent("Khách đã được cập nhật");
  request.mockResolvedValueOnce({ ...customer, name: "Bản mới", revision: 5 });
  click("So sánh bản mới");
  await screen.findByText("Bản mới", { selector: "dd" });
  fireEvent.click(screen.getByRole("checkbox", { name: /Tên khách/ }));
  await loseGate(request);
  click("Thử lại");
  expect(await screen.findByRole("checkbox", { name: /Tên khách/ })).toBeChecked();
  click("Áp dụng lựa chọn");
  expect(field(/Tên khách/)).toHaveValue("Tên mới");
  expect(field(/Tên công ty/)).toHaveValue("0123");
  await review();
  expect(request).toHaveBeenLastCalledWith(
    preview,
    expect.objectContaining({
      body: {
        action: "update",
        id,
        expectedRevision: 5,
        changes: { name: "Tên mới" },
        reason: "Sửa",
      },
    }),
  );
  request.mockRejectedValueOnce(new AdminHttpError(409, "CUSTOMER_REVISION", "Xung đột"));
  click("Lưu thay đổi");
  await screen.findByRole("button", { name: "So sánh bản mới" });
  request.mockResolvedValueOnce({ ...customer, revision: 6 });
  click("So sánh bản mới");
  expect(await screen.findByRole("checkbox", { name: /Tên khách/ })).not.toBeChecked();
});
test("exact routes require both view and action", async () => {
  const { session, request } = setup(create, ["customers.view", "customers.update"]);
  await waitFor(() => expect(session()).toBeTruthy());
  expect(canAccessAdminPath(session(), edit)).toBe(true);
  for (const url of [create, edit + "/other", list + "/bad/edit", create + "/edit"])
    expect(canAccessAdminPath(session(), url)).toBe(false);
  expect(canAccessAdminPath(session(), edit, undefined, false)).toBe(false);
  expect(request).not.toHaveBeenCalled();
  expect(screen.queryByLabelText(/Tên khách/)).toBeNull();
});
test("inline validation, linked summary, Unicode limits and server fields", async () => {
  const { request } = setup();
  const name = await screen.findByLabelText(/Tên khách/);
  fireEvent.blur(name);
  expect(screen.getByText("Nhập tên khách hàng.")).toBeVisible();
  fill(/Tên khách/, "🌿".repeat(256));
  fill(/Tên công ty/, "a".repeat(256));
  fill(/Email nhận hóa đơn/, "bad");
  fill(/Địa chỉ cửa hàng/, "a".repeat(1001));
  fill(/Ghi chú/, "a".repeat(2001));
  fill(/Địa chỉ công ty/, "a".repeat(1001));
  click("Xem lại");
  expect(name).toHaveFocus();
  expect(screen.getAllByRole("link")).toHaveLength(7);
  expect(request).not.toHaveBeenCalled();
  await start();
  fill(/Tên khách/, "🌿".repeat(255));
  fill(/Tên công ty/, "+84 (0) 123-4");
  fill(/Email nhận hóa đơn/, "test@example.org");
  fill(/Địa chỉ cửa hàng/, "a".repeat(1000));
  fill(/Ghi chú/, "a".repeat(2000));
  fill(/Địa chỉ công ty/, "a".repeat(255));
  request.mockRejectedValueOnce(
    new AdminHttpError(400, "INVALID_CUSTOMER_INTENT", "invalid", {
      fields: [{ field: "invoiceEmails", code: "invalid", message: "Email không hợp lệ." }],
    }),
  );
  click("Xem lại");
  expect(await screen.findByText("Email không hợp lệ.")).toBeVisible();
  expect(field(/Email nhận hóa đơn/)).toHaveFocus();
  expect(button("Xem lại")).toBeDisabled();
  fill(/Email nhận hóa đơn/, "");
  await review();
});
test("duplicate acknowledgement requires reason and second preview; stale tokens require another review", async () => {
  const { request, writes } = setup();
  await start();
  const duplicate = { ...reviewed, duplicates: [customer] };
  request.mockResolvedValueOnce(duplicate);
  await review();
  expect(screen.getByRole("link", { name: /Tên cũ/ })).toHaveAttribute("target", "_blank");
  expect(screen.queryByRole("button", { name: "Lưu khách hàng" })).toBeNull();
  fireEvent.click(field(/Vẫn lưu riêng/));
  fill(/Lý do/, "Khác người");
  request.mockResolvedValueOnce({ ...duplicate, token: "second" });
  click("Xem lại");
  await screen.findByRole("button", { name: "Lưu khách hàng" });
  expect(writes()).toHaveLength(0);
  request.mockRejectedValueOnce(
    new AdminHttpError(409, "CUSTOMER_PREVIEW_CHANGED", "Vui lòng xem lại thay đổi."),
  );
  click("Lưu khách hàng");
  await screen.findByText(/Vui lòng xem lại thay đổi/);
  expect(writes()[0][1]?.body).toMatchObject({
    token: "second",
    intent: { keepSeparate: true, reason: "Khác người" },
  });
  await review();
  expect(writes()).toHaveLength(1);
});
test("Excel locks, only changed fields, one PATCH while busy", async () => {
  const { request, writes } = setup(edit);
  request.mockResolvedValueOnce({
    ...customer,
    source: "excel_import",
    lockedFields: ["name", "kind", "vat", "address", "companyName"],
  });
  expect(await screen.findByLabelText(/Tên khách/)).toBeDisabled();
  for (const key of [/Loại khách/, /VAT/, /Địa chỉ cửa hàng/, /Tên công ty/])
    expect(field(key)).toBeDisabled();
  fill(/Ghi chú/, "n");
  fill(/Lý do/, "r");
  await review();
  request.mockImplementationOnce(() => new Promise(() => {}));
  const save = button("Lưu thay đổi");
  fireEvent.click(save);
  fireEvent.click(save);
  expect(screen.getByText("Đang lưu…")).toBeVisible();
  expect(writes()).toEqual([
    [
      base + "/" + id,
      expect.objectContaining({
        method: "PATCH",
        retryOnUnauthorized: false,
        body: expect.objectContaining({
          intent: {
            action: "update",
            id,
            expectedRevision: 4,
            reason: "r",
            changes: { notes: "n" },
          },
        }),
      }),
    ],
  ]);
});
test.each([
  [401, "Đăng nhập lại"],
  [403, "Không có quyền"],
  [404, "Không tìm thấy khách"],
] as const)("save denial %i drops private data", async (status, message) => {
  const { request, writes } = setup();
  await start();
  await review();
  request.mockRejectedValueOnce(new AdminHttpError(status, "DENIED", "hidden"));
  click("Lưu khách hàng");
  await screen.findByText(message);
  expect(screen.queryByText(/Tên mới/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Thử lại" })).toBeNull();
  expect(writes()).toHaveLength(1);
});
test("413, preview outage and blockers never write", async () => {
  const { request, writes } = setup();
  await start();
  request.mockRejectedValueOnce(new AdminHttpError(413, "BODY_LIMIT", "hidden"));
  click("Xem lại");
  await screen.findByText(/64 KiB/);
  fill(/Tên khách/, "Tên mới  ");
  expect(button("Xem lại")).toBeDisabled();
  fill(/Tên khách/, "Khác");
  fill(/Tên khách/, "Tên mới");
  expect(button("Xem lại")).toBeDisabled();
  fill(/Tên khách/, "Sửa");
  request.mockRejectedValueOnce(new Error("SQL"));
  click("Xem lại");
  await screen.findByText(/NETWORK_ERROR/);
  request.mockResolvedValueOnce({
    ...reviewed,
    blockers: [{ code: "CUSTOMER_DRAFT", message: "Đang có nháp" }],
  });
  click("Thử lại");
  await screen.findByText("Đang có nháp");
  expect(screen.queryByRole("button", { name: "Lưu khách hàng" })).toBeNull();
  expect(writes()).toHaveLength(0);
});
async function loseGate(request: ReturnType<typeof setup>["request"], status = 503) {
  request.mockRejectedValueOnce(new AdminHttpError(status, "GATE_FAILURE", "private"));
  act(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await screen.findByText(/GATE_FAILURE/);
  expect(screen.queryByLabelText(/Tên khách/)).toBeNull();
  expect(document.body.textContent).not.toContain("Tên mới");
}
test("field feedback received during outage focuses the invalid control after resume", async () => {
  const { request } = setup(create, undefined, true);
  await start();
  let fail!: () => void;
  request.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = () =>
          reject(
            new AdminHttpError(400, "INVALID_CUSTOMER_INTENT", "invalid", {
              fields: [{ field: "invoiceEmails", code: "invalid", message: "Email không hợp lệ." }],
            }),
          );
      }),
  );
  click("Xem lại");
  await loseGate(request);
  await act(async () => fail());
  expect(screen.queryByLabelText(/Email nhận hóa đơn/)).toBeNull();
  click("Thử lại");
  await screen.findByText("Email không hợp lệ.");
  expect(field(/Email nhận hóa đơn/)).toHaveFocus();
});
test("offline editor refocus pauses before expired-token refresh and resumes on reconnect", async () => {
  const { request } = setup(edit, undefined, true);
  await screen.findByLabelText(/Tên khách/);
  fill(/Tên khách/, "Tên mới");
  const calls: string[] = [];
  const expired = vi.fn();
  let now = 0;
  const client = createAdminHttp({
    origin: "http://localhost",
    clock: () => now,
    refreshLock: immediateLock,
    onUnauthorized: expired,
    fetch: async (input) => {
      const path = new URL(String(input)).pathname;
      calls.push(path);
      if (!onlineManager.isOnline()) throw new Error("offline");
      return json(
        path === "/api/erp/availability"
          ? { ready: true }
          : { ...grant("test"), expiresAt: new Date(now + 60000).toISOString() },
      );
    },
  });
  await client.login({ username: "fixture", password: "fixture" });
  calls.length = 0;
  request.mockImplementation(client.request);
  now = Date.parse("2099-01-01");
  act(() => {
    onlineManager.setOnline(false);
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await screen.findByText(/NETWORK_ERROR/);
  expect(screen.queryByLabelText(/Tên khách/)).toBeNull();
  expect(calls).toEqual([]);
  click("Thử lại");
  await act(async () => {});
  expect(expired).not.toHaveBeenCalled();
  expect(calls).toEqual([]);
  await act(async () => onlineManager.setOnline(true));
  expect(await screen.findByLabelText(/Tên khách/)).toHaveValue("Tên mới");
  expect(calls).toEqual(["/api/auth/refresh", "/api/erp/availability"]);
});

test("shell refocus outage hides draft then restores original edit revision", async () => {
  const { request } = setup(edit, undefined, true);
  await screen.findByLabelText(/Tên khách/);
  fill(/Tên khách/, "Tên mới");
  fill(/Lý do/, "Điều chỉnh");
  await loseGate(request);
  click("Thử lại");
  expect(await screen.findByLabelText(/Tên khách/)).toHaveValue("Tên mới");
  expect(field(/Lý do/)).toHaveValue("Điều chỉnh");
  expect(request.mock.calls.filter(([p]) => p === base + "/" + id)).toHaveLength(1);
  await review();
  expect(request).toHaveBeenCalledWith(
    preview,
    expect.objectContaining({
      body: expect.objectContaining({ expectedRevision: 4 }),
    }),
  );
});
test.each([true, false])(
  "shell restores only explicit exact retry (pending=%s)",
  async (pending) => {
    const { request, writes } = setup(create, undefined, true);
    await start();
    await review();
    let fail!: () => void;
    request.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = () => reject(new Error());
        }),
    );
    click("Lưu khách hàng");
    if (!pending) await act(async () => fail());
    await loseGate(request);
    if (pending) await act(async () => fail());
    expect(screen.queryByText(/Chưa xác nhận/)).toBeNull();
    click("Thử lại");
    await screen.findByText(/Chưa xác nhận được kết quả lưu/);
    expect(writes()).toHaveLength(1);
    click("Thử lại");
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1]).toEqual(writes()[0]);
  },
);
test("shell defers a confirmed save while gated without replay", async () => {
  const { request, writes, router } = setup(create, undefined, true);
  await start();
  await review();
  let finish!: (data: unknown) => void;
  request.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  click("Lưu khách hàng");
  await loseGate(request);
  await act(async () => finish(customer));
  expect(router.state.location.pathname).toBe(create);
  expect(screen.queryByText(/Đã tạo khách hàng/)).toBeNull();
  click("Thử lại");
  await screen.findByText("Đã tạo khách hàng 01.");
  await waitFor(() => expect(router.state.location.pathname).toBe(path));
  expect(writes()).toHaveLength(1);
});
test.each([401, 403, 404])("shell denial %i purges pending recovery", async (status) => {
  const { request, query, writes } = setup(create, undefined, true);
  await start();
  await review();
  request.mockRejectedValueOnce(new Error());
  click("Lưu khách hàng");
  await screen.findByText(/Chưa xác nhận/);
  await loseGate(request, status);
  expect(screen.queryByRole("button", { name: "Thử lại" })).toBeNull();
  await act(async () => {
    query.setQueriesData({ queryKey: ["bibi-admin", "erp-availability"] }, { ready: true });
  });
  expect(await screen.findByLabelText(/Tên khách/)).toHaveValue("");
  expect(writes()).toHaveLength(1);
});
test("ready=false after outage discards the guarded draft and redirects", async () => {
  const { request, router } = setup(create, undefined, true);
  await start();
  await loseGate(request);
  request.mockResolvedValueOnce({ ready: false });
  click("Thử lại");
  await waitFor(() => expect(router.state.location.pathname).not.toBe(create));
  expect(screen.queryByRole("dialog")).toBeNull();
});
test("discard after loss cannot restore the command on return", async () => {
  const { request, router, writes } = setup(create, undefined, true);
  await start();
  await review();
  request.mockRejectedValueOnce(new Error());
  click("Lưu khách hàng");
  await screen.findByText(/Chưa xác nhận/);
  fireEvent.click(screen.getByRole("link", { name: "Website" }));
  await screen.findByRole("dialog");
  expect(screen.getByText(/có thể đã được lưu/)).toBeVisible();
  click("Vẫn rời trang");
  await waitFor(() => expect(router.state.location.pathname).not.toBe(create));
  await waitFor(() => expect(document.querySelector(".erp-editor")).toBeNull());
  await act(async () => {
    await router.navigate({ to: create });
  });
  expect(await screen.findByLabelText(/Tên khách/)).toHaveValue("");
  expect(writes()).toHaveLength(1);
});
test("a new session cannot recover a gated draft", async () => {
  const { request, admin } = setup(create, undefined, true);
  await start();
  await loseGate(request);
  await act(() => admin().logout());
  await act(() => admin().login({ username: "next", password: "" }));
  expect(await screen.findByLabelText(/Tên khách/)).toHaveValue("");
});
test("workspace leave warns during save and offers same-command recovery after loss", async () => {
  const { request, writes } = setup(create, undefined, true);
  await start();
  await review();
  let fail!: () => void;
  request.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = () => reject(new Error());
      }),
  );
  click("Lưu khách hàng");
  fireEvent.click(screen.getByRole("link", { name: "Website" }));
  await screen.findByRole("dialog");
  expect(screen.getByText(/có thể đã được lưu/)).toBeVisible();
  expect(button("Vẫn rời trang")).toBeDisabled();
  await act(async () => fail());
  expect(button("Vẫn rời trang")).toBeEnabled();
  click("Thử lại cùng yêu cầu");
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(writes()[1]).toEqual(writes()[0]);
});
test("dirty navigation including workspace switch can be cancelled", async () => {
  const { router } = setup();
  await start();
  act(() => {
    void router.navigate({ to: "/admin/dashboard" });
  });
  await screen.findByRole("dialog", { name: "Bỏ thay đổi chưa lưu?" });
  click("Ở lại");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(field(/Tên khách/)).toHaveValue(" Tên mới ");
  click("Hủy");
  await screen.findByRole("dialog");
  click("Bỏ thay đổi");
  await waitFor(() => expect(router.state.location.pathname).toBe(list));
});
test("revocation while editing clears draft and prevents another read", async () => {
  const { request, query } = setup(edit);
  await screen.findByLabelText(/Tên khách/);
  fill(/Ghi chú/, "private");
  fill(/Lý do/, "test");
  request.mockRejectedValueOnce(new AdminHttpError(403, "FORBIDDEN", "No"));
  click("Xem lại");
  await screen.findByText("Không có quyền");
  expect(screen.queryByDisplayValue("private")).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
  expect(
    query
      .getQueriesData({ queryKey: ["bibi-admin", "erp", "customers"] })
      .some(([, data]) => !!data),
  ).toBe(false);
});
test("late successful save cannot notify, cache or navigate after account switch", async () => {
  const { admin, router, request, query } = setup();
  await start();
  await review();
  let finish!: (value: unknown) => void;
  request.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  click("Lưu khách hàng");
  await act(() => admin().logout());
  await act(() => admin().login({ username: "next", password: "" }));
  await act(async () => finish(customer));
  expect(await screen.findByLabelText(/Tên khách/)).toHaveValue("");
  expect(screen.queryByText(/Đã tạo khách hàng/)).toBeNull();
  expect(router.state.location.pathname).toBe(create);
  expect(query.getQueriesData({ queryKey: ["bibi-admin", "erp", "customers"] })).toHaveLength(0);
});
test("expired local preview cannot save; expired operation cannot resubmit", async () => {
  const { request, writes } = setup();
  await start();
  request.mockResolvedValueOnce({ ...reviewed, expiresAt: "2000-01-01" });
  await review();
  click("Lưu khách hàng");
  await screen.findByText(/hết hạn/);
  expect(writes()).toHaveLength(0);
  await review();
  request.mockRejectedValueOnce(
    new AdminHttpError(409, "OPERATION_RESULT_EXPIRED", "Kết quả thao tác đã hết hạn"),
  );
  click("Lưu khách hàng");
  await screen.findByText(/OPERATION_RESULT_EXPIRED/);
  expect(screen.queryByRole("button")).toBeNull();
  expect(writes()).toHaveLength(1);
});
test("duplicate reason survives Back but consent does not follow a different match", async () => {
  const { request, writes } = setup();
  await start();
  const duplicate = { ...reviewed, duplicates: [customer] };
  request.mockResolvedValueOnce(duplicate);
  await review();
  fireEvent.click(field(/Vẫn lưu riêng/));
  fill(/Lý do/, "Không gộp");
  click("Quay lại");
  request.mockResolvedValueOnce(duplicate);
  await review();
  fireEvent.click(field(/Vẫn lưu riêng/));
  expect(field(/Lý do/)).toHaveValue("Không gộp");
  request.mockResolvedValueOnce({ ...reviewed, duplicates: [{ ...customer, code: "02" }] });
  click("Xem lại");
  await screen.findByText(/Danh sách trùng đã đổi/);
  expect(writes()).toHaveLength(0);
});
test("list and profile link to new and edit only for granted actions", async () => {
  const { router, session } = setup(list);
  expect(await screen.findByRole("link", { name: "Thêm khách hàng" })).toHaveAttribute(
    "href",
    create,
  );
  expect(canAccessAdminPath(session(), create)).toBe(true);
  expect(canAccessAdminPath(session(), create, undefined, false)).toBe(false);
  await act(() => router.navigate({ to: "/admin/erp/customers/$id", params: { id } }));
  expect(await screen.findByRole("link", { name: "Chỉnh sửa" })).toHaveAttribute("href", edit);
});
test("deleted profile cannot be edited directly", async () => {
  const { request } = setup(edit);
  request.mockResolvedValueOnce({ ...customer, state: "deleted", allowedActions: ["restore"] });
  await screen.findByText(/Không thể chỉnh sửa/);
  expect(screen.queryByLabelText(/Tên khách/)).toBeNull();
});
test("blank company clears to null without a reason on edit", async () => {
  const { request } = setup(edit);
  await screen.findByLabelText(/Tên khách/);
  fill(/Tên công ty/, "   ");
  await review();
  expect(request).toHaveBeenLastCalledWith(
    preview,
    expect.objectContaining({ body: expect.objectContaining({ changes: { companyName: null } }) }),
  );
});
test.each([
  [413, "BODY_LIMIT"],
  [429, "TOO_MANY_REQUESTS"],
  [400, "INVALID_CUSTOMER_COMMAND"],
  [409, "GATEWAY_CONFLICT"],
] as const)(
  "retry rejected before lookup (%i) retains warning and exact command",
  async (status, code) => {
    const { request, writes } = setup(create, undefined, true);
    await start();
    await review();
    request.mockRejectedValueOnce(new Error("network"));
    click("Lưu khách hàng");
    await screen.findByText(/Chưa xác nhận được kết quả lưu/);
    request.mockRejectedValueOnce(new AdminHttpError(status, code, "Thử lại sau."));
    click("Thử lại");
    await screen.findByText(new RegExp(code));
    expect(screen.getByText(/Chưa xác nhận được kết quả lưu/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Xem lại" })).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "Website" }));
    await screen.findByRole("dialog");
    expect(screen.getByText(/có thể đã được lưu/)).toBeVisible();
    click("Thử lại cùng yêu cầu");
    await screen.findByRole("tab", { name: "Thông tin" });
    expect(writes().slice(1)).toEqual([writes()[0], writes()[0]]);
  },
);
test.each([
  [401, "DENIED", /Đăng nhập lại/],
  [403, "DENIED", /Không có quyền/],
  [404, "DENIED", /Không tìm thấy khách/],
  [409, "OPERATION_RESULT_EXPIRED", /OPERATION_RESULT_EXPIRED/],
  [409, "CUSTOMER_PREVIEW_CHANGED", /CUSTOMER_PREVIEW_CHANGED/],
] as const)("recovery ends on %i %s", async (status, code, message) => {
  const { request, writes } = setup();
  await start();
  await review();
  request.mockRejectedValueOnce(new Error("network"));
  click("Lưu khách hàng");
  await screen.findByText(/Chưa xác nhận được kết quả lưu/);
  request.mockRejectedValueOnce(new AdminHttpError(status, code, "error"));
  click("Thử lại");
  await screen.findByText(message);
  expect(screen.queryByRole("button", { name: "Thử lại" })).toBeNull();
  if (code === "CUSTOMER_PREVIEW_CHANGED") expect(field(/Tên khách/)).toHaveValue(" Tên mới ");
  else expect(screen.queryByLabelText(/Tên khách/)).toBeNull();
  expect(writes()).toEqual([writes()[0], writes()[0]]);
});
test("first save 413 has no prior uncertainty and still requires a changed intent", async () => {
  const { request } = setup();
  await start();
  await review();
  request.mockRejectedValueOnce(new AdminHttpError(413, "BODY_LIMIT", "size"));
  click("Lưu khách hàng");
  await screen.findByText(/64 KiB/);
  expect(button("Xem lại")).toBeDisabled();
  fill(/Tên khách/, "Sửa");
  expect(button("Xem lại")).toBeEnabled();
});
test("edit commit invalidates other ERP reads and opens the returned profile without resending", async () => {
  const { query, request, writes, router } = setup(edit);
  await screen.findByLabelText(/Tên khách/);
  const key = ["bibi-admin", "erp", "prices"];
  query.setQueryData(key, []);
  fill(/Tên khách/, "Tên mới");
  fill(/Lý do/, "Đổi tên");
  await review();
  expect(screen.getByText("Tên cũ → Tên mới")).toBeVisible();
  request
    .mockResolvedValueOnce({ ...customer, revision: 5 })
    .mockResolvedValueOnce({ ...customer, name: "Tên mới", revision: 5 });
  click("Lưu thay đổi");
  await screen.findByRole("tab", { name: "Thông tin" });
  expect(router.state.location.pathname).toBe(path);
  expect(screen.getByText("Đã cập nhật khách hàng 01.")).toBeVisible();
  expect(query.getQueryState(key)?.isInvalidated).toBe(true);
  expect(writes()).toHaveLength(1);
});

test("VAT is a yes or no choice", async () => {
  setup();
  await screen.findByLabelText(/Tên khách/);
  fill(/VAT/, "true");
  expect(screen.queryByLabelText(/Thuế suất/)).toBeNull();
  expect(field(/VAT/)).toHaveValue("true");
});
