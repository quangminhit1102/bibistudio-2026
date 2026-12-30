import { afterEach, expect, test, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, Outlet, RouterProvider } from "@tanstack/react-router";
import { getRouter } from "@/router";
import { AdminProvider, useAdmin } from "@/features/admin/services/context";
import { createHttpAuthService } from "@/features/admin/accounts/auth/http-service";
import { NoticeProvider } from "@/features/admin/shared/ui/primitives";
import { AdminHttpError, createAdminHttp } from "@/lib/admin-http";
import type { Detail, LifecycleIntent } from "@/features/admin/erp/customers/api";
import { profile } from "./helpers/http-client";

// Exercise recovery of pre-migration lifecycle commands, including legacy delete.
// New direct delete actions are tested with full access and always supersede these.
vi.mock("@/features/admin/erp/customers/api", async (importOriginal) => {
  const api = await importOriginal<typeof import("@/features/admin/erp/customers/api")>();
  return { ...api, transitions: { ...api.transitions, inactive: ["activate", "delete"] } };
});

const id = "00000000-0000-4000-8000-000000000001";
const list = "/admin/erp/customers";
const base = "/api/erp/customers";
const detail = base + "/" + id;
const preview = base + "/preview";
const draft = "Khách đang có phiếu nháp. Xử lý phiếu trước khi tiếp tục.";
const privateDraftNumber = "DRAFT-PRIVATE";
const target = {
  restore: "inactive",
  activate: "active",
  deactivate: "inactive",
  delete: "deleted",
} as const;

