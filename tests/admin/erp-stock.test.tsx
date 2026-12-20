import { test, vi, expect, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Stock, Receipts } from "@/features/admin/erp/inventory";
import { band } from "@/features/admin/erp/inventory/model";
import { workspaceNavigation, canAccessAdminPath } from "@/features/admin/shell/navigation";
import { AdminHttpError } from "@/lib/admin-http";
const request = vi.fn(),
  guard = vi.fn(() => ({ status: "idle" }));
const grants = ["stock.view"];
const session = {
  kind: "http" as const,
  userId: "employee",
  principal: { permissions: grants, fullAccess: false },
};
vi.mock("@/features/admin/services/context", () => ({
  useAdmin: () => ({ session, http: { request } }),
}));
vi.mock("@/features/admin/shared/forms/unsaved-guard", () => ({
  useUnsavedChanges: (d: boolean) => guard(d),
}));
afterEach(() => {
  cleanup();
  request.mockReset();
  grants.splice(1);
  vi.restoreAllMocks();
});
const sku = {
  id: "private-sku",
  name: "Sổ tay",
  barcode: "ST1",
  unit: "Quyển",
  active: true,
  onHand: "20.5",
  received: "21",
  sold: "0.5",
  adjusted: "0",
  aliases: ["A1"],
};
const doc = {
  id: "private-document",
  kind: "receipt",
  code: "PNK-01",
  revision: 1,
  currentRevision: 1,
  day: "2026-12-20",
  status: "draft",
  lines: [{ ...sku, itemId: sku.id, qty: "0.5" }],
  notes: "",
  reason: "Lập mới",
};
const root = "/api/erp/stock";
function mount(C = Receipts) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <C />
    </QueryClientProvider>,
  );
}
const button = (name: string) => screen.findByRole("button", { name });
test("stock-only menu, decimal thresholds and read-only", async () => {
  expect(["-1", "0", "0.5", "20", "20.5", "100", "100.1"].map(band)).toEqual([
    "empty",
    "empty",
    "low",
    "low",
    "medium",
    "medium",
    "high",
  ]);
  expect(
    workspaceNavigation(session, "/admin/erp/stock").groups.flatMap((g) =>
      g.items.map((i) => i.path),
    ),
  ).toEqual(["/admin/erp/receipts", "/admin/erp/stock"]);
  expect(canAccessAdminPath(session, "/admin/erp/stock", undefined, false)).toBe(false);
  request.mockResolvedValue({ rows: [sku] });
  mount(Stock);
  expect(await screen.findByText("20,5")).toBeVisible();
  expect(screen.queryByText("Điều chỉnh")).toBeNull();
  expect(document.body).not.toHaveTextContent("private-sku");
});
test("keyboard receipt entry, validation and same-key recovery even after reauthentication with a fresh cache", async () => {
  grants.push("stock.receive");
  const user = userEvent.setup(),
    attempts: unknown[] = [];
  request.mockImplementation(async (path, opts) => {
    expect(opts.retryOnUnauthorized).toBe(false);
    if (opts.body) {
      attempts.push(opts.body);
      if (attempts.length === 1) throw new Error("network");
      if (attempts.length === 2) throw new AdminHttpError(401, "UNAUTHENTICATED", "expired");
      return { id: doc.id, revision: 1 };
    }
    if (path.startsWith(root + "?")) return { rows: [sku] };
    if (path.startsWith(root + "-receipts/")) return doc;
    return { rows: [] };
  });
  mount();
  await user.click(await button("Lập phiếu nhập"));
  const picker = screen.getByLabelText("Tìm SKU");
  await user.type(picker, "ST1");
  await button("Thêm Sổ tay · ST1");
  await user.keyboard("{Enter}");
  const qty = screen.getByLabelText("Số lượng dòng 1");
  await waitFor(() => expect(qty).toHaveFocus());
  await user.clear(qty);
  await user.type(qty, "0");
  await user.click(await button("Xem lại"));
  expect(qty).toHaveAttribute("aria-invalid", "true");
  await user.clear(qty);
  await user.type(qty, "0,5");
  await user.type(screen.getByLabelText("Lý do"), "Nhập mới");
  expect(guard).toHaveBeenLastCalledWith(true);
  await user.click(await button("Xem lại"));
  await user.click(await button("Lưu nháp"));
  await user.click(await button("Thử lại cùng yêu cầu"));
  await screen.findByText(/Đăng nhập lại/i);
  cleanup();
  mount();
  await user.click(await button("Thử lại cùng yêu cầu"));
  await screen.findByText(/Đã lưu/);
  expect(attempts).toHaveLength(3);
  expect(attempts[0]).toMatchObject({ lines: [{ itemId: sku.id, qty: "0.5" }] });
  expect(attempts[2]).toEqual(attempts[0]);
});
test("filter survives drill-down; changing direction clears reason, conflict refreshes the right SKU, override requires fresh consent", async () => {
  grants.push("stock.adjust", "stock.override");
  const user = userEvent.setup(),
    attempts: unknown[] = [];
  request.mockImplementation(async (path, opts) => {
    if (opts.body) {
      attempts.push(opts.body);
      if (attempts.length === 1)
        throw new AdminHttpError(409, "STOCK_CONFLICT", "Thiếu tồn", {
          ...sku,
          itemId: sku.id,
          before: "0.5",
          after: "-0.5",
        });
      return { id: doc.id, revision: 1 };
    }
    if (path.startsWith(root + "-adjustments/"))
      return { ...doc, kind: "adjustment", direction: -1, status: "confirmed" };
    if (path.startsWith(root + "-movements")) return { rows: [] };
    return { rows: [sku] };
  });
  mount(Stock);
  await user.type(screen.getByLabelText("Tìm sản phẩm"), "ST1");
  await user.click(await button("Sổ kho"));
  await user.click(await button("Về tồn kho"));
  expect(screen.getByLabelText("Tìm sản phẩm")).toHaveValue("ST1");
  await user.click(await button("Điều chỉnh"));
  await user.type(screen.getByLabelText("Lý do"), "Tăng");
  await user.selectOptions(screen.getByLabelText("Loại điều chỉnh"), "-1");
  expect(screen.getByLabelText("Lý do")).toHaveValue("");
  await user.type(screen.getByLabelText("Lý do"), "Kiểm kê");
  await user.type(screen.getByLabelText("Số lượng dòng 1"), "1");
  await user.click(await button("Xem lại"));
  await user.click(await button("Ghi điều chỉnh"));
  expect(await screen.findByRole("alert")).toHaveTextContent("ST1 · Tồn 0,5 → -0,5");
  await user.click(await button("Xem lại"));
  expect(await button("Ghi điều chỉnh")).toBeDisabled();
  await user.click(screen.getByRole("checkbox"));
  await user.click(await button("Quay lại sửa"));
  await user.click(await button("Xem lại"));
  expect(await button("Ghi điều chỉnh")).toBeDisabled();
  await user.click(screen.getByRole("checkbox"));
  await user.click(await button("Ghi điều chỉnh"));
  await screen.findByText(/Đã lưu/);
  expect(attempts).toMatchObject([
    { delta: "-1", allowNegative: false },
    { delta: "-1", allowNegative: true },
  ]);
});
test("opening another action discards its predecessor's reason only on explicit discard", async () => {
  grants.push("stock.confirm", "stock.void");
  const user = userEvent.setup();
  request.mockImplementation(async (path) => (path.includes("receipts/") ? doc : { rows: [doc] }));
  mount();
  await user.click(await button("Xem phiếu"));
  await user.click(await button("Xác nhận nhập"));
  await user.type(screen.getByLabelText("Lý do"), "Đã nhận");
  await user.click(await button("Đóng"));
  await user.click(await button("Ở lại"));
  expect(screen.getByLabelText("Lý do")).toHaveValue("Đã nhận");
  await user.click(await button("Đóng"));
  await user.click(await button("Bỏ thay đổi"));
  await user.click(await button("Hủy phiếu"));
  expect(screen.getByLabelText("Lý do")).toHaveValue("");
});
