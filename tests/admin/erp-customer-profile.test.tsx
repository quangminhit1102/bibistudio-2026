import { afterEach, expect, test, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { focusManager, onlineManager, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, Outlet, RouterProvider } from "@tanstack/react-router";
import { getRouter } from "@/router";
import { AdminLayout } from "@/features/admin/shell/admin-layout";
import { AdminProvider, useAdmin } from "@/features/admin/services/context";
import { createHttpAuthService } from "@/features/admin/accounts/auth/http-service";
import { canAccessAdminPath } from "@/features/admin/shell/navigation";
import { AdminHttpError, createAdminHttp } from "@/lib/admin-http";
import { profile } from "./helpers/http-client";

const viewer = { ...profile, permissions: ["customers.view"] };
const full = {
  ...viewer,
  permissions: [
    ...viewer.permissions,
    "customers.history",
    "customers.restore",
    "sales.view",
    "sales.history",
    "pricing.view",
    "sales_items.view",
  ],
};
const detail = {
  id: "00000000-0000-4000-8000-000000000001",
  code: "001",
  name: "Khách thử",
  kind: "individual",
  source: "excel_import",
  state: "inactive",
  active: 0,
  deleted: null,
  vat: true,
  revision: 4,
  phone: "012345",
  email: null,
  representative: null,
  address: null,
  notes: null,
  extra: null,
  updatedAt: "2026-01-01 17:00:00.000000",
  lockedFields: ["code", "source", "name", "kind", "address", "vat"],
  allowedActions: [],
};
const list = "/admin/erp/customers";
const path = list + "/" + detail.id;
const base = "/api/erp/customers/" + detail.id;
const empty = { items: [], nextCursor: null };
const price = {
  items: [{ name: "Giấy", code: "01", unit: "Tờ", price: "1234.0000", defaultPrice: "5000.0000" }],
  nextCursor: null,
};
function setup(url = path, principal = full, layout = false) {
  localStorage.clear();
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const client = createAdminHttp({ origin: "http://localhost" });
  vi.spyOn(client, "restore").mockResolvedValue(principal);
  vi.spyOn(client, "login").mockResolvedValue({ ...viewer, id: "next" });
  vi.spyOn(client, "logout").mockResolvedValue(undefined);
  const request = vi.spyOn(client, "request").mockImplementation(async (endpoint) => {
    if (endpoint === "/api/profile") return { ...principal, phone: null, avatar: null };
    if (endpoint === "/api/erp/availability") return { ready: true };
    if (endpoint.startsWith("/api/erp/customers?"))
      return { customers: [{ ...detail, vat: 1 }], moreCustomers: true };
    if (endpoint === base) return detail;
    return empty;
  });
  const router = getRouter({ history: createMemoryHistory({ initialEntries: [url] }) });
  const query = router.options.context.queryClient;
  let admin!: ReturnType<typeof useAdmin>;
  function Session() {
    admin = useAdmin();
    return admin.session ? <Outlet /> : null;
  }
  router.routeTree.update({ component: Outlet, shellComponent: undefined });
  router.routesById["/admin"].update({
    component: () => (
      <AdminProvider authFactory={() => createHttpAuthService({ client })}>
        {layout ? <AdminLayout /> : <Session />}
      </AdminProvider>
    ),
  });
  render(
    <QueryClientProvider client={query}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return {
    router,
    request,
    query,
    admin: () => admin,
    last: () => new URL(request.mock.calls.at(-1)![0], "http://localhost"),
  };
}
afterEach(() => {
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const info = () => screen.findByRole("tab", { name: "Thông tin" });
const tab = (name: string) => screen.getByRole("tab", { name });
const button = (name: string) => screen.getByRole("button", { name });

test("tab access prevents network calls and counts", async () => {
  const { request, admin } = setup(path + "?tab=prices", {
    ...viewer,
    permissions: ["customers.view", "pricing.view", "sales.view"],
  });
  expect(await info()).toHaveAttribute("aria-selected", "true");
  expect(screen.getAllByRole("tab")).toHaveLength(1);
  expect(screen.queryByRole("tab", { name: "Giá riêng" })).toBeNull();
  expect(request.mock.calls.map(([url]) => url)).toEqual([base]);
  expect(screen.getByText("Mã số thuế").nextElementSibling).toHaveTextContent("-");
  expect(screen.getAllByText("-").length).toBeGreaterThan(0);
  expect(screen.getByText(/chưa xác minh/i)).toBeVisible();
  expect(screen.queryByText("012345")).toBeNull();expect(screen.queryByText("Liên hệ")).toBeNull();
  expect(canAccessAdminPath(admin().session, path)).toBe(true);
  expect(canAccessAdminPath(admin().session, path, undefined, false)).toBe(false);
  expect(canAccessAdminPath(admin().session, path + "/unknown")).toBe(false);
  expect(canAccessAdminPath(admin().session, list + "/bad")).toBe(false);
});
test("real list links open profile and return to the same filter, page, row and scroll", async () => {
  const { router, last } = setup(list, full, true);
  const user = userEvent.setup();
  await screen.findByRole("link", { name: detail.code });
  await user.type(screen.getByLabelText("Từ khóa"), "001{Enter}");
  await user.click(await screen.findByRole("button", { name: "Trang sau" }));
  const link = await screen.findByRole("link", { name: detail.name });
  expect(link).toHaveAttribute("href", path);
  const region = screen.getByRole("region");
  region.scrollTop = 90;
  region.scrollLeft = 15;
  link.focus();
  await user.keyboard("{Enter}");
  await info();
  expect(router.state.location.href).toBe(path);
  await user.click(screen.getByRole("link", { name: "Danh sách khách hàng" }));
  expect(await screen.findByRole("row", { name: /Khách thử/ })).toHaveFocus();
  expect(screen.getByLabelText("Từ khóa")).toHaveValue("001");
  expect(last().searchParams.get("row")).toBe("50");
  expect(screen.getByRole("region").scrollTop).toBe(90);
  expect(screen.getByRole("region").scrollLeft).toBe(15);
});
test("invalid UUID never reaches HTTP", async () => {
  const { request } = setup(list + "/123");
  await screen.findByText(/Không tìm thấy khách/);
  expect(request).not.toHaveBeenCalled();
});
test("invalid tab defaults to info; arrows select only authorized tabs; prices are read-only", async () => {
  const { request, router } = setup(path + "?tab=constructor");
  const first = await info();
  expect(request).toHaveBeenCalledTimes(1);
  request.mockResolvedValueOnce(price);
  first.focus();
  await userEvent.setup().keyboard("{ArrowRight}");
  await screen.findByText("Giấy");
  expect(tab("Giá riêng")).toHaveFocus();
  expect(router.state.location.search).toEqual({ tab: "prices" });
  expect(screen.getByText(/không áp dụng cho phiếu mới/i)).toBeVisible();
  expect(screen.getAllByRole("link")).toHaveLength(1);
  await userEvent.setup().keyboard("{ArrowLeft}{ArrowLeft}");
  await screen.findByText("Chưa có lịch sử được lưu");
  expect(tab("Lịch sử thay đổi")).toHaveFocus();
});
test("orders use Vietnam month, include hidden void totals, paginate and reset on range change", async () => {
  const now = new Date("2026-01-31T17:01:00Z");
  vi.spyOn(Date, "now").mockReturnValue(+now);
  const { request, last } = setup();
  await info();
  request.mockResolvedValueOnce({
    items: [
      {
        code: "P01",
        occurredAt: "2026-01-31 17:00:00.000000",
        status: 2,
        visible: false,
        grandTotal: "1234.5678",
      },
    ],
    nextCursor: "abc+",
  });
  fireEvent.click(tab("Phiếu bán"));
  await screen.findByText("P01");
  expect(last().pathname).toBe(base + "/orders");
  expect(Object.fromEntries(last().searchParams)).toEqual({ from: "2026-02-01", to: "2026-02-28" });
  for (const text of ["Đã hủy", "Ẩn", /1\.234,5678/, /01\/02\/2026/])
    expect(screen.getByText(text)).toBeVisible();
  fireEvent.click(button("Tiếp theo"));
  await screen.findByRole("button", { name: "Đổi kỳ" });
  expect(last().searchParams.get("cursor")).toBe("abc+");
  request.mockResolvedValueOnce({ items: [], nextCursor: "abc+" });
  fireEvent.click(button("Trước"));
  await waitFor(() => expect(button("Tiếp theo")).toBeEnabled());
  expect(last().searchParams.has("cursor")).toBe(false);
  fireEvent.click(button("Tiếp theo"));
  await waitFor(() => expect(last().searchParams.get("cursor")).toBe("abc+"));
  fireEvent.change(screen.getByLabelText("Từ ngày"), { target: { value: "2026-01-01" } });
  fireEvent.click(button("Áp dụng"));
  await waitFor(() =>
    expect(Object.fromEntries(last().searchParams)).toEqual({
      from: "2026-01-01",
      to: "2026-02-28",
    }),
  );
});
test("history renders field changes, not internal properties; lost permissions purge cached records", async () => {
  const { admin, query, request } = setup();
  await info();
  request.mockResolvedValueOnce({
    items: [
      {
        createdAt: detail.updatedAt,
        actor: "Nhân viên",
        reason: "Sửa sai",
        action: "update",
        changes: [{ field: "phone", before: "090", after: "091" }],
        id: "private",
      },
    ],
    nextCursor: null,
  });
  fireEvent.click(tab("Lịch sử thay đổi"));
  expect((await screen.findByText("090")).parentElement).toHaveTextContent("090→091");
  expect(document.body.textContent).not.toContain("private");
  act(() => admin().applyProfile(viewer));
  expect(document.body.textContent).not.toContain("090");
  expect(await info()).toHaveAttribute("aria-selected", "true");
  expect(JSON.stringify(query.getQueriesData({}))).not.toContain("090");
  act(() => admin().applyProfile(profile));
  expect(screen.queryByText(detail.name)).toBeNull();
  expect(query.getQueriesData({ queryKey: ["bibi-admin", "erp", "customers"] })).toEqual([]);
});
test("logout aborts pending private tab and login cannot inherit late results", async () => {
  const { request, admin, query } = setup();
  await info();
  const slow = Promise.withResolvers<typeof price>();
  request.mockReturnValueOnce(slow.promise);
  fireEvent.click(tab("Giá riêng"));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  const signal = request.mock.calls[1][1]?.signal;
  await act(() => admin().logout());
  expect(signal?.aborted).toBe(true);
  await act(() => admin().login({ username: "next", password: "" }));
  await act(async () => slow.resolve(price));
  expect(await info()).toHaveAttribute("aria-selected", "true");
  expect(JSON.stringify(query.getQueriesData({}))).not.toContain("Giấy");
  expect(screen.queryByText("Giấy")).toBeNull();
});
test("offline and server errors stay local and retry without exposing internals", async () => {
  const { request } = setup();
  await info();
  onlineManager.setOnline(false);
  request
    .mockRejectedValueOnce(new Error("private"))
    .mockRejectedValueOnce(new AdminHttpError(503, "DOWN", "SQL private"));
  fireEvent.click(tab("Giá riêng"));
  await screen.findByText(/NETWORK_ERROR/);
  fireEvent.click(button("Thử lại"));
  await screen.findByText(/DOWN/);
  expect(document.body.textContent).not.toContain("private");
  const heading = screen.getByRole("heading", { name: detail.name });
  expect(heading).toBeVisible();
  expect(heading.nextElementSibling).toHaveTextContent("Đã ngừng");
  fireEvent.click(button("Thử lại"));
  await screen.findByText("Dùng giá mặc định của sản phẩm");
});
test.each([401, 403, 404])("detail %i blocks tabs and automatic retries", async (status) => {
  const { request } = setup(path + "?tab=orders");
  request.mockRejectedValueOnce(new AdminHttpError(status, "DENIED", "Từ chối"));
  await screen.findByRole("alert");
  expect(screen.queryByRole("tab")).toBeNull();
  act(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await act(async () => {});
  expect(request).toHaveBeenCalledTimes(1);
});

test("a background denial evicts the profile and tab, with no focus retry", async () => {
  const { request, query } = setup(path + "?tab=prices");
  request.mockResolvedValueOnce(detail).mockResolvedValueOnce(price);
  await screen.findByText("Giấy");
  request.mockRejectedValue(new AdminHttpError(403, "DENIED", "Từ chối"));
  await act(() => query.invalidateQueries({ queryKey: ["bibi-admin", "erp", "customers"] }));
  await screen.findByText("Không có quyền");
  expect(screen.queryByText(detail.name)).toBeNull();
  expect(screen.queryByText("Giấy")).toBeNull();
  expect(JSON.stringify(query.getQueriesData({}))).not.toMatch(/Khách thử|Giấy/);
  request.mockClear();
  act(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await act(async () => {});
  expect(request).not.toHaveBeenCalled();
});
test("a late detail cannot open a deleted profile after restore is revoked", async () => {
  const { request, admin, query } = setup();
  const slow = Promise.withResolvers<typeof detail>();
  request.mockReturnValueOnce(slow.promise);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  act(() => admin().applyProfile(viewer));
  await info();
  expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await act(async () => slow.resolve({ ...detail, state: "deleted", name: "Đã xóa riêng" }));
  expect(JSON.stringify(query.getQueriesData({}))).not.toContain("Đã xóa riêng");
  expect(document.body.textContent).not.toContain("Đã xóa riêng");
});
test("switching tabs aborts stale responses; server denial clears the profile", async () => {
  const { request } = setup();
  await info();
  const slow = Promise.withResolvers<typeof price>();
  request.mockReturnValueOnce(slow.promise);
  fireEvent.click(tab("Giá riêng"));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  fireEvent.click(tab("Lịch sử thay đổi"));
  await screen.findByText("Chưa có lịch sử được lưu");
  expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true);
  await act(async () => slow.resolve(price));
  expect(screen.queryByText("Giấy")).toBeNull();
  request.mockRejectedValueOnce(new AdminHttpError(404, "MISSING", "Không tìm thấy khách"));
  fireEvent.click(tab("Phiếu bán"));
  await screen.findByText("Không tìm thấy khách");
  expect(screen.queryByRole("tab")).toBeNull();
  expect(screen.queryByText(detail.name)).toBeNull();
});

test("prices preserve exact decimals and show barcode when the SKU code is missing", async () => {
  const { request } = setup(path + "?tab=prices");
  request.mockResolvedValueOnce(detail).mockResolvedValueOnce({
    items: [
      { ...price.items[0], code: null, barcode: "00017", unit: null, price: "99999999999999.1234" },
    ],
    nextCursor: null,
  });
  await screen.findByText(/00017/);
  expect(screen.getByText(/99\.999\.999\.999\.999,1234 ₫/)).toHaveTextContent("5.000 ₫");
  expect(request.mock.calls.map(([url]) => url)).toEqual([base, base + "/prices"]);
});

test.each([true, false])(
  "tab 403 hides cached profile until customer access is rechecked: %s",
  async (allowed) => {
    const { query, request, router } = setup(path + "?tab=prices");
    request.mockResolvedValueOnce(detail).mockResolvedValueOnce(price);
    await screen.findByText("Giấy");
    const pending = Promise.withResolvers<typeof detail>();
    request
      .mockRejectedValueOnce(new AdminHttpError(403, "FORBIDDEN", "Không có quyền"))
      .mockReturnValueOnce(pending.promise);
    await act(() => query.invalidateQueries({ predicate: (q) => q.queryKey.includes("prices") }));
    await waitFor(() =>
      expect(request.mock.calls.map(([p]) => p)).toEqual([
        base,
        base + "/prices",
        base + "/prices",
        base,
      ]),
    );
    expect(screen.queryByText("Giấy")).toBeNull();
    expect(screen.queryByText(detail.name)).toBeNull();
    expect(JSON.stringify(query.getQueriesData({}))).not.toMatch(/Giấy|Khách thử/);
    await act(async () => {
      if (allowed) pending.resolve({ ...detail, name: "Tên mới" });
      else pending.reject(new AdminHttpError(403, "FORBIDDEN", "Không có quyền"));
    });
    if (allowed) {
      expect(await info()).toHaveAttribute("aria-selected", "true");
      expect(screen.getByRole("heading", { name: "Tên mới" })).toBeVisible();
      expect(screen.queryByRole("tab", { name: "Giá riêng" })).toBeNull();
      expect(router.state.location.search).toEqual({});
    } else {
      await screen.findByText("Không có quyền");
      expect(screen.queryByRole("tab")).toBeNull();
      expect(JSON.stringify(query.getQueriesData({}))).not.toMatch(/Giấy|Khách thử/);
    }
    expect(request).toHaveBeenCalledTimes(4);
  },
);
test("stale order cursor retries from page one with the applied range", async () => {
  const { request, last } = setup();
  await info();
  fireEvent.click(tab("Phiếu bán"));
  await screen.findByRole("button", { name: "Đổi kỳ" });
  request.mockResolvedValueOnce({ ...empty, nextCursor: "stale" });
  fireEvent.change(screen.getByLabelText("Từ ngày"), { target: { value: "2020-01-01" } });
  fireEvent.change(screen.getByLabelText("Đến ngày"), { target: { value: "2020-01-31" } });
  fireEvent.click(button("Áp dụng"));
  await waitFor(() => expect(button("Tiếp theo")).toBeEnabled());
  request.mockRejectedValueOnce(new AdminHttpError(409, "ERP_READ_CHANGED", "Dữ liệu đã thay đổi"));
  fireEvent.click(button("Tiếp theo"));
  await screen.findByRole("alert");
  expect(last().searchParams.get("cursor")).toBe("stale");
  fireEvent.click(button("Thử lại"));
  await screen.findByRole("button", { name: "Đổi kỳ" });
  expect(Object.fromEntries(last().searchParams)).toEqual({ from: "2020-01-01", to: "2020-01-31" });
  expect(button("Trước")).toBeDisabled();
});
test.each([false, true])(
  "ERP shell gates availability failure in place and retries (offline=%s)",
  async (offline) => {
    onlineManager.setOnline(!offline);
    const { request, router } = setup(path, full, true);
    request.mockRejectedValueOnce(
      offline ? new Error("private") : new AdminHttpError(503, "UNAVAILABLE", "SQL private"),
    );
    await screen.findByText(offline ? /NETWORK_ERROR/ : /UNAVAILABLE/);
    expect(document.body.textContent).not.toContain("private");
    expect(router.state.location.pathname).toBe(path);
    expect(request.mock.calls.map(([p]) => p)).toEqual(["/api/erp/availability"]);
    fireEvent.click(button("Thử lại"));
    await info();
    expect(request.mock.calls.map(([p]) => p)).toEqual([
      "/api/erp/availability",
      "/api/erp/availability",
      base,
    ]);
  },
);
test.each([401, 403, 404])(
  "ERP shell gates availability %i with no automatic retry",
  async (status) => {
    const { request, router } = setup(path, full, true);
    request.mockRejectedValueOnce(new AdminHttpError(status, "DENIED", "private"));
    await screen.findByText(/Mã tra cứu: DENIED/);
    expect(router.state.location.pathname).toBe(path);
    expect(screen.queryByRole("button", { name: "Thử lại" })).toBeNull();
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await act(async () => {});
    expect(request).toHaveBeenCalledTimes(1);
  },
);
test("ready=false redirects away from ERP without reading customers", async () => {
  const { request, router } = setup(path, full, true);
  request.mockResolvedValueOnce({ ready: false });
  await waitFor(() => expect(router.state.location.pathname).toBe("/admin/settings/profile"));
  expect(request.mock.calls.some(([url]) => url.startsWith("/api/erp/customers"))).toBe(false);
  expect(screen.queryByRole("link", { name: "Kinh doanh (ERP)" })).toBeNull();
});
test("availability, list, detail and tab all disable replay", async () => {
  const { request } = setup(list, full, true);
  fireEvent.click(await screen.findByRole("link", { name: detail.name }));
  await info();
  fireEvent.click(tab("Lịch sử thay đổi"));
  await screen.findByText("Chưa có lịch sử được lưu");
  const calls = request.mock.calls.filter(([url]) => url.startsWith("/api/erp/"));
  expect(calls.map(([url]) => url.split("?")[0])).toEqual([
    "/api/erp/availability",
    "/api/erp/customers",
    base,
    base + "/history",
  ]);
  for (const [, input] of calls) expect(input?.retryOnUnauthorized).toBe(false);
});