function setup(
  state: Detail["state"],
  permissions = Object.keys(target),
  fromList = false,
  basepath = "",
  fullAccess = false,
) {
  const customer: Detail = {
    id,
    state,
    name: "Nhà sách thử",
    code: "001",
    revision: 4,
    source: "erp_native",
    kind: "company",
    vat: true,
    phone: null,
    address: null,
    email: null,
    representative: null,
    notes: null,
    extra: null,
    updatedAt: "2026-12-20 01:02:03",
    active: Number(state === "active"),
    deleted: state === "deleted" ? "2026-12-20" : null,
    lockedFields: ["code", "source"],
    allowedActions: [],
  };
  const client = createAdminHttp({ origin: "http://localhost" });
  const account = {
    ...profile,
    fullAccess,
    permissions: ["customers.view", ...permissions.map((p) => "customers." + p)],
  };
  vi.spyOn(client, "restore").mockResolvedValue(account);
  vi.spyOn(client, "logout").mockResolvedValue(undefined);
  vi.spyOn(client, "login").mockResolvedValue({ ...account, id: "next" });
  const controls = {
    blockers: [] as { code: string; message: string }[],
    errors: [] as Error[],
    failRead: false,
    expiresAt: "2099-01-01",
  };
  const request = vi.spyOn(client, "request").mockImplementation(async (endpoint, options) => {
    if (endpoint === "/api/erp/availability") return { ready: true };
    if (endpoint.startsWith(base + "?") && controls.failRead) throw new Error("network");
    if (endpoint.startsWith(base + "?"))
      return {
        customers:
          customer.state === "active"
            ? [
                {
                  id,
                  name: customer.name,
                  code: customer.code,
                  source: customer.source,
                  state: customer.state,
                  active: 1,
                  deleted: null,
                  address: null,
                  phone: null,
                  email: null,
                  representative: null,
                  vat: 1,
                  revision: 3,
                },
              ]
            : [],
        moreCustomers: false,
      };
    if (endpoint === detail) {
      if (controls.failRead) throw new Error("network");
      return { ...customer };
    }
    if (endpoint === "/api/erp/records/direct" && !options?.body?.token)
      return { details: [{ ...customer, kind: "customers", block: "" }], token: "test" };
    if (endpoint === preview) {
      const intent = options?.body as LifecycleIntent;
      return {
        token: "token:" + intent.reason,
        expiresAt: controls.expiresAt,
        duplicates: [],
        blockers: controls.blockers,
        changes: [{ field: "state", before: customer.state, after: target[intent.action] }],
      };
    }
    const error = controls.errors.shift();
    if (error) throw error;
    const { intent } = options?.body as { intent: LifecycleIntent };
    if (intent.expectedRevision !== customer.revision)
      throw new AdminHttpError(409, "CUSTOMER_REVISION", "Khách đã được cập nhật.");
    customer.state = target[intent.action];
    return { id, code: customer.code, state: customer.state, revision: ++customer.revision };
  });
  const router = getRouter({
    history: createMemoryHistory({
      initialEntries: [basepath + (fromList ? list : list + "/" + id)],
    }),
  });
  if (basepath) router.update({ basepath });
  let admin!: ReturnType<typeof useAdmin>;
  function Session() {
    admin = useAdmin();
    return admin.session ? (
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
    <QueryClientProvider client={router.options.context.queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return {
    controls,
    admin: () => admin,
    customer,
    request,
    router,
    writes: () =>
      request.mock.calls.filter(
        ([path, opt]) =>
          opt?.method &&
          path !== preview &&
          (path !== "/api/erp/records/direct" || opt.body?.token),
      ),
  };
}
afterEach(() => {
  vi.restoreAllMocks();
});
const user = () => userEvent.setup();
const button = (name: string) => screen.getByRole("button", { name });
async function menu() {
  const trigger = await screen.findByRole("button", { name: "Thao tác 001" }, { timeout: 10000 });
  trigger.focus();
  await user().keyboard("{Enter}");
  return trigger;
}
async function open(name: string) {
  const trigger = await menu();
  fireEvent.click(await screen.findByRole("menuitem", { name }));
  await screen.findByRole("dialog");
  await waitFor(() => expect(button("Quay lại")).toHaveFocus());
  return trigger;
}
async function review() {
  fireEvent.change(screen.getByLabelText(/Lý do thay đổi/), { target: { value: "  Kiểm tra  " } });
  fireEvent.click(button("Xem lại"));
  return screen.findByRole("button", { name: "Xác nhận" });
}

test("restore stays inactive and destructive confirm never takes default focus", async () => {
  const { customer, writes } = setup("deleted");
  const trigger = await open("Khôi phục");
  expect(
    screen.getByText("Khôi phục 001? Khách vẫn ngừng hoạt động cho đến khi mở lại."),
  ).toBeVisible();
  expect(within(screen.getByRole("dialog")).getByText(/Nhà sách thử/)).toHaveTextContent(
    "Đã ngừng",
  );
  await user().keyboard("{Escape}");
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(writes()).toHaveLength(0);
  await open("Khôi phục");
  fireEvent.click(button("Xem lại"));
  expect(screen.getByText("Nhập lý do thay đổi.")).toBeVisible();
  const confirm = await review();
  expect(button("Quay lại")).toHaveFocus();
  fireEvent.click(confirm);
  expect(await screen.findByText("Đã khôi phục 001 ở trạng thái ngừng.")).toBeVisible();
  expect(customer.state).toBe("inactive");
  expect(await screen.findByText("Đã ngừng")).toBeVisible();
  expect(writes()).toHaveLength(1);
});
test("list loads detail on demand and sends only the confirmed intent once", async () => {
  const { request, writes } = setup("active", ["deactivate"], true);
  await screen.findByText("Nhà sách thử", {}, { timeout: 10000 });
  expect(request.mock.calls.some(([p]) => p === detail)).toBe(false);
  await open("Ngừng hoạt động");
  expect(screen.getByText("Ngừng hoạt động Nhà sách thử?")).toBeVisible();
  const confirm = await review();
  fireEvent.dblClick(confirm);
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  expect(await screen.findByText("Đã ngừng sử dụng 001.")).toBeVisible();
  expect(await screen.findByText("Chưa có khách hàng")).toBeVisible();
  expect(writes()).toEqual([
    [
      detail + "/deactivate",
      {
        method: "POST",
        retryOnUnauthorized: false,
        body: {
          key: expect.stringMatching(/^[a-f0-9-]{36}$/),
          token: "token:Kiểm tra",
          intent: { action: "deactivate", id, expectedRevision: 4, reason: "Kiểm tra" },
        },
      },
    ],
  ]);
  expect(request.mock.calls.filter(([p]) => p === detail)).toHaveLength(1);
});
test("delete cancels safely and returns to the list after commit", async () => {
  const { router, writes } = setup("inactive", ["delete"]);
  const trigger = await open("Xóa");
  expect(screen.getByText("Xóa 001 khỏi danh sách sử dụng? Có thể khôi phục.")).toBeVisible();
  await review();
  await user().keyboard("{Enter}");
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(writes()).toHaveLength(0);
  await open("Xóa");
  fireEvent.click(await review());
  expect(await screen.findByText("Đã xóa 001.")).toBeVisible();
  await waitFor(() => expect(router.state.location.pathname).toBe(list));
});
test("permission absence hides menu even if server allowedActions includes it", async () => {
  const { customer, request } = setup("active", []);
  customer.allowedActions = ["deactivate"];
  await screen.findByRole("heading", { name: customer.name });
  expect(screen.queryByRole("button", { name: /Thao tác/ })).toBeNull();
  expect(request.mock.calls.some(([p]) => p === preview)).toBe(false);
});
test("draft blocker appears only in confirmation without private fields", async () => {
  const { controls, writes } = setup("active");
  controls.blockers = [
    {
      code: "CUSTOMER_DRAFT",
      message: draft,
      number: privateDraftNumber,
    } as (typeof controls.blockers)[number],
  ];
  await open("Ngừng hoạt động");
  expect(await screen.findByText(draft)).toBeVisible();
  expect(screen.queryByText(new RegExp(privateDraftNumber))).toBeNull();
  expect(screen.queryByRole("button", { name: "Xác nhận" })).toBeNull();
  expect(writes()).toHaveLength(0);
});
test("Excel dependencies explain why deletion is blocked; absent activation permission is hidden", async () => {
  const { customer, controls } = setup("inactive", ["delete"]);
  customer.source = "excel_import";
  const message = "Khách có dữ liệu liên quan. Giữ ở trạng thái ngừng.";
  controls.blockers = [{ code: "CUSTOMER_DEPENDENCIES", message }];
  await menu();
  expect(await screen.findByRole("menuitem", { name: "Xóa" })).toBeVisible();
  expect(screen.queryByRole("menuitem", { name: "Mở lại" })).toBeNull();
});
test("recover uncertain activation only by manually replaying the identical command", async () => {
  const { controls, writes } = setup("inactive");
  controls.errors = [new Error("SQL"), new AdminHttpError(429, "LIMIT", "Thử sau")];
  await open("Mở lại");
  expect(screen.getByText(/Giá riêng cũ sẽ có hiệu lực trở lại/)).toBeVisible();
  fireEvent.click(await review());
  await screen.findByText(/Chưa xác nhận được kết quả lưu/);
  expect(screen.queryByText(/SQL/)).toBeNull();
  await user().keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(writes()).toHaveLength(1);
  fireEvent.click(button("Thử lại"));
  await screen.findByText(/LIMIT/);
  expect(writes()).toHaveLength(2);
  fireEvent.click(button("Thử lại"));
  expect(await screen.findByText("Đã mở lại 001.")).toBeVisible();
  expect(writes()).toEqual(Array(3).fill(writes()[0]));
});
test.each([
  ["CUSTOMER_REVISION", "Khách đã được cập nhật."],
  ["CUSTOMER_PREVIEW_CHANGED", "Vui lòng xem lại thay đổi."],
])("second tab or changed dependencies invalidate confirmation: %s", async (code, message) => {
  const { controls, writes } = setup("active");
  controls.errors = [new AdminHttpError(409, code, message)];
  await open("Ngừng hoạt động");
  const confirm = await review();
  controls.blockers = [{ code: "CUSTOMER_DRAFT", message: draft }];
  fireEvent.click(confirm);
  expect(await screen.findByText(new RegExp(message))).toBeVisible();
  expect(screen.queryByRole("button", { name: "Xác nhận" })).toBeNull();
  expect(writes()).toHaveLength(1);
  fireEvent.click(button("Quay lại"));
  await open("Ngừng hoạt động");
  expect(writes()).toHaveLength(1);
});
test.each([true, false])(
  "revocation at commit clears personal data without retry (list=%s)",
  async (fromList) => {
    const { controls, writes } = setup("active", ["deactivate"], fromList);
    controls.errors = [new AdminHttpError(403, "FORBIDDEN", "private")];
    await open("Ngừng hoạt động");
    fireEvent.click(await review());
    expect(await screen.findByText("Không có quyền")).toBeVisible();
    expect(screen.queryByText("Nhà sách thử")).toBeNull();
    expect(writes()).toHaveLength(1);
  },
);
test("failed post-commit reload retries only reads", async () => {
  const { controls, writes } = setup("active");
  await open("Ngừng hoạt động");
  controls.failRead = true;
  fireEvent.click(await review());
  await screen.findByText(/Đã lưu, chưa tải được hồ sơ mới/);
  controls.failRead = false;
  fireEvent.click(button("Thử lại"));
  await screen.findByText("Đã ngừng");
  expect(writes()).toHaveLength(1);
});

test("stale tab must load the newer revision before another review", async () => {
  const { customer, writes } = setup("active");
  await open("Ngừng hoạt động");
  const confirm = await review();
  customer.revision++;
  customer.name = "Bản mới";
  fireEvent.click(confirm);
  await screen.findByText(/Khách đã được cập nhật/);
  fireEvent.click(button("Quay lại"));
  await screen.findByRole("heading", { name: "Bản mới" });
  expect(writes()).toHaveLength(1);
});
test("expired preview keeps the reason but cannot be submitted", async () => {
  const { controls, writes } = setup("active");
  await open("Ngừng hoạt động");
  controls.expiresAt = "2000-01-01";
  fireEvent.click(await review());
  await screen.findByText(/đã hết hạn/);
  expect(screen.getByLabelText(/Lý do thay đổi/)).toHaveValue("  Kiểm tra  ");
  expect(writes()).toHaveLength(0);
});
test("reason review catches a new draft and never enables a write", async () => {
  const { controls, writes } = setup("active");
  await open("Ngừng hoạt động");
  const reason = screen.getByLabelText(/Lý do thay đổi/);
  fireEvent.change(reason, { target: { value: "a".repeat(501) } });
  fireEvent.click(button("Xem lại"));
  expect(screen.getByText(/không quá 500/)).toBeVisible();
  expect(reason).toHaveFocus();
  controls.blockers = [{ code: "CUSTOMER_DRAFT", message: draft }];
  fireEvent.change(reason, { target: { value: "a".repeat(500) } });
  fireEvent.click(button("Xem lại"));
  await screen.findByText(draft);
  expect(screen.queryByRole("button", { name: "Xác nhận" })).toBeNull();
  expect(writes()).toHaveLength(0);
});

test("a lost reply remains recoverable from the list after leaving the profile", async () => {
  const { controls, router, writes } = setup("active");
  controls.errors = [new Error("lost")];
  await open("Ngừng hoạt động");
  fireEvent.click(await review());
  await screen.findByText(/Chưa xác nhận được kết quả lưu/);
  await user().keyboard("{Escape}");
  await act(() => router.navigate({ to: "/admin/erp/customers" }));
  await screen.findByRole("heading", { name: "Khách hàng" });
  expect(writes()).toHaveLength(1);
  fireEvent.click(await screen.findByRole("button", { name: "Thử lại" }));
  await screen.findByText("Đã ngừng sử dụng 001.");
  expect(writes()).toEqual([writes()[0], writes()[0]]);
});
test("the menu works from the keyboard after asynchronous preflight", async () => {
  setup("active");
  const trigger = await menu();
  await screen.findByRole("menuitem", { name: "Ngừng hoạt động" });
  await user().keyboard("{ArrowDown}{Enter}");
  await screen.findByRole("dialog");
  await waitFor(() => expect(button("Quay lại")).toHaveFocus());
  await user().keyboard("{Escape}");
  await waitFor(() => expect(trigger).toHaveFocus());
});
test("a double click on review cannot also confirm a destructive command", async () => {
  const { writes } = setup("inactive");
  await open("Xóa");
  fireEvent.change(screen.getByLabelText(/Lý do thay đổi/), { target: { value: "Kiểm tra" } });
  await user().dblClick(button("Xem lại"));
  expect(writes()).toHaveLength(0);
  expect(button("Quay lại")).toHaveFocus();
});
test("deleted profile returns to read-only retry if reloading the list fails", async () => {
  const { controls, writes } = setup("inactive");
  await open("Xóa");
  controls.failRead = true;
  fireEvent.click(await review());
  await screen.findByText(/Đã lưu, chưa tải được hồ sơ mới/);
  controls.failRead = false;
  fireEvent.click(button("Thử lại"));
  await screen.findByText("Chưa có khách hàng");
  expect(writes()).toHaveLength(1);
});

async function collapsedRecovery(edit = false) {
  const fixture = setup("active", edit ? ["deactivate", "update"] : undefined);
  if (edit) fixture.customer.allowedActions = ["update"];
  fixture.controls.errors = [new Error("lost")];
  await open("Ngừng hoạt động");
  fireEvent.click(await review());
  await screen.findByText(/Chưa xác nhận được kết quả lưu/);
  await user().keyboard("{Escape}");
  await screen.findByText("Ngừng hoạt động · 001");
  return fixture;
}

test("Escape after a lost reply focuses inline recovery", async () => {
  await collapsedRecovery();
  await waitFor(() => expect(button("Thử lại")).toHaveFocus());
});

test("successful recovery supersedes an unfinished first list read", async () => {
  const { request, router, writes } = await collapsedRecovery();
  const read = request.getMockImplementation()!;
  let release!: () => void;
  const delay = new Promise<void>((resolve) => {
    release = resolve;
  });
  let old: AbortSignal | undefined;
  request.mockImplementation(async (path, options) => {
    const response = await read(path, options);
    if (!old && path.startsWith(base + "?")) {
      old = options?.signal;
      await delay;
    }
    return response;
  });
  await act(() => router.navigate({ to: list }));
  await waitFor(() => expect(old).toBeDefined());
  fireEvent.click(button("Thử lại"));
  await screen.findByText("Đã ngừng sử dụng 001.");
  await act(async () => release());
  await screen.findByText("Chưa có khách hàng");
  expect(old?.aborted).toBe(true);
  expect(writes()).toEqual([writes()[0], writes()[0]]);
});

test.each(["list", "profile"])("%s denial purges recovery before another filter", async (page) => {
  const { request, router, writes } = await collapsedRecovery();
  const client = router.options.context.queryClient;
  const deny = () =>
    request.mockRejectedValueOnce(new AdminHttpError(403, "DENIED", "Không có quyền"));
  if (page === "profile") {
    deny();
    await act(() => client.invalidateQueries({ queryKey: ["bibi-admin", "erp", "customers"] }));
    await screen.findByText("Không có quyền");
    expect(JSON.stringify(client.getQueriesData({}))).not.toMatch(/Kiểm tra|Nhà sách thử/);
  }
  await act(() => router.navigate({ to: list }));
  await screen.findByText("Nhà sách thử");
  if (page === "list") {
    deny();
    fireEvent.change(screen.getByLabelText("Lọc VAT"), { target: { value: "yes" } });
    await screen.findByText(/DENIED/);
    expect(JSON.stringify(client.getQueriesData({}))).not.toMatch(/Kiểm tra|Nhà sách thử/);
  }
  fireEvent.change(screen.getByLabelText("Lọc VAT"), { target: { value: "no" } });
  await screen.findByText("Nhà sách thử");
  expect(screen.queryByText("Ngừng hoạt động · 001")).toBeNull();
  expect(button("Thao tác 001")).toBeEnabled();
  expect(writes()).toHaveLength(1);
});

async function navigatingRetry(edit = false) {
  const fixture = await collapsedRecovery(edit);
  const { request, router } = fixture;
  let resolve!: (result: unknown) => void;
  let reject!: (error: Error) => void;
  request.mockImplementationOnce(
    () =>
      new Promise((ok, fail) => {
        resolve = ok;
        reject = fail;
      }),
  );
  fireEvent.click(button("Thử lại"));
  await act(() => router.navigate({ to: list }));
  await screen.findByText("Nhà sách thử");
  return { ...fixture, resolve, reject };
}

test("late retry denial clears the already loaded list and recovery", async () => {
  const { reject, writes, router } = await navigatingRetry();
  await act(async () => reject(new AdminHttpError(403, "DENIED", "Không có quyền")));
  await screen.findByText("Không có quyền");
  expect(screen.queryByText("Nhà sách thử")).toBeNull();
  expect(screen.queryByRole("button", { name: "Thử lại" })).toBeNull();
  expect(JSON.stringify(router.options.context.queryClient.getQueriesData({}))).not.toMatch(
    /Kiểm tra|Nhà sách thử/,
  );
  expect(writes()).toHaveLength(2);
});

test("late success clears recovery and refreshes the current list", async () => {
  const { resolve, customer, writes } = await navigatingRetry();
  customer.state = "inactive";
  await act(async () => resolve({ id, code: customer.code, revision: 5, state: customer.state }));
  await screen.findByText("Chưa có khách hàng");
  expect(screen.queryByText("Ngừng hoạt động · 001")).toBeNull();
  expect(writes()).toHaveLength(2);
});

test("navigation cannot replay an in-flight retry until it becomes uncertain", async () => {
  const { reject, writes } = await navigatingRetry();
  const retry = screen.queryByRole("button", { name: "Thử lại" });
  if (retry) fireEvent.click(retry);
  expect(writes()).toHaveLength(2);
  await act(async () => reject(new Error("lost again")));
  fireEvent.click(await screen.findByRole("button", { name: "Thử lại" }));
  await screen.findByText("Chưa có khách hàng");
  expect(writes()).toEqual(Array(3).fill(writes()[0]));
});

test("editor detail denial purges recovery before returning to a slow list", async () => {
  const { request, router, writes } = await collapsedRecovery(true);
  request.mockRejectedValueOnce(new AdminHttpError(403, "DENIED", "Không có quyền"));
  fireEvent.click(screen.getByRole("link", { name: "Chỉnh sửa" }));
  await screen.findByText("Không có quyền");
  request.mockImplementationOnce(() => new Promise(() => {}));
  await act(() => router.navigate({ to: list }));
  await screen.findByRole("heading", { name: "Khách hàng" });
  expect(screen.queryByText("Ngừng hoạt động · 001")).toBeNull();
  expect(screen.queryByRole("button", { name: "Thử lại" })).toBeNull();
  expect(writes()).toHaveLength(1);
});

test.each([
  ["same", 403],
  ["different", 403],
  ["same", 404],
] as const)(
  "late denial cannot clear a new command for a %s account (%i)",
  async (account, status) => {
    const { reject, admin, request, controls, writes } = await navigatingRetry();
    if (account === "different") {
      await act(() => admin().logout());
      await act(() => admin().login({ username: "next", password: "" }));
    } else {
      request.mockRejectedValueOnce(new AdminHttpError(403, "DENIED", "Không có quyền"));
      fireEvent.change(screen.getByLabelText("Lọc VAT"), { target: { value: "yes" } });
      await screen.findByText(/DENIED/);
      fireEvent.click(button("Thử lại"));
    }
    await screen.findByText("Nhà sách thử");
    controls.errors = [new Error("new loss")];
    await open("Ngừng hoạt động");
    fireEvent.click(await review());
    await screen.findByText(/Chưa xác nhận được kết quả lưu/);
    await user().keyboard("{Escape}");
    await act(async () =>
      reject(
        status === 404 ? missingCustomer() : new AdminHttpError(403, "DENIED", "Không có quyền"),
      ),
    );
    fireEvent.click(button("Thử lại"));
    await screen.findByText("Đã ngừng sử dụng 001.");
    expect(writes()).toHaveLength(4);
    expect(writes()[3]).toEqual(writes()[2]);
    expect(writes()[3]).not.toEqual(writes()[1]);
  },
);

test("late definitive conflict retires the exact command", async () => {
  const { reject, writes } = await navigatingRetry();
  await act(async () =>
    reject(new AdminHttpError(409, "CUSTOMER_REVISION", "Khách đã được cập nhật.")),
  );
  await waitFor(() => expect(button("Thao tác 001")).toBeEnabled());
  expect(screen.queryByText("Ngừng hoạt động · 001")).toBeNull();
  expect(writes()).toHaveLength(2);
});

test("a denied ERP availability check retires pending lifecycle data while away", async () => {
  const { router, writes } = await collapsedRecovery(true);
  fireEvent.click(screen.getByRole("link", { name: "Chỉnh sửa" }));
  await screen.findByLabelText(/Tên khách/);
  const client = router.options.context.queryClient;
  await act(async () => {
    await expect(
      client.fetchQuery({
        queryKey: ["bibi-admin", "erp-availability", profile.id, profile.revision],
        queryFn: async () => {
          throw new AdminHttpError(403, "DENIED", "Không có quyền");
        },
        retry: false,
      }),
    ).rejects.toThrow();
  });
  expect(JSON.stringify(client.getQueriesData({}))).not.toContain("Kiểm tra");
  expect(writes()).toHaveLength(1);
});

test.each(["success", "conflict", "denial", "missing"])(
  "late %s while another customer has a dirty editor",
  async (outcome) => {
    const { router, request, resolve, reject, customer } = await navigatingRetry(true);
    const otherId = id.slice(0, -1) + "2";
    request.mockResolvedValueOnce({ ...customer, id: otherId, code: "002", name: "Other" });
    await act(() =>
      router.navigate({ to: "/admin/erp/customers/$id/edit", params: { id: otherId } }),
    );
    fireEvent.change(await screen.findByLabelText(/Tên khách/), {
      target: { value: "Unsaved change" },
    });
    request.mockClear();
    request.mockRejectedValueOnce(new Error("network"));
    await act(async () => {
      if (outcome === "success")
        resolve({ id, code: customer.code, revision: 5, state: "inactive" });
      else if (outcome === "conflict")
        reject(new AdminHttpError(409, "CUSTOMER_REVISION", "Changed"));
      else if (outcome === "missing") reject(missingCustomer());
      else reject(new AdminHttpError(403, "DENIED", "Denied"));
    });
    if (outcome === "denial") {
      await screen.findByText("Không có quyền");
      expect(screen.queryByDisplayValue("Unsaved change")).toBeNull();
    } else {
      expect(screen.getByLabelText(/Tên khách/)).toHaveValue("Unsaved change");
    }
    expect(request).not.toHaveBeenCalled();
  },
);

test.each([true, false])(
  "menu preflight denial after first transient failure (current=%s)",
  async (current) => {
    const { request, writes } = setup("inactive");
    await screen.findByRole("button", { name: "Thao tác 001" });
    let deny!: (error: Error) => void;
    request
      .mockRejectedValueOnce(new AdminHttpError(503, "UNAVAILABLE", "Offline"))
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            deny = reject;
          }),
      );
    await menu();
    await screen.findByRole("menuitem", { name: /Tải lại/ });
    if (!current) {
      await user().keyboard("{Escape}");
      await menu();
      await screen.findByRole("menuitem", { name: "Xóa" });
    }
    await act(async () => deny(new AdminHttpError(403, "DENIED", "Denied")));
    if (current) {
      await screen.findByText("Không có quyền");
      expect(screen.queryByText("Nhà sách thử")).toBeNull();
    } else expect(screen.getByRole("menuitem", { name: "Xóa" })).toBeVisible();
    expect(writes()).toHaveLength(0);
  },
);

