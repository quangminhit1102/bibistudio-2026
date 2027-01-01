import { afterEach, expect, test, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  focusManager,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { CustomerList } from "@/features/admin/erp/customers/List";
import { AdminProvider, useAdmin } from "@/features/admin/services/context";
import { createHttpAuthService } from "@/features/admin/accounts/auth/http-service";
import { AdminHttpError, createAdminHttp } from "@/lib/admin-http";
import { profile } from "./helpers/http-client";

const viewer = { ...profile, permissions: ["customers.view"] };
const privileged = { ...viewer, permissions: [...viewer.permissions, "customers.restore"] };
const customer = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Khách thử",
  code: "001",
  phone: "0123456",
  email: null,
  address: "Địa chỉ thử",
  representative: null,
  vat: 1,
  vatRate: 10,
  revision: 1,
  source: "excel_import",
  active: 1,
  deleted: null,
  state: "active",
} as const;
const page = { customers: [customer], moreCustomers: false };
const empty = { customers: [], moreCustomers: false };
const deleted = {
  customers: [
    { ...customer, name: "Khách cũ", state: "deleted", active: 0, deleted: "2026-01-01" },
  ],
  moreCustomers: false,
};

function deferredPage() {
  let resolve!: (result: typeof deleted) => void;
  const promise = new Promise<typeof deleted>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function setup(account = privileged) {
  localStorage.clear();
  const client = createAdminHttp({ origin: "http://localhost" });
  vi.spyOn(client, "restore").mockResolvedValue(account);
  vi.spyOn(client, "login").mockResolvedValue({ ...viewer, id: "next" });
  vi.spyOn(client, "logout").mockResolvedValue(undefined);
  const request = vi.spyOn(client, "request").mockResolvedValue(page);
  const query = new QueryClient();
  let admin!: ReturnType<typeof useAdmin>;
  function Screen({ list }: { list: boolean }) {
    admin = useAdmin();
    return list && admin.session ? <CustomerList /> : null;
  }
  const tree = (list: boolean) => (
    <QueryClientProvider client={query}>
      <AdminProvider authFactory={() => createHttpAuthService({ client })}>
        <Screen list={list} />
      </AdminProvider>
    </QueryClientProvider>
  );
  const view = render(tree(true));
  return {
    request,
    query,
    admin: () => admin,
    show: (list: boolean) => view.rerender(tree(list)),
    last: () => new URL(request.mock.calls.at(-1)![0], "http://localhost"),
  };
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("old results cannot survive logout or a filter change", async () => {
  const { request, query, admin, last } = setup();
  await screen.findByText(customer.name);
  request.mockClear();
  const slow = deferredPage();
  request.mockReturnValueOnce(slow.promise);
  vi.useFakeTimers();
  const search = screen.getByLabelText("Từ khóa");
  expect(search).toHaveAttribute("maxlength", "100");
  fireEvent.change(search, { target: { value: "  Đào  " } });
  expect(screen.queryByText(customer.name)).toBeNull();
  act(() => vi.advanceTimersByTime(299));
  expect(request).toHaveBeenCalledTimes(0);
  act(() => vi.advanceTimersByTime(1));
  expect(request).toHaveBeenCalledTimes(1);
  expect(last().pathname).toBe("/api/erp/customers");
  expect(Object.fromEntries(last().searchParams)).toEqual({
    q: "Đào",
    row: "0",
    vat: "all",
    status: "active",
  });
  expect(window.location.search).toBe("");
  vi.useRealTimers();
  fireEvent.change(screen.getByLabelText("Lọc VAT"), { target: { value: "yes" } });
  expect(last().searchParams.get("vat")).toBe("yes");
  expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await act(async () => slow.resolve(deleted));
  await screen.findByText(customer.name);
  expect(screen.queryByText("Khách cũ")).toBeNull();
  const former = deferredPage();
  request.mockReturnValueOnce(former.promise);
  fireEvent.change(screen.getByLabelText("Trạng thái"), { target: { value: "inactive" } });
  expect(last().searchParams.get("status")).toBe("inactive");
  await act(() => admin().logout());
  expect(query.getQueryCache().getAll()).toHaveLength(0);
  await act(() => admin().login({ username: "next", password: "" }));
  await screen.findByText(customer.name);
  await act(async () => former.resolve(deleted));
  expect(screen.queryByText("Khách cũ")).toBeNull();
  expect(screen.getByLabelText("Từ khóa")).toHaveValue("");
  expect(screen.queryByRole("option", { name: "Đã xóa" })).toBeNull();
  expect(
    JSON.stringify(
      query
        .getQueryCache()
        .getAll()
        .map((q) => [q.queryKey, q.state.data]),
    ),
  ).not.toMatch(/Đào|Khách cũ/);
});

test("revoking restore or view with unchanged revision discards private results", async () => {
  const { request, admin, query } = setup();
  await screen.findByText(customer.name);
  request.mockResolvedValueOnce(deleted);
  fireEvent.change(screen.getByLabelText("Trạng thái"), { target: { value: "all" } });
  await screen.findByText("Khách cũ");
  act(() => {
    admin().applyProfile(viewer);
  });
  expect(screen.queryByText("Khách cũ")).toBeNull();
  expect(screen.getByLabelText("Trạng thái")).toHaveValue("active");
  await screen.findByText(customer.name);
  expect(JSON.stringify(query.getQueriesData({}))).not.toContain("Khách cũ");
  act(() => {
    admin().applyProfile(profile);
  });
  expect(screen.queryByText(customer.name)).toBeNull();
  expect(request).toHaveBeenCalledTimes(3);
});

test("Enter searches immediately; back restores filters, page, keyboard focus and scroll", async () => {
  const { request, last, show, admin } = setup();
  const scrollTo = vi.fn();
  vi.stubGlobal("scrollTo", scrollTo);
  const user = userEvent.setup();
  await screen.findByText(customer.name);
  request.mockResolvedValueOnce({ ...page, moreCustomers: true });
  await user.click(screen.getByRole("button", { name: "Bộ lọc" }));
  await user.type(screen.getByLabelText("Từ khóa"), "001{Enter}");
  expect(last().searchParams.get("q")).toBe("001");
  await user.click(await screen.findByRole("button", { name: "Trang sau" }));
  expect(last().searchParams.get("row")).toBe("50");
  const row = await screen.findByRole("row", { name: /Khách thử/ });
  screen.getByRole("button", { name: "Tìm kiếm" }).focus();
  for (let step = 0; step < 20 && document.activeElement !== row; step++) await user.tab();
  expect(row).toHaveFocus();
  const scroll = screen.getByRole("region", { name: "Danh sách khách hàng" });
  vi.stubGlobal("scrollY", 360);
  scroll.scrollTop = 170;
  scroll.scrollLeft = 14;
  fireEvent.scroll(scroll);
  show(false);
  vi.stubGlobal("scrollY", 0);
  show(true);
  const firstRowAfterBack = await screen.findByRole("row", { name: /Khách thử/ });
  expect(firstRowAfterBack).toHaveFocus();
  expect(screen.getByRole("button", { name: "Bộ lọc" })).toHaveAttribute("aria-expanded", "true");
  expect(scrollTo).toHaveBeenCalledWith(0, 360);
  expect(screen.getByRole("region", { name: "Danh sách khách hàng" }).scrollLeft).toBe(14);
  expect(screen.getByRole("region", { name: "Danh sách khách hàng" }).scrollTop).toBe(170);
  expect(screen.getByLabelText("Từ khóa")).toHaveValue("001");
  expect(last().searchParams.get("row")).toBe("50");
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.queryByText("Thêm khách hàng")).toBeNull();
  fireEvent.change(screen.getByLabelText("Lọc VAT"), { target: { value: "no" } });
  expect(last().searchParams.get("row")).toBe("0");
  await screen.findByText(customer.name);
  await act(() => admin().logout());
  scrollTo.mockClear();
  await act(() => admin().login({ username: "next", password: "" }));
  await screen.findByText(customer.name);
  expect(screen.getByRole("button", { name: "Bộ lọc" })).toHaveAttribute("aria-expanded", "false");
  expect(scrollTo).not.toHaveBeenCalled();
  expect(screen.getByRole("region", { name: "Danh sách khách hàng" }).scrollTop).toBe(0);
  expect(screen.getByRole("row", { name: /Khách thử/ })).not.toHaveFocus();
});

test("empty last page steps back; retry and reset distinguish empty states", async () => {
  const { request, last } = setup();
  request
    .mockResolvedValueOnce({ ...page, moreCustomers: true })
    .mockResolvedValueOnce(empty)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue(empty);
  fireEvent.click(await screen.findByLabelText("Trang sau"));
  await screen.findByRole("alert");
  expect(last().searchParams.get("row")).toBe("0");
  fireEvent.click(screen.getByText("Thử lại"));
  await screen.findByText("Chưa có khách hàng");
  fireEvent.change(screen.getByLabelText("Trạng thái"), { target: { value: "inactive" } });
  await screen.findByText("Không tìm thấy khách phù hợp");
  fireEvent.click(screen.getByText("Xóa bộ lọc"));
  await screen.findByText("Chưa có khách hàng");
  expect(last().searchParams.get("status")).toBe("active");
});

test("mobile filters expand on demand and each card keeps code, contact, VAT and state", async () => {
  const { request } = setup();
  request.mockResolvedValueOnce({
    customers: [
      customer,
      {
        ...customer,
        id: "2",
        name: "Khách khác",
        vatRate: 8,
        state: "inactive",
        source: "erp_native",
      },
    ],
    moreCustomers: false,
  });
  const toggle = await screen.findByRole("button", { name: "Bộ lọc" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  const cards = await screen.findAllByRole("row", { name: /Khách thử|Khách khác/ });
  expect(cards).toHaveLength(2);
  for (const text of ["001", "0123456", "Có (10%)", "Đang hoạt động"])
    expect(cards[0]).toHaveTextContent(text);
  expect(cards[1]).toHaveTextContent("Có (8%)");
  expect(cards[1]).toHaveTextContent("Đã ngừng");
  expect(cards[1]).not.toHaveTextContent("ERP");
  expect(cards[0]).not.toHaveTextContent("Excel");
});

test("detail keys are scoped", async () => {
  const { customerKeys } = await import("@/features/admin/erp/customers/api");
  expect(customerKeys("one", customer.id)).toEqual([...customerKeys("one"), "detail", customer.id]);
  expect(customerKeys("one")).not.toEqual(customerKeys("two"));
});

test("back retains even an empty filtered result, reset clears it", async () => {
  const { request, show } = setup();
  await screen.findByText(customer.name);
  request.mockResolvedValue(empty);
  fireEvent.change(screen.getByLabelText("Trạng thái"), { target: { value: "inactive" } });
  await screen.findByText("Không tìm thấy khách phù hợp");
  show(false);
  show(true);
  expect(screen.getByLabelText("Trạng thái")).toHaveValue("inactive");
  fireEvent.click(screen.getByText("Đặt lại"));
  await screen.findByText("Chưa có khách hàng");
});

test("pending deleted results cannot cross a restore revocation", async () => {
  const { request, admin, query } = setup();
  await screen.findByText(customer.name);
  const slow = deferredPage();
  request.mockReturnValueOnce(slow.promise);
  fireEvent.change(screen.getByLabelText("Trạng thái"), { target: { value: "inactive" } });
  act(() => {
    admin().applyProfile(viewer);
  });
  expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true);
  await screen.findByText(customer.name);
  await act(async () => slow.resolve(deleted));
  expect(screen.queryByText("Khách cũ")).toBeNull();
  expect(JSON.stringify(query.getQueriesData({}))).not.toContain("Khách cũ");
});

test.each([401, 403, 404])(
  "reversing a draft does not retry %i but a new filter can fetch",
  async (status) => {
    const { request, last } = setup();
    request.mockRejectedValueOnce(new AdminHttpError(status, "DENIED", "Không có quyền"));
    await screen.findByRole("alert");
    const search = screen.getByLabelText("Từ khóa");
    fireEvent.change(search, { target: { value: "a" } });
    fireEvent.change(search, { target: { value: "" } });
    expect(request).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert")).toHaveTextContent("DENIED");
    fireEvent.change(screen.getByLabelText("Lọc VAT"), { target: { value: "yes" } });
    await screen.findByText(customer.name);
    expect(request).toHaveBeenCalledTimes(2);
    expect(last().searchParams.get("vat")).toBe("yes");
  },
);

test.each(["focus", "reconnect"])(
  "%s does not retry 403 but resumes after manual recovery",
  async (trigger) => {
    const { request } = setup();
    request.mockRejectedValueOnce(new AdminHttpError(403, "FORBIDDEN", "Không có quyền"));
    const refresh = () =>
      act(async () => {
        if (trigger === "focus") {
          focusManager.setFocused(false);
          focusManager.setFocused(true);
        } else {
          onlineManager.setOnline(false);
          onlineManager.setOnline(true);
        }
      });
    try {
      await screen.findByRole("alert");
      const search = screen.getByLabelText("Từ khóa");
      fireEvent.change(search, { target: { value: "a" } });
      fireEvent.change(search, { target: { value: "" } });
      await refresh();
      expect(request).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByText("Thử lại"));
      await screen.findByText(customer.name);
      expect(request).toHaveBeenCalledTimes(2);
      await refresh();
      expect(request).toHaveBeenCalledTimes(3);
    } finally {
      focusManager.setFocused(undefined);
      onlineManager.setOnline(true);
    }
  },
);

test("server error exposes only a safe lookup code, not details or SQL", async () => {
  const { request } = setup();
  request
    .mockRejectedValueOnce(
      new AdminHttpError(503, "SERVICE_UNAVAILABLE", "Lỗi dịch vụ", { reason: "private" }),
    )
    .mockRejectedValueOnce(new AdminHttpError(500, "bad code private", "SELECT private"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Mã tra cứu: SERVICE_UNAVAILABLE");
  expect(screen.getByRole("alert")).not.toHaveTextContent("private");
  fireEvent.click(screen.getByText("Thử lại"));
  await screen.findByText(/Mã tra cứu: HTTP_500/);
  expect(screen.getByRole("alert")).not.toHaveTextContent(/private|SELECT/);
});

test("offline filter change attempts once and reconnect fetches only the new filter", async () => {
  const { request, last } = setup();
  await screen.findByText(customer.name);
  request.mockClear();
  request.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce(empty);
  onlineManager.setOnline(false);
  try {
    fireEvent.change(screen.getByLabelText("Lọc VAT"), { target: { value: "yes" } });
    expect(screen.queryByText(customer.name)).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("alert")).toHaveTextContent("Mã tra cứu: NETWORK_ERROR");
    expect(screen.queryByLabelText("Đang tải")).toBeNull();
    expect(screen.getByRole("button", { name: "Thử lại" })).toBeEnabled();
    expect(request).toHaveBeenCalledTimes(1);
    await act(async () => onlineManager.setOnline(true));
    await screen.findByText("Không tìm thấy khách phù hợp");
    expect(last().searchParams.get("vat")).toBe("yes");
    expect(request).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(customer.name)).toBeNull();
  } finally {
    onlineManager.setOnline(true);
  }
});

test("network exception uses localized copy and stable code; manual retry recovers", async () => {
  const { request } = setup();
  request.mockRejectedValueOnce(new TypeError("Failed to fetch /private"));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Không thể kết nối máy chủ. Mã tra cứu: NETWORK_ERROR");
  expect(alert).not.toHaveTextContent(/Failed to fetch|private/);
  fireEvent.click(screen.getByRole("button", { name: "Thử lại" }));
  await screen.findByText(customer.name);
  expect(request).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("one customer table without source labels supports sorting and column selection", async () => {
  const { last } = setup();
  await screen.findByText(customer.name);
  expect(screen.queryByLabelText("Nguồn")).toBeNull();
  expect(screen.queryByText("Excel đã nhập")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Cột" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Điện thoại" }));
  expect(screen.queryByText(customer.phone)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Tên khách hàng" }));
  expect(last().searchParams.get("sort")).toBe("name");
  await screen.findByText(customer.name);
  fireEvent.change(screen.getByLabelText("Số dòng mỗi trang"), { target: { value: "10" } });
  expect(last().searchParams.get("limit")).toBe("10");
});

test("a scoped delete permission cannot expose legacy delete on inactive customers", async () => {
  const { request } = setup({ ...viewer, permissions: ["customers.view", "customers.delete"] });
  request.mockResolvedValue({
    customers: [{ ...customer, active: 0, state: "inactive" }],
    moreCustomers: false,
  });
  await screen.findByText(customer.name);
  expect(screen.queryByLabelText("Chọn trang hiện tại")).toBeNull();
  expect(screen.queryByRole("button", { name: "Thao tác 001" })).toBeNull();
});
