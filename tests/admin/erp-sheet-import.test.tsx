import { test, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { SheetImport } from "../../src/features/admin/erp/sheet-import";
const request = vi.fn(),
  onSuccess = vi.fn();
let excelLimits: (() => Promise<unknown>) | undefined;
const grants = ["sales.view", "sales.create", "sales.import"];
vi.mock("../../src/features/admin/services/context", () => ({
  useAdmin: () => ({
    session: { kind: "http", userId: "staff", principal: { permissions: grants } },
    http: { request, excelLimits },
  }),
}));
afterEach(() => {
  cleanup();
  excelLimits = undefined;
  sessionStorage.clear();
  vi.clearAllMocks();
});
function open() {
  const page = render(<SheetImport kind="sales" onSuccess={onSuccess} />);
  fireEvent.click(screen.getByText("Import Excel"));
  return page;
}
function upload() {
  fireEvent.change(screen.getByLabelText("Tệp Excel"), {
    target: { files: [new File(["abc"], "p.xlsx")] },
  });
  fireEvent.click(screen.getByText("Kiểm tra và xem trước"));
}
const preview = {
  headers: ["Mã nhóm phiếu"],
  rows: [{ row: 2, values: ["P1"] }],
  hash: "1".repeat(64),
  token: "token",
  count: 1,
  errors: [],
};
test("no Website or view/create-only grants", () => {
  grants.pop();
  try {
    render(<SheetImport kind="sales" onSuccess={onSuccess} />);
    expect(screen.queryByText("Import Excel")).toBeNull();
  } finally {
    grants.push("sales.import");
  }
});
test("invalid preview shows original row errors, offers download and blocks commit", async () => {
  request.mockResolvedValueOnce({
    ...preview,
    token: null,
    errors: [
      {
        sheet: "Phiếu mua hàng",
        row: 7,
        column: "Mã SKU",
        value: "=cmd()",
        message: "Không tìm thấy",
      },
    ],
  });
  open();
  upload();
  expect(await screen.findByText("Không tìm thấy")).toBeVisible();
  expect(screen.getByText("7")).toBeVisible();
  expect(screen.getByText("Tải danh sách lỗi")).toBeVisible();
  expect(screen.queryByText(/Xác nhận nhập/)).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
});
test("lost response reconciles by file after remount without a new write", async () => {
  request
    .mockResolvedValueOnce(preview)
    .mockRejectedValueOnce(new Error("private"))
    .mockResolvedValueOnce({ saved: { count: 1 } });
  const page = open();
  upload();
  expect(await screen.findByText("P1")).toBeVisible();
  fireEvent.click(screen.getByText(/Xác nhận nhập/));
  expect(await screen.findByRole("alert")).toHaveTextContent("Chưa rõ kết quả");
  expect(request.mock.calls[1][1].body).toEqual({ file: "YWJj", token: "token" });
  page.unmount();
  open();
  fireEvent.click(screen.getByText("Tra cứu kết quả"));
  expect(await screen.findByRole("status")).toHaveTextContent("1 phiếu nháp");
  expect(request.mock.calls[2][0]).toBe("/api/erp/sheet-import/sales/reconcile");
  expect(request.mock.calls[2][1].body).toEqual({ hash: preview.hash });
  expect(onSuccess).toHaveBeenCalledOnce();
});
test("unverified import counts never clear pending state, even after reload", async () => {
  request
    .mockResolvedValueOnce(preview)
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({ saved: { count: 2 } })
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({ saved: { count: 1 } });
  const page = open();
  upload();
  fireEvent.click(await screen.findByText(/Xác nhận nhập/));
  await screen.findByText("Tra cứu kết quả");
  page.unmount();
  open();
  for (let i = 0; i < 2; i++) {
    fireEvent.click(screen.getByText("Tra cứu kết quả"));
    await screen.findByText(/Không thể hoàn tất/);
    expect(onSuccess).not.toHaveBeenCalled();
  }
  fireEvent.click(screen.getByText("Tra cứu kết quả"));
  expect(await screen.findByRole("status")).toHaveTextContent("1 phiếu nháp");
});
test("prices count distinct errors by source row, reset on replacement and only confirm changed prices", async () => {
  const onPrices = vi.fn(() => true);
  const issue = { sheet: "Bảng giá", row: 7, column: "Mã SKU", value: "A", message: "Sai mã" };
  const draft = { item: { id: "1", defaultPrice: "100" }, price: "125" };
  const data = {
    headers: ["Mã SKU"],
    rows: [
      { row: 2, values: ["A"] },
      { row: 7, values: ["B"] },
    ],
    count: 2,
  };
  request
    .mockResolvedValueOnce({
      ...data,
      errors: [issue, { ...issue, column: "Giá", message: "Sai giá" }],
    })
    .mockResolvedValueOnce({ ...data, errors: [], drafts: [draft, { ...draft, price: "100" }] });
  grants.push("pricing.update", "pricing.view", "customers.view", "sales_items.view");
  try {
    render(<SheetImport kind="prices" onPrices={onPrices} />);
    fireEvent.click(screen.getByText("Import Excel"));
    upload();
    expect(await screen.findByText("2 dòng dữ liệu · 1 hợp lệ · 1 dòng lỗi")).toBeVisible();
    expect(screen.getByText("2 lỗi cần sửa")).toBeVisible();
    expect(screen.getByText("Tải danh sách lỗi")).toBeVisible();
    expect(screen.queryByText(/Xác nhận nhập/)).toBeNull();
    upload();
    const confirm = await screen.findByText("Xác nhận nhập 1 dòng giá");
    expect(screen.queryByText("Sai mã")).toBeNull();
    expect(onPrices).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    expect(onPrices).toHaveBeenCalledWith([draft]);
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    grants.splice(-4);
  }
});
test("reconciling a legacy import keeps the result until dismissal even after jobs are enabled", async () => {
  excelLimits = async () => ({ limits: { sales: 500 }, maxBytes: 20000000, partSize: 524288 });
  sessionStorage.setItem("erp-sheet:staff:sales", preview.hash + ":1");
  request.mockResolvedValueOnce({ saved: { count: 1 } }).mockResolvedValueOnce([]);
  open();
  fireEvent.click(screen.getByText("Tra cứu kết quả"));
  expect(await screen.findByRole("status")).toHaveTextContent("1 phiếu nháp");
  fireEvent.click(screen.getByRole("button", { name: "Đóng" }));
  fireEvent.click(screen.getByText("Import Excel"));
  expect(await screen.findByText(/20.000.000 byte/)).toBeVisible();
});