const otherId = id.slice(0, -1) + "2";
const missingCustomer = () => new AdminHttpError(404, "CUSTOMER_NOT_FOUND", "Not found");

test.each(["edit", "profile"])(
  "unrelated missing %s preserves exact pending command",
  async (page) => {
    const { router, request, writes } = await collapsedRecovery(true);
    request.mockRejectedValueOnce(missingCustomer());
    await act(() =>
      router.navigate({
        to: page === "edit" ? "/admin/erp/customers/$id/edit" : "/admin/erp/customers/$id",
        params: { id: otherId },
      }),
    );
    await screen.findByText("Không tìm thấy khách");
    await act(() => router.navigate({ to: list }));
    await screen.findByText("Nhà sách thử");
    expect(writes()).toHaveLength(1);
    expect(button("Thao tác 001")).toBeDisabled();
    fireEvent.click(button("Thử lại"));
    await screen.findByText("Chưa có khách hàng");
    expect(writes()).toEqual([writes()[0], writes()[0]]);
  },
);

test.each(["edit", "profile"])("missing B on %s recheck preserves A recovery", async (page) => {
  const { router, request, writes, customer } = await collapsedRecovery(true);
  request.mockResolvedValueOnce({ ...customer, id: otherId, code: "002", name: "Other" });
  await act(() =>
    router.navigate({
      to: page === "edit" ? "/admin/erp/customers/$id/edit" : "/admin/erp/customers/$id",
      params: { id: otherId },
    }),
  );
  request.mockRejectedValueOnce(missingCustomer());
  if (page === "edit") {
    fireEvent.change(await screen.findByLabelText(/Tên khách/), {
      target: { value: "Updated other" },
    });
    fireEvent.change(screen.getByLabelText(/Lý do/), { target: { value: "Change" } });
    fireEvent.click(button("Xem lại"));
  } else {
    await screen.findByRole("heading", { name: "Other" });
    await act(() =>
      router.options.context.queryClient.invalidateQueries({
        predicate: (q) => q.queryKey.includes(otherId),
      }),
    );
  }
  await screen.findByText("Không tìm thấy khách");
  await act(() => router.navigate({ to: list }));
  await screen.findByText("Nhà sách thử");
  expect(writes()).toHaveLength(1);
  fireEvent.click(button("Thử lại"));
  await screen.findByText("Chưa có khách hàng");
  expect(writes()).toEqual([writes()[0], writes()[0]]);
});

