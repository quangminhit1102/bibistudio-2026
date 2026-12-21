import { test, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { SheetImport } from "../../src/features/admin/erp/sheet-import";
const request = vi.fn(),
  onSuccess = vi.fn();
const grants = ["sales.view", "sales.create", "sales.import"];
vi.mock("../../src/features/admin/services/context", () => ({
  useAdmin: () => ({
    session: { kind: "http", userId: "staff", principal: { permissions: grants } },
    http: { request },
  }),
}));
afterEach(() => {
  cleanup();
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
