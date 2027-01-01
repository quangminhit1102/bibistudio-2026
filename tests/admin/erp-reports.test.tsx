import { afterEach, expect, test, vi } from "vitest";
import { render, cleanup, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Reports } from "@/features/admin/erp/reports/reports";
import { Reconciliation } from "@/features/admin/erp/reports/reconciliation";
import { AdminHttpError } from "@/lib/admin-http";
const request = vi.fn(),
  previewWorkbook = vi.fn(),
  permissions = ["reports.view"];
const session = { kind: "http", userId: "staff", principal: { permissions } };
vi.mock("@/features/admin/services/context", () => ({
  useAdmin: () => ({ session, http: { request, previewWorkbook } }),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  permissions.splice(1);
});
const months = Array(12).fill("0");
const report = {
  from: "2026-01-01",
  to: "2026-12-31",
  c: "7",
  d: "6",
  qty: "2",
  difference: "1",
  revision: "20",
  onlyQty: "2",
  onlyAmount: "6",
  monthlyC: months,
  monthlyD: months,
  monthlyQty: months,
  customers: [{ name: "Lan", amount: "7", months }],
  products: [
    {
      name: "Sổ",
      key: "00123",
      amount: "6",
      qty: "2",
      months,
      quantities: months,
      policy: "only",
      sku: null,
    },
  ],
  orders: [
    {
      code: "Đơn 1",
      day: "2026-02-01",
      customer: "Lan",
      version: "1",
      origin: "Excel",
      c: "7",
      d: "6",
      difference: "1",
      lines: [{ name: "Sổ", key: "00123", amount: "6", qty: "2", policy: "only" }],
    },
  ],
};
test("reports load from server, retry and drill down by raw key without local data", async () => {
  const user = userEvent.setup();
  request
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(report)
    .mockResolvedValue({ years: [2026], customers: [] });
  render(<Reports />);
  expect(await screen.findByRole("alert")).toHaveTextContent("kết nối");
  await user.click(screen.getByRole("button", { name: "Thử lại" }));
  await user.click(await screen.findByRole("button", { name: "Sản phẩm" }));
  expect(screen.getByText("00123")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Chênh lệch" }));
  await user.click(screen.getByRole("button", { name: "Đơn 1" }));
  expect(screen.getByRole("dialog")).toHaveTextContent("00123");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
});
test("receipt denial and source errors are actionable, never offer approval", async () => {
  const user = userEvent.setup();
  permissions.push("imports.reconcile", "imports.preview");
  request
    .mockResolvedValueOnce({
      revision: "2",
      rows: [
        {
          batchId: "private-id",
          state: 1,
          file: "abc",
          date: "2026",
          hash: "hash",
          revision: "1",
          source: "v1",
          mapping: "m1",
        },
      ],
    })
    .mockRejectedValueOnce(new AdminHttpError(409, "RECONCILIATION_STALE", "Đối soát đã thay đổi"));
  render(<Reconciliation />);
  await user.click(await screen.findByRole("button", { name: "Xác minh" }));
  expect(await screen.findByText(/Đối soát đã thay đổi/)).toBeVisible();
  expect(document.body).not.toHaveTextContent("private-id");
  previewWorkbook.mockResolvedValue({
    issues: [{ sheet: "SP", cell: "E4", message: "Giá mặc định phải dương" }],
  });
  await user.upload(
    screen.getByLabelText("Tệp Excel"),
    new File(["test"], "test.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }),
  );
  await user.click(screen.getByRole("button", { name: "So sánh" }));
  expect(await screen.findByText("SP!E4")).toBeVisible();
  expect(screen.queryByRole("button", { name: /duyệt|công bố/i })).toBeNull();
});
test("no import grant, no request", () => {
  render(<Reconciliation />);
  expect(request).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toBeVisible();
});

test("strict effects restart safely; empty year and changed period don't retain stale rows", async () => {
  const { StrictMode } = await import("react");
  const user = userEvent.setup();
  request.mockResolvedValue({
    ...report,
    orders: [],
    c: "0",
    d: "0",
    qty: "0",
    difference: "0",
    onlyQty: "0",
  });
  render(
    <StrictMode>
      <Reports />
    </StrictMode>,
  );
  expect(await screen.findByText(/Chưa có phiếu/)).toBeVisible();
  const year = screen.getByLabelText("Năm");
  await user.clear(year);
  await user.type(year, "2024");
  await user.click(screen.getByRole("button", { name: "Xem báo cáo" }));
  expect(request.mock.calls.map((c) => c[0])).toContain(
    "/api/erp/reports?from=2024-01-01&to=2024-12-31",
  );
});

test("verified historical receipt stays separate from live values", async () => {
  const user = userEvent.setup();
  permissions.push("imports.reconcile");
  request
    .mockResolvedValueOnce({
      revision: "10",
      rows: [
        {
          batchId: "private-id",
          state: 2,
          file: "abcdef",
          date: "2026",
          hash: "hash",
          revision: "1",
          publication: "8",
          source: "v1",
          mapping: "m1",
        },
      ],
    })
    .mockResolvedValueOnce({
      live: false,
      revision: "10",
      published: "8",
      year: "2026",
      exceptions: [{ sheet: "LS", row: 25, kind: 1, key: "0012", qty: "2", actual: "6" }],
      result: {
        ok: true,
        customerSubtotal: "7",
        productSubtotal: "6",
        discrepancy: "1",
        revenueQty: "2",
        stockSoldQty: "0",
        reportOnlyQty: "2",
        reportOnlyAmount: "6",
        comparisons: {
          customerMonths: [],
          products: [],
          stock: [{ key: "SP!B8:ending", expected: "0", actual: "0", source: "0" }],
        },
      },
    });
  render(<Reconciliation />);
  expect(screen.queryByLabelText("Tệp Excel")).toBeNull();
  await user.click(await screen.findByRole("button", { name: "Xác minh" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent("không xác nhận số liệu hiện tại");
  expect(dialog).toHaveTextContent("Công bố ở phiên 8");
  expect(dialog).toHaveTextContent("LS!25");
  expect(dialog).toHaveTextContent("0012");
  expect(dialog).toHaveTextContent("SP!B8 · Tồn cuối");
  await user.click(screen.getByRole("checkbox", { name: "Chỉ xem dòng chưa khớp" }));
  expect(dialog).not.toHaveTextContent("SP!B8 · Tồn cuối");
});

test("authenticated preview posts raw workbook instead of JSON; export rejects other content", async () => {
  const { createAdminHttp } = await import("@/lib/admin-http");
  const { json, grant, immediateLock } = await import("./helpers/http-client");
  const mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  let valid = false;
  const client = createAdminHttp({
    origin: "http://localhost",
    refreshLock: immediateLock,
    fetch: async (input, init) => {
      if (String(input).endsWith("/login")) return json(grant("first"));
      expect(init?.headers).toMatchObject({ Authorization: "Bearer first", "X-Bibi-Request": "1" });
      if (String(input).endsWith("preview?year=2026")) {
        expect(init?.method).toBe("POST");
        expect(init?.body).toBeInstanceOf(Blob);
        expect(init?.headers).toMatchObject({ "Content-Type": mime });
        return json({ issues: [] });
      }
      return new Response(new Uint8Array([1]), {
        headers: { "Content-Type": valid ? mime : "text/html" },
      });
    },
  });
  await client.login({ username: "user", password: "test" });
  const signal = new AbortController().signal;
  expect(await client.previewWorkbook("2026", new File(["test"], "a.xlsx"), signal)).toEqual({
    issues: [],
  });
  const query = new URLSearchParams({ revision: "2" });
  await expect(client.downloadReport(query, signal)).rejects.toMatchObject({
    code: "INVALID_RESPONSE",
  });
  valid = true;
  expect((await client.downloadReport(query, signal)).type).toBe(mime);
});

test("stock comparison labels missing sides and ambiguous keys without fabricating Excel cells", async () => {
  const user = userEvent.setup();
  permissions.push("imports.reconcile", "imports.preview", "stock.view");
  request.mockResolvedValueOnce({ revision: "1", rows: [] });
  previewWorkbook.mockResolvedValue({
    issues: [],
    excel: report,
    erp: report,
    differences: [],
    canStock: true,
    stockAvailable: true,
    stock: [
      { row: null, name: "Q", erp: "17", ending: null, status: "missing_excel" },
      { row: 4, name: "X", erp: null, ending: "0", status: "missing_erp" },
      { row: 5, name: "D", erp: null, ending: "0", status: "ambiguous_erp" },
      { row: 6, name: "R", erp: null, ending: "0", status: "ambiguous_excel" },
      { row: 7, name: "P", erp: "0", ending: "0", difference: "0", status: "matched" },
    ],
  });
  render(<Reconciliation />);
  await user.upload(screen.getByLabelText("Tệp Excel"), new File(["test"], "test.xlsx"));
  await user.click(screen.getByRole("button", { name: "So sánh" }));
  const grid = await screen.findByRole("table", { name: "Tồn cuối theo dòng" });
  for (const label of [
    "Thiếu bên Excel",
    "Thiếu bên ERP",
    "Trùng khóa ERP",
    "Trùng khóa Excel",
    "Khớp",
  ])
    expect(grid).toHaveTextContent(label);
  expect(grid).not.toHaveTextContent("Gnull");
  expect(grid).toHaveTextContent("17");
  await user.click(screen.getByRole("checkbox", { name: "Chỉ xem tồn chưa khớp" }));
  expect(screen.getByRole("table", { name: "Tồn cuối theo dòng" })).not.toHaveTextContent("Khớp");
});

test("Excel requires reports.export and genuine native-looking Excel keys remain intact", async () => {
  const user = userEvent.setup();
  const key = "native:11111111-2222-3333-4444-555555555555";
  request.mockImplementation(async (url) =>
    url.includes("/years?")
      ? { years: [2026], customers: [] }
      : { ...report, products: [{ ...report.products[0], key }] },
  );
  const first = render(<Reports />);
  await user.click(await screen.findByRole("button", { name: "Sản phẩm" }));
  expect(screen.queryByRole("button", { name: "Xuất Excel" })).toBeNull();
  expect(screen.getByText(key)).toBeVisible();
  first.unmount();
  permissions.push("reports.export");
  render(<Reports />);
  expect(await screen.findByRole("button", { name: "Xuất Excel" })).toBeVisible();
});

test("Website report columns sort exact totals and support page sizes", async () => {
  const user = userEvent.setup();
  request.mockResolvedValueOnce({
    ...report,
    customers: [
      { name: "A", amount: "100", months },
      { name: "B", amount: "9", months },
    ],
  });
  render(<Reports />);
  await user.click(await screen.findByRole("button", { name: "Khách hàng", pressed: false }));
  await user.click(await screen.findByRole("button", { name: "Tổng C" }));
  expect(
    within(screen.getByRole("table", { name: "Doanh thu khách hàng (C)" })).getAllByRole("row")[1],
  ).toHaveTextContent("B");
  await user.selectOptions(screen.getByLabelText("Số dòng mỗi trang"), "10");
  await user.click(screen.getByRole("button", { name: "Cột" }));
  expect(screen.getByRole("checkbox", { name: "Tổng C" })).toBeChecked();
});
test("annual report keeps namesakes separate and supports code filtering", async () => {
  const u = userEvent.setup();
  request.mockResolvedValueOnce(report).mockResolvedValueOnce({
    years: [2025, 2026],
    customers: [
      { name: "Same", id: "a", code: "KH01", amounts: ["0", "10"] },
      { name: "Same", id: "b", code: "KH02", amounts: ["20", "0"] },
    ],
  });
  render(<Reports />);
  await u.type(await screen.findByLabelText("Tìm khách nhiều năm"), "KH02");
  expect(screen.queryByText("Same · KH01")).toBeNull();
  expect(screen.getAllByText("Same · KH02").length).toBeGreaterThan(0);
});

test("dashboard shows the current year and active catalogue separately from period quantities", async () => {
  request
    .mockResolvedValueOnce({
      ...report,
      from: "2025-03-01",
      to: "2025-03-31",
      overview: { year: 2026, revenue: "950000", activeProducts: 32 },
    })
    .mockResolvedValueOnce({ years: [], customers: [] });
  render(<Reports />);
  const overview = await screen.findByLabelText("Tổng quan kinh doanh");
  expect(overview).toHaveTextContent(/Doanh thu năm 2026.*950\.000 ₫/);
  expect(overview).toHaveTextContent(/Tổng số sản phẩm32/);
  expect(overview).toHaveTextContent(/Số sản phẩm đã bán2/);
  expect(overview).toHaveTextContent(/Số phiếu đã bán1/);
  expect(screen.getByText(/Doanh thu trong kỳ/)).toHaveTextContent("7 ₫");
});
test("rankings page through all results, keep Top N when reversed and search independently", async () => {
  const user = userEvent.setup();
  request
    .mockResolvedValueOnce({
      ...report,
      customers: Array.from({ length: 23 }, (_, i) => ({
        name: "Đại lý " + i,
        code: "KH" + i,
        amount: String(100 - i),
        months,
      })),
      products: Array.from({ length: 21 }, (_, i) => ({
        ...report.products[0],
        name: "Sổ tay " + i,
        key: "SP" + i,
        qty: String(21 - i),
        amount: String(100 + i),
      })),
    })
    .mockResolvedValueOnce({ years: [], customers: [] });
  render(<Reports />);
  const buyers = within(await screen.findByRole("table", { name: "Doanh thu theo khách hàng" }));
  const products = within(screen.getByRole("table", { name: "Xếp hạng sản phẩm" }));
  const next = screen.getByLabelText("Trang sau khách hàng");
  expect(buyers.getAllByRole("row")).toHaveLength(9);
  await user.click(next);
  await user.click(next);
  expect(buyers.getByText("Mã KH22")).toBeVisible();
  expect(next).toBeDisabled();
  await user.type(screen.getByLabelText("Top khách hàng"), "13");
  await user.click(next);
  expect(buyers.getAllByRole("row")).toHaveLength(6);
  expect(next).toBeDisabled();
  await user.click(screen.getByLabelText(/Sắp xếp khách hàng.*tăng dần/));
  expect(buyers.getAllByRole("row")[1]).toHaveTextContent("Mã KH12");
  await user.click(screen.getByLabelText("Xem tất cả khách hàng"));
  expect(buyers.getAllByRole("row")[1]).toHaveTextContent("Mã KH22");
  const search = screen.getByLabelText("Tìm khách trong kỳ");
  await user.type(search, "dai ly 19");
  expect(buyers.getAllByRole("row")).toHaveLength(2);
  await user.clear(search);
  await user.type(search, "kh17");
  expect(buyers.getByText("Đại lý 17")).toBeVisible();
  await user.type(screen.getByLabelText("Top sản phẩm"), "2");
  expect(products.getAllByRole("row")[1]).toHaveTextContent("Mã SP0");
  await user.selectOptions(screen.getByLabelText("Xếp hạng theo"), "amount");
  expect(products.getAllByRole("row")[1]).toHaveTextContent("Mã SP20");
  await user.click(screen.getByLabelText(/Sắp xếp sản phẩm.*tăng dần/));
  expect(products.getAllByRole("row")[1]).toHaveTextContent("Mã SP19");
  await user.type(screen.getByLabelText("Lọc xếp hạng sản phẩm"), "sp99");
  expect(screen.getByText("Không có sản phẩm phù hợp.")).toBeVisible();
  expect(buyers.getByText("Đại lý 17")).toBeVisible();
  expect(request).toHaveBeenCalledTimes(2);
});

test("revenue ranking distinguishes eight decimal places and combines smaller values exactly", async () => {
  const user = userEvent.setup();
  request
    .mockResolvedValueOnce({
      ...report,
      customers: [
        { name: "A", amount: "123456789123456.00000001", months },
        { name: "B", amount: "123456789123456.00000002", months },
      ],
      products: ["9", "8", "7", "6", "5", "0.1", "0.2"].map((amount, i) => ({
        ...report.products[0],
        amount,
        key: "X" + i,
      })),
    })
    .mockResolvedValueOnce({ years: [], customers: [] });
  render(<Reports />);
  const buyers = within(await screen.findByRole("table", { name: "Doanh thu theo khách hàng" }));
  expect(buyers.getAllByRole("row")[1]).toHaveTextContent("B");
  const limit = screen.getByLabelText("Top khách hàng");
  await user.type(limit, "0");
  expect(limit).toHaveValue(null);
  expect(buyers.getAllByRole("row")).toHaveLength(3);
  expect(screen.getByText("0,3 ₫")).toBeVisible();
});
for (const [utc, y] of [
  ["16:59:59", 2026],
  ["17:00:00", 2027],
] as const)
  test("VN rollover " + utc, async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-31T" + utc + "Z"));
      request.mockImplementation(async (url: string) =>
        url.includes("/years?")
          ? { years: [y - 1, y], customers: [] }
          : {
              ...report,
              from: y + "-01-01",
              to: y + "-12-31",
              overview: { year: y, revenue: "950000", activeProducts: 32 },
            },
      );
      render(<Reports />);
      expect(await screen.findByLabelText("Tổng quan kinh doanh")).toHaveTextContent(
        "Doanh thu năm " + y,
      );
      await waitFor(() => {
        const urls = request.mock.calls.map((c) => c[0]);
        expect(urls).toContain("/api/erp/reports?from=" + y + "-01-01&to=" + y + "-12-31");
        expect(urls).toContain("/api/erp/reports/years?first=" + (y - 2) + "&last=" + y);
      });
    } finally {
      vi.useRealTimers();
    }
  });

test("category panels rank independently without a cross table", async () => {
  const user = userEvent.setup();
  const order = report.orders[0];
  request
    .mockResolvedValueOnce({
      ...report,
      orders: [
        {
          ...order,
          customerKind: "bookstore",
          lines: [{ ...order.lines[0], itemType: "Sổ tay", name: "Sổ A5" }],
        },
      ],
    })
    .mockResolvedValue({ years: [2026], customers: [] });
  render(<Reports />);
  await user.click(await screen.findByText("Doanh thu theo loại trong kỳ"));
  expect(screen.queryByText("Loại sản phẩm × Loại khách hàng")).toBeNull();
  const buyers = within(screen.getByRole("region", { name: "Loại khách hàng" }));
  const items = within(screen.getByRole("region", { name: "Loại sản phẩm" }));
  await user.click(items.getByRole("button", { name: "Số lượng bán" }));
  expect(buyers.getByRole("button", { name: "Doanh thu" })).toHaveAttribute("aria-pressed", "true");
  await user.click(buyers.getByRole("button", { name: "Số phiếu" }));
  expect(items.getByRole("button", { name: "Số lượng bán" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(buyers.getByRole("table", { name: "Chi tiết Nhà sách" })).toHaveTextContent("Lan");
  expect(items.getByRole("table", { name: "Chi tiết Sổ tay" })).toHaveTextContent("Sổ A5");
});