test.each(["edit", "profile", "list"])(
  "late missing A clears its private data on %s",
  async (page) => {
    const { router, reject, writes } = await navigatingRetry(true);
    if (page === "edit") {
      await act(() => router.navigate({ to: "/admin/erp/customers/$id/edit", params: { id } }));
      await screen.findByLabelText(/Tên khách/);
    } else if (page === "profile") {
      await act(() => router.navigate({ to: "/admin/erp/customers/$id", params: { id } }));
      await screen.findByRole("heading", { name: "Nhà sách thử" });
    }
    await act(async () => reject(missingCustomer()));
    await screen.findByText("Không tìm thấy khách");
    expect(JSON.stringify(router.options.context.queryClient.getQueriesData({}))).not.toMatch(
      /Kiểm tra|Nhà sách thử/,
    );
    expect(screen.queryByText("Ngừng hoạt động · 001")).toBeNull();
    expect(writes()).toHaveLength(2);
  },
);

test("list menu missing A removes only A, keeping other rows usable", async () => {
  const { request, writes, customer } = setup("active", ["deactivate"], true);
  await screen.findByText("Nhà sách thử");
  request.mockResolvedValueOnce({
    customers: [customer, { ...customer, id: otherId, code: "002", name: "Other" }],
    moreCustomers: false,
  });
  fireEvent.change(screen.getByLabelText("Lọc VAT"), { target: { value: "yes" } });
  await screen.findByText("Other");
  request.mockRejectedValueOnce(missingCustomer());
  await menu();
  await screen.findByText("Không tìm thấy khách");
  expect(screen.queryByText("Nhà sách thử")).toBeNull();
  expect(button("Thao tác 002")).toBeEnabled();
  expect(writes()).toHaveLength(0);
});

test("untargeted missing list response cannot retire an uncertain command", async () => {
  const { router, request, writes } = await collapsedRecovery();
  request.mockRejectedValueOnce(missingCustomer());
  await act(() => router.navigate({ to: list }));
  await screen.findByText(/CUSTOMER_NOT_FOUND/);
  expect(screen.queryByText("Ngừng hoạt động · 001")).toBeNull();
  fireEvent.click(button("Thử lại"));
  await screen.findByText("Nhà sách thử");
  expect(writes()).toHaveLength(1);
  fireEvent.click(button("Thử lại"));
  await screen.findByText("Chưa có khách hàng");
  expect(writes()).toEqual([writes()[0], writes()[0]]);
});

test("missing A during a slow list load cannot restore its stale row", async () => {
  const { request, router, customer, writes } = await collapsedRecovery();
  let release!: (page: unknown) => void;
  request.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  await act(() => router.navigate({ to: list }));
  request.mockRejectedValueOnce(missingCustomer());
  fireEvent.click(button("Thử lại"));
  await screen.findByText("Không tìm thấy khách");
  await act(async () => release({ customers: [customer], moreCustomers: false }));
  expect(screen.queryByText(customer.name)).toBeNull();
  expect(screen.queryByText("Ngừng hoạt động · 001")).toBeNull();
  customer.state = "deleted";
  fireEvent.click(button("Thử lại"));
  await screen.findByText("Chưa có khách hàng");
  expect(writes()).toHaveLength(2);
});

async function failedRefetch(
  state: Detail["state"],
  label: string,
  fromList = false,
  inFlight = true,
) {
  const fixture = setup(state, Object.keys(target), fromList);
  const { request, router, controls } = fixture;
  await screen.findByRole("button", { name: "Thao tác 001" });
  let failRead!: (error: Error) => void;
  request.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        failRead = reject;
      }),
  );
  act(() => {
    void router.options.context.queryClient.invalidateQueries({
      queryKey: ["bibi-admin", "erp", "customers"],
    });
  });
  await open(label);
  const confirm = await review();
  let rejectWrite!: (error: Error) => void;
  let finishWrite!: (result: unknown) => void;
  if (inFlight)
    request.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          finishWrite = resolve;
          rejectWrite = reject;
        }),
    );
  else controls.errors = [new Error("lost")];
  fireEvent.click(confirm);
  if (!inFlight) {
    await screen.findByText(/Chưa xác nhận được kết quả lưu/);
    await user().keyboard("{Escape}");
  }
  await act(async () => failRead(new AdminHttpError(503, "OLD_READ", "Slow read")));
  const readError = await screen.findByText(/OLD_READ/);
  async function retryRead() {
    // The busy list dialog keeps the underlying retry button inert.
    if (fromList && inFlight)
      await act(() =>
        router.options.context.queryClient.refetchQueries({
          queryKey: ["bibi-admin", "erp", "customers"],
          type: "active",
        }),
      );
    else
      fireEvent.click(
        within(readError.closest<HTMLElement>('[role="alert"]')!).getByRole("button", {
          name: "Thử lại",
        }),
      );
    await waitFor(() => expect(readError).not.toBeInTheDocument());
  }
  return { ...fixture, retryRead, finishWrite, rejectWrite };
}

test.each(["profile", "list", "in-flight", "late success"])(
  "older GET failure cannot mask or replay lifecycle recovery: %s",
  async (scenario) => {
    const fromList = scenario === "list";
    const inFlight = scenario === "in-flight" || scenario === "late success";
    const { request, customer, writes, retryRead, finishWrite, rejectWrite } = await failedRefetch(
      "active",
      "Ngừng hoạt động",
      fromList,
      inFlight,
    );
    await retryRead();
    await screen.findByRole("button", { name: "Thao tác 001" });
    expect(writes()).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    if (inFlight) {
      expect(screen.queryByRole("button", { name: "Thử lại" })).toBeNull();
      if (scenario === "late success") {
        customer.state = "inactive";
        await act(async () =>
          finishWrite({ id, code: customer.code, state: customer.state, revision: 5 }),
        );
        await screen.findByText("Đã ngừng");
        expect(screen.queryByText("Ngừng hoạt động · 001")).toBeNull();
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(writes()).toHaveLength(1);
        return;
      }
      await act(async () => rejectWrite(new Error("lost")));
    }
    await screen.findByText("Ngừng hoạt động · 001");
    expect(writes()).toHaveLength(1);
    fireEvent.click(await screen.findByRole("button", { name: "Thử lại" }));
    await screen.findByText("Đã ngừng sử dụng 001.");
    expect(writes()).toEqual([writes()[0], writes()[0]]);
    expect(request.mock.calls.filter(([path]) => path === preview)).toHaveLength(2);
  },
);

for (const timing of ["before", "after"]) {
  test.each([
    ["inactive", "Xóa", "delete", "Đã xóa 001.", false],
    ["inactive", "Mở lại", "activate", "Đã mở lại 001.", false],
    ["deleted", "Khôi phục", "restore", "Đã khôi phục 001 ở trạng thái ngừng.", false],
    ["active", "Ngừng hoạt động", "deactivate", "Đã ngừng sử dụng 001.", false],
    ["active", "Ngừng hoạt động", "deactivate", "Đã ngừng sử dụng 001.", true],
  ] as const)(
    "late success " + timing + " read retry: %s %s (%s, %s, list=%s)",
    async (state, label, action, notice, fromList) => {
      const { router, request, customer, writes, retryRead, finishWrite } = await failedRefetch(
        state,
        label,
        fromList,
      );
      if (timing === "after") await retryRead();
      const reads = () =>
        request.mock.calls.filter(([path]) =>
          fromList || action === "delete" ? path.startsWith(base + "?") : path === detail,
        ).length;
      const previous = reads();
      customer.state = target[action];
      await act(async () =>
        finishWrite({ id, code: customer.code, state: customer.state, revision: 5 }),
      );
      const expected = action === "delete" || fromList ? list : list + "/" + id;
      await waitFor(() => expect(router.state.location.pathname).toBe(expected));
      await waitFor(() => expect(reads()).toBe(previous + 1));
      expect(await screen.findAllByText(notice)).toHaveLength(1);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(writes()).toHaveLength(1);
    },
  );
}

test.each(["route", "session"])("late delete cannot redirect another %s", async (change) => {
  const { router, request, admin, customer, retryRead, finishWrite, writes } = await failedRefetch(
    "inactive",
    "Xóa",
  );
  await retryRead();
  if (change === "route") {
    request.mockResolvedValueOnce({ ...customer, id: otherId, code: "002" });
    await act(() => router.navigate({ to: "/admin/erp/customers/$id", params: { id: otherId } }));
    await screen.findByRole("button", { name: "Thao tác 002" });
  } else {
    await act(() => admin().logout());
    await act(() => admin().login({ username: "next", password: "" }));
    await screen.findByRole("button", { name: "Thao tác 001" });
  }
  const path = router.state.location.pathname;
  await act(async () => finishWrite({ id, code: customer.code, state: "deleted", revision: 5 }));
  expect(router.state.location.pathname).toBe(path);
  expect(screen.queryByText("Đã xóa 001.")).toBeNull();
  expect(writes()).toHaveLength(1);
});

test.each([true, false])(
  "router basepath preserves lifecycle outcomes (list=%s)",
  async (fromList) => {
    const { router, writes } = setup(
      fromList ? "active" : "inactive",
      Object.keys(target),
      fromList,
      "/~vhplasti",
    );
    await open(fromList ? "Ngừng hoạt động" : "Xóa");
    fireEvent.click(await review());
    await waitFor(() => expect(router.history.location.pathname).toBe("/~vhplasti" + list));
    expect(
      await screen.findAllByText(fromList ? "Đã ngừng sử dụng 001." : "Đã xóa 001."),
    ).toHaveLength(1);
    expect(writes()).toHaveLength(1);
  },
);

async function deleteDuringHistory(fixture = setup("inactive", ["delete", "history"])) {
  const { request } = fixture;
  const tab = await screen.findByRole("tab", { name: "Lịch sử thay đổi" });
  const history = Promise.withResolvers<never>();
  request.mockReturnValueOnce(history.promise);
  fireEvent.click(tab);
  await waitFor(() => expect(request.mock.calls.at(-1)?.[0]).toBe(detail + "/history"));
  await open("Xóa");
  const confirm = await review();
  const write = Promise.withResolvers<unknown>();
  request.mockReturnValueOnce(write.promise);
  fireEvent.click(confirm);
  const succeed = () => write.resolve({ id, code: "001", state: "deleted", revision: 5 });
  return { ...fixture, history, write, succeed };
}

test.each(["success", "conflict", "denied", "pending"])(
  "tab denial resets reads without losing or exposing outcome: %s",
  async (outcome) => {
    const { request, customer, router, writes, history, write, succeed } =
      await deleteDuringHistory();
    const recheck = Promise.withResolvers<Detail>();
    request.mockReturnValueOnce(recheck.promise);
    await act(async () => history.reject(new AdminHttpError(403, "DENIED", "Không có quyền")));
    await waitFor(() => expect(request.mock.calls.at(-1)?.[0]).toBe(detail));
    if (outcome === "pending" || outcome === "denied") {
      await act(async () => succeed());
      expect(screen.queryByText("Đã xóa 001.")).toBeNull();
      expect(router.state.location.pathname).toBe(list + "/" + id);
    }
    if (outcome === "denied") {
      await act(async () => recheck.reject(new AdminHttpError(403, "DENIED", "Không có quyền")));
      await screen.findByText("Không có quyền");
      expect(screen.queryByText("Đã xóa 001.")).toBeNull();
      expect(screen.queryByText(/001/)).toBeNull();
      return;
    }
    await act(async () => recheck.resolve({ ...customer }));
    if (outcome !== "pending") await screen.findByRole("button", { name: "Thao tác 001" });
    if (outcome === "conflict") {
      await act(async () => write.reject(new AdminHttpError(409, "CUSTOMER_DRAFT", draft)));
      expect(await screen.findAllByText(/CUSTOMER_DRAFT/)).toHaveLength(1);
      expect(router.state.location.pathname).toBe(list + "/" + id);
    } else {
      if (outcome === "success") await act(async () => succeed());
      await waitFor(() => expect(router.state.location.pathname).toBe(list));
      expect(await screen.findAllByText("Đã xóa 001.")).toHaveLength(1);
    }
    expect(writes()).toHaveLength(1);
  },
);
test.each([
  [false, false],
  [false, true],
  [true, false],
  [true, true],
])("draft conflict survives read reset (list=%s retryFirst=%s)", async (fromList, retryFirst) => {
  const { rejectWrite, retryRead, writes } = await failedRefetch(
    "active",
    "Ngừng hoạt động",
    fromList,
  );
  if (retryFirst) await retryRead();
  await act(async () => rejectWrite(new AdminHttpError(409, "CUSTOMER_DRAFT", draft)));
  if (!retryFirst && !fromList) await retryRead();
  const errors = await screen.findAllByText(/CUSTOMER_DRAFT/);
  expect(errors).toHaveLength(1);
  expect(errors[0]).toHaveTextContent(draft);
  expect(screen.queryByRole("button", { name: "Xác nhận" })).toBeNull();
  expect(writes()).toHaveLength(1);
});

test.each(["success", "conflict"])(
  "immediate basepath navigation suppresses stale %s",
  async (outcome) => {
    const { router, writes, request, customer } = setup(
      "inactive",
      ["delete"],
      false,
      "/~vhplasti",
    );
    await open("Xóa");
    const confirm = await review();
    const write = Promise.withResolvers<unknown>();
    request.mockReturnValueOnce(write.promise);
    fireEvent.click(confirm);
    const original = request.getMockImplementation()!;
    request.mockImplementation((path, options) =>
      path === base + "/" + otherId
        ? Promise.resolve({ ...customer, id: otherId, code: "002" })
        : original(path, options),
    );
    await act(async () => {
      router.history.push("/~vhplasti" + list + "/" + otherId);
      if (outcome === "success")
        write.resolve({ id, code: customer.code, state: "deleted", revision: 5 });
      else write.reject(new AdminHttpError(409, "CUSTOMER_DRAFT", draft));
    });
    await screen.findByRole("button", { name: "Thao tác 002" });
    expect(router.history.location.pathname).toBe("/~vhplasti" + list + "/" + otherId);
    expect(screen.queryByText("Đã xóa 001.")).toBeNull();
    expect(screen.queryByText(/CUSTOMER_DRAFT/)).toBeNull();
    expect(writes()).toHaveLength(1);
  },
);

async function interruptedReview(
  reset: "profile" | "list" | "changed" | "tab",
  pendingPreview: boolean,
) {
  const fixture = setup("active", ["deactivate", "activate", "history"], reset === "list");
  const { router, request, customer } = fixture;
  const read = Promise.withResolvers<unknown>();
  await screen.findByRole("button", { name: "Thao tác 001" });
  request.mockReturnValueOnce(read.promise);
  if (reset === "tab") {
    fireEvent.click(screen.getByRole("tab", { name: "Lịch sử thay đổi" }));
    await waitFor(() => expect(request.mock.calls.at(-1)?.[0]).toBe(detail + "/history"));
  } else
    act(() => {
      void router.options.context.queryClient.invalidateQueries({
        queryKey: ["bibi-admin", "erp", "customers"],
      });
    });
  await open("Ngừng hoạt động");
  const delayed = Promise.withResolvers<unknown>();
  if (pendingPreview) {
    request.mockReturnValueOnce(delayed.promise);
    fireEvent.change(screen.getByLabelText(/Lý do thay đổi/), { target: { value: "review" } });
    fireEvent.click(button("Xem lại"));
  } else await review();
  if (reset === "changed" || (!pendingPreview && reset === "profile")) {
    customer.name = "Tên mới";
    customer.state = "inactive";
    customer.revision++;
  }
  if (reset === "changed") await act(async () => read.resolve({ ...customer }));
  else if (reset === "tab") {
    await act(async () => read.reject(new AdminHttpError(403, "TAB_DENIED", "Không có quyền")));
    await waitFor(() => expect(request.mock.calls.at(-1)?.[0]).toBe(detail));
  } else {
    await act(async () => read.reject(new AdminHttpError(503, "OLD_READ", "Slow read")));
    const error = await screen.findByText(/OLD_READ/);
    fireEvent.click(within(error.closest<HTMLElement>('[role="alert"]')!).getByText("Thử lại"));
  }
  await waitFor(() => expect(screen.getByLabelText("Thao tác 001")).toBeInTheDocument());
  return { ...fixture, delayed };
}
for (const reset of ["profile", "list", "changed", "tab"] as const) {
  test("late review denial survives " + reset + " reset", async () => {
    const { delayed, writes } = await interruptedReview(reset, true);
    await act(async () => delayed.reject(new AdminHttpError(403, "DENIED", "private")));
    await screen.findByText("Không có quyền");
    expect(screen.queryByText(/Nhà sách thử|Tên mới|001/)).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(writes()).toHaveLength(0);
  });
  test(
    "unsubmitted confirmation is discarded and focus restored on " + reset + " reset",
    async () => {
      const { writes } = await interruptedReview(reset, false);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() => expect(button("Thao tác 001")).toHaveFocus());
      await open(reset === "profile" || reset === "changed" ? "Mở lại" : "Ngừng hoạt động");
      expect(screen.getByLabelText(/Lý do thay đổi/)).toHaveValue("");
      await user().keyboard("{Escape}");
      await waitFor(() => expect(button("Thao tác 001")).toHaveFocus());
      expect(writes()).toHaveLength(0);
    },
  );
}
test.each(["new selection", "session", "navigation", "late success"])(
  "discarded reason preview cannot override %s",
  async (mode) => {
    const { delayed, writes, admin, router } = await interruptedReview("profile", true);
    if (mode === "new selection") await open("Ngừng hoạt động");
    if (mode === "session") {
      await act(() => admin().logout());
      await act(() => admin().login({ username: "next", password: "" }));
    }
    if (mode === "navigation") await act(() => router.navigate({ to: list }));
    await act(async () => {
      if (mode === "late success")
        delayed.resolve({ blockers: [], token: "old", expiresAt: "2099-01-01" });
      else delayed.reject(new AdminHttpError(403, "DENIED", "private"));
    });
    if (mode === "new selection") expect(screen.getByLabelText(/Lý do thay đổi/)).toHaveValue("");
    else await screen.findByRole("button", { name: "Thao tác 001" });
    expect(screen.queryByText("Không có quyền")).toBeNull();
    expect(screen.queryByRole("button", { name: "Xác nhận" })).toBeNull();
    expect(writes()).toHaveLength(0);
  },
);

test.each([true, false])(
  "read update checks the row that opened the menu (list=%s)",
  async (fromList) => {
    const { router, request, customer, writes } = setup(
      "active",
      ["deactivate", "activate"],
      fromList,
    );
    await screen.findByRole("button", { name: "Thao tác 001" });
    const query = router.options.context.queryClient;
    const read = Promise.withResolvers<unknown>();
    request.mockReturnValueOnce(read.promise);
    act(() => {
      void query.invalidateQueries({ queryKey: ["bibi-admin", "erp", "customers"] });
    });
    await menu();
    await screen.findByRole("menuitem", { name: "Ngừng hoạt động" });
    const updated = { ...customer, name: "Tên mới", revision: 5, state: "inactive" };
    await act(async () =>
      read.resolve(fromList ? { customers: [updated], moreCustomers: false } : updated),
    );
    await screen.findAllByText("Tên mới");
    await waitFor(() =>
      expect(screen.queryByRole("menuitem", { name: "Ngừng hoạt động" })).toBeNull(),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(writes()).toHaveLength(0);
  },
);

test.each(["history", "detail first", "write first", "retry"])(
  "verified delete survives CUSTOMER_NOT_FOUND: %s",
  async (order) => {
    const { router, request, writes, history, succeed } = await deleteDuringHistory();
    if (order === "history") await act(async () => history.reject(missingCustomer()));
    else {
      const read = Promise.withResolvers<Detail>();
      request.mockReturnValueOnce(read.promise);
      await act(async () => history.reject(new AdminHttpError(403, "TAB_DENIED", "Denied")));
      await waitFor(() => expect(request.mock.calls.at(-1)?.[0]).toBe(detail));
      if (order !== "detail first") await act(async () => succeed());
      if (order === "retry") {
        await act(async () => read.reject(new AdminHttpError(503, "TRY_AGAIN", "later")));
        await screen.findByText(/TRY_AGAIN/);
        request.mockRejectedValueOnce(missingCustomer());
        fireEvent.click(button("Thử lại"));
      } else await act(async () => read.reject(missingCustomer()));
    }
    if (order === "history" || order === "detail first") {
      await screen.findByText("Không tìm thấy khách");
      expect(JSON.stringify(router.options.context.queryClient.getQueriesData({}))).not.toMatch(
        /Kiểm tra|Nhà sách thử/,
      );
      expect(screen.queryByText(/001/)).toBeNull();
      expect(screen.queryByRole("button", { name: "Thử lại" })).toBeNull();
      await act(async () => succeed());
    }
    await waitFor(() => expect(router.state.location.pathname).toBe(list));
    await screen.findByText("Chưa có khách hàng");
    expect(screen.getAllByText("Đã xóa 001.")).toHaveLength(1);
    expect(request.mock.calls.filter(([p]) => p.startsWith(base + "?"))).toHaveLength(1);
    expect(writes()).toHaveLength(1);
  },
);

test.each(["404", "invalid", "lost", "navigation", "session", "403", "401"])(
  "missing profile is not delete success: %s",
  async (outcome) => {
    const { admin, router, writes, request, customer, history, write, succeed } =
      await deleteDuringHistory();
    await act(async () => history.reject(missingCustomer()));
    await screen.findByText("Không tìm thấy khách");
    if (outcome === "navigation") {
      request.mockResolvedValueOnce({ ...customer, id: otherId, code: "002" });
      await act(() => router.navigate({ to: "/admin/erp/customers/$id", params: { id: otherId } }));
      await screen.findByRole("button", { name: "Thao tác 002" });
    } else if (outcome === "session") {
      await act(() => admin().logout());
      const original = request.getMockImplementation()!;
      request.mockImplementation((path, options) =>
        path === detail + "/history"
          ? Promise.resolve({ items: [], nextCursor: null })
          : original(path, options),
      );
      await act(() => admin().login({ username: "next", password: "" }));
      await screen.findByRole("button", { name: "Thao tác 001" });
    }
    const path = router.state.location.pathname;
    await act(async () => {
      if (outcome === "invalid") write.resolve({ id, code: "001", state: "deleted", revision: 7 });
      else if (outcome === "404") write.reject(missingCustomer());
      else if (outcome === "lost") write.reject(new Error("lost"));
      else if (outcome === "403" || outcome === "401")
        write.reject(new AdminHttpError(Number(outcome), "DENIED", "Denied"));
      else succeed();
    });
    if (outcome === "403" || outcome === "401")
      await screen.findByText(outcome === "403" ? "Không có quyền" : "Đăng nhập lại");
    expect(router.state.location.pathname).toBe(path);
    expect(screen.queryByText(/Đã xóa 001/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Thử lại" })).toBeNull();
    expect(writes()).toHaveLength(1);
  },
);

async function fromInactiveList(focusOther = false) {
  const fixture = setup("inactive", ["delete", "history"], true);
  const { request, customer, router } = fixture;
  await screen.findByText("Chưa có khách hàng");
  const other = { ...customer, id: otherId, code: "002", name: "Other" };
  const page = { customers: [other, customer], moreCustomers: true };
  const original = request.getMockImplementation()!;
  const listReads = () => request.mock.calls.filter(([p]) => p.startsWith(base + "?"));
  request.mockImplementation((path, opts) =>
    path.startsWith(base + "?") ? Promise.resolve(page) : original(path, opts),
  );
  fireEvent.click(button("Bộ lọc"));
  fireEvent.change(screen.getByLabelText("Từ khóa"), { target: { value: "search-term" } });
  fireEvent.change(screen.getByLabelText("Lọc VAT"), { target: { value: "yes" } });
  fireEvent.change(screen.getByLabelText("Trạng thái"), { target: { value: "inactive" } });
  fireEvent.click(await screen.findByRole("button", { name: "Trang sau" }));
  await screen.findByText(/Trang 2/);
  const region = await screen.findByRole("region", { name: "Danh sách khách hàng" });
  region.scrollTop = 175;
  region.scrollLeft = 12;
  if (focusOther) {
    screen.getByRole("row", { name: /Other/ }).focus();
    await act(() => router.navigate({ to: "/admin/erp/customers/$id", params: { id } }));
  } else fireEvent.click(screen.getByRole("link", { name: "001" }));
  await screen.findByRole("tab", { name: "Lịch sử thay đổi" });
  const position = () =>
    router.options.context.queryClient.getQueriesData({
      predicate: (q) => q.queryKey.at(-1) === "position",
    })[0]?.[1];
  expect(position()).toMatchObject({
    focused: focusOther ? otherId : id,
    top: 175,
    left: 12,
    expanded: true,
  });
  page.customers = [other];
  return { fixture, position, listReads };
}

test.each(["normal", "missing", "other focus"])(
  "delete restores inactive list navigation: %s",
  async (mode) => {
    const { fixture, position, listReads } = await fromInactiveList(mode === "other focus");
    const { history, succeed, writes, router } = await deleteDuringHistory(fixture);
    if (mode !== "normal") {
      await act(async () => history.reject(missingCustomer()));
      await screen.findByText("Không tìm thấy khách");
      expect(JSON.stringify(router.options.context.queryClient.getQueriesData({}))).not.toMatch(
        /Nhà sách thử|Kiểm tra/,
      );
    }
    if (mode === "missing") expect(position()).not.toHaveProperty("focused", id);
    if (mode === "other focus") expect(position()).toMatchObject({ focused: otherId });
    const before = listReads().length;
    await act(async () => succeed());
    const row = await screen.findByRole("row", { name: /Other/ });
    expect(listReads()).toHaveLength(before + 1);
    const params = new URL(listReads().at(-1)![0], "https://example.test").searchParams;
    expect(Object.fromEntries(params)).toMatchObject({
      status: "inactive",
      vat: "yes",
      q: "search-term",
      row: "50",
    });
    expect(screen.getByLabelText("Từ khóa")).toHaveValue("search-term");
    expect(button("Bộ lọc")).toHaveAttribute("aria-expanded", "true");
    const region = screen.getByRole("region", { name: "Danh sách khách hàng" });
    expect(region.scrollTop).toBe(175);
    expect(region.scrollLeft).toBe(12);
    if (mode === "other focus") expect(row).toHaveFocus();
    else if (mode === "missing") expect(position()).not.toHaveProperty("focused", id);
    expect(writes()).toHaveLength(1);
  },
);

test.each([401, 403, "logout"] as const)(
  "inactive list navigation purged on %s",
  async (reason) => {
    const { fixture, position } = await fromInactiveList();
    const { router, admin, request } = fixture;
    if (reason === "logout") {
      await act(() => admin().logout());
      expect(position()).toBeUndefined();
      await act(() => admin().login({ username: "next", password: "" }));
      await act(() => router.navigate({ to: list }));
      await screen.findByRole("heading", { name: "Khách hàng" });
      expect(screen.getByLabelText("Từ khóa")).toHaveValue("");
      expect(screen.getByLabelText("Trạng thái")).toHaveValue("active");
    } else {
      request.mockRejectedValueOnce(new AdminHttpError(reason, "DENIED", "Denied"));
      await act(() =>
        router.options.context.queryClient.invalidateQueries({
          queryKey: ["bibi-admin", "erp", "customers"],
        }),
      );
      await screen.findByText(reason === 403 ? "Không có quyền" : "Đăng nhập lại");
      expect(position()).toBeUndefined();
    }
    expect(JSON.stringify(router.options.context.queryClient.getQueriesData({}))).not.toContain(
      "search-term",
    );
  },
);

test("empty last page retains saved status through a failed fallback and manual read retry", async () => {
  const { fixture } = await fromInactiveList();
  const { request, succeed } = await deleteDuringHistory(fixture);
  request
    .mockResolvedValueOnce({ customers: [], moreCustomers: false })
    .mockRejectedValueOnce(new Error("network"));
  await act(async () => succeed());
  const msg = await screen.findByText(/NETWORK_ERROR/);
  expect(msg.textContent).toContain("Đã lưu, chưa tải được hồ sơ mới.");
  fireEvent.click(button("Thử lại"));
  await screen.findByText("Other");
  expect(fixture.writes()).toHaveLength(1);
  expect(screen.getByLabelText("Trạng thái")).toHaveValue("inactive");
});
test("missing row refills the page before advancing by 50", async () => {
  const { request, customer } = setup("inactive", ["delete"], true);
  await screen.findByText("Chưa có khách hàng");
  const rows = Array.from({ length: 52 }, (_, i) => ({
    ...customer,
    id: id.slice(0, -3) + String(i + 1).padStart(3, "0"),
    code: String(i + 1).padStart(3, "0"),
    name: "Customer " + (i + 1),
  }));
  const refill = Promise.withResolvers<void>();
  const original = request.getMockImplementation()!;
  request.mockImplementation((path, opts) => {
    if (path === detail) return Promise.reject(missingCustomer());
    if (!path.startsWith(base + "?")) return original(path, opts);
    const row = Number(new URL(path, "https://example.test").searchParams.get("row"));
    return refill.promise.then(() => ({
      customers: rows.slice(row, row + 50).map(({ allowedActions, ...other }) => other),
      moreCustomers: rows.length > row + 50,
    }));
  });
  request.mockResolvedValueOnce({
    customers: rows.slice(0, 50).map(({ allowedActions, ...other }) => other),
    moreCustomers: true,
  });
  fireEvent.change(screen.getByLabelText("Trạng thái"), {
    target: { value: "inactive" },
  });
  await screen.findByText("Customer 1");
  rows.shift();
  await menu();
  await screen.findByText("Không tìm thấy khách");
  expect(screen.queryByText("Customer 1")).toBeNull();
  expect(button("Trang sau")).toBeDisabled();
  button("Thao tác 002").focus();
  await act(async () => refill.resolve());
  await screen.findByText("Customer 51");
  expect(button("Thao tác 002")).toHaveFocus();
  expect(screen.getByLabelText("Trạng thái")).toHaveValue("inactive");
  fireEvent.click(button("Trang sau"));
  await screen.findByText("Customer 52");
  expect(screen.queryByText("Customer 1")).toBeNull();
});
test("confirmed list delete without restore hides the row during refresh and rejects stale data", async () => {
  const { request, customer } = setup("inactive", ["delete"], true, "", true);
  await screen.findByText("Chưa có khách hàng");
  const { allowedActions, ...summary } = customer;
  request.mockResolvedValueOnce({ customers: [summary], moreCustomers: false });
  fireEvent.change(screen.getByLabelText("Trạng thái"), {
    target: { value: "inactive" },
  });
  await open("Xóa");
  const confirm = await screen.findByRole("button", { name: "Xóa vĩnh viễn" });
  const stale = Promise.withResolvers<unknown>();
  request.mockResolvedValueOnce({ saved: true }).mockReturnValueOnce(stale.promise);
  fireEvent.click(confirm);
  await screen.findByText("Đã xóa 1 khách hàng.");
  await waitFor(() => expect(request.mock.calls.at(-1)?.[0]).toMatch(/customers\?/));
  expect(screen.queryByText(customer.name)).toBeNull();
  await act(async () => stale.resolve({ customers: [summary], moreCustomers: false }));
  await screen.findByText("Không tìm thấy khách phù hợp");
  expect(screen.queryByText(customer.name)).toBeNull();
});
test.each([401, 403])(
  "list denial %s clears private filters without refetching",
  async (status) => {
    const { fixture } = await fromInactiveList();
    const { request, succeed } = await deleteDuringHistory(fixture);
    const client = fixture.router.options.context.queryClient;
    const reads = () => request.mock.calls.filter(([path]) => path.startsWith(base + "?")).length;
    const before = reads();
    request.mockRejectedValueOnce(new AdminHttpError(status, "DENIED", "Denied"));
    await act(async () => succeed());
    await screen.findByText(/DENIED/);
    expect(screen.getByLabelText("Từ khóa")).toHaveValue("");
    expect(screen.getByLabelText("Lọc VAT")).toHaveValue("all");
    expect(screen.getByLabelText("Trạng thái")).toHaveValue("active");
    expect(button("Bộ lọc")).toHaveAttribute("aria-expanded", "false");
    expect(JSON.stringify(client.getQueriesData({}))).not.toContain("search-term");
    expect(reads()).toBe(before + 1);
    fireEvent.click(button("Thử lại"));
    await screen.findByText("Other");
    expect(reads()).toBe(before + 2);
  },
);
test("empty last page returns to the previous page with the same search and status", async () => {
  const { fixture } = await fromInactiveList();
  const { request, succeed, customer } = await deleteDuringHistory(fixture);
  request.mockResolvedValueOnce({ customers: [], moreCustomers: false }).mockResolvedValueOnce({
    customers: [{ ...customer, id: otherId, code: "002" }],
    moreCustomers: false,
  });
  await act(async () => succeed());
  await screen.findByText(/Trang 1/);
  expect(screen.getByLabelText("Từ khóa")).toHaveValue("search-term");
  expect(screen.getByLabelText("Trạng thái")).toHaveValue("inactive");
});

test("deleting the only row on page two waits for refresh before fallback", async () => {
  const { request, customer, writes } = setup("inactive", ["delete"], true, "", true);
  await screen.findByText("Chưa có khách hàng");
  const { allowedActions, ...summary } = customer;
  request
    .mockResolvedValueOnce({
      customers: [{ ...summary, id: otherId, code: "002" }],
      moreCustomers: true,
    })
    .mockResolvedValueOnce({ customers: [summary], moreCustomers: false });
  fireEvent.change(screen.getByLabelText("Trạng thái"), { target: { value: "inactive" } });
  fireEvent.click(await screen.findByRole("button", { name: "Trang sau" }));
  await open("Xóa");
  const confirm = await screen.findByRole("button", { name: "Xóa vĩnh viễn" });
  const page = Promise.withResolvers<unknown>();
  request
    .mockResolvedValueOnce({ saved: true })
    .mockReturnValueOnce(page.promise)
    .mockRejectedValueOnce(new Error("network"));
  fireEvent.click(confirm);
  await screen.findByText("Đã xóa 1 khách hàng.");
  expect(screen.queryByText(customer.name)).toBeNull();
  expect(request.mock.calls.at(-1)?.[0]).toContain("row=50");
  await act(async () => page.resolve({ customers: [], moreCustomers: false }));
  await screen.findByText(/Đã lưu, chưa tải được hồ sơ mới/);
  expect(request.mock.calls.at(-1)?.[0]).toContain("row=0");
  expect(writes()).toHaveLength(1);
});
