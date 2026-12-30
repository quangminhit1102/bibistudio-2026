import { test, vi, expect, afterEach } from "vitest";
import { fireEvent, render, screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Stock, Receipts } from "@/features/admin/erp/inventory";
import { band } from "@/features/admin/erp/inventory/model";
import { workspaceNavigation, canAccessAdminPath } from "@/features/admin/shell/navigation";
import { AdminHttpError } from "@/lib/admin-http";
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  Link: ({ to, ...props }: { to: string }) => <a href={to} {...props} />,
}));
const request = vi.fn(),
  guard = vi.fn(() => ({ status: "idle" }));
const grants = ["stock.view"];
const session = {
  kind: "http" as const,
  userId: "employee",
  principal: { revision: 1, permissions: grants, fullAccess: false },
};
vi.mock("@/features/admin/services/context", () => ({
  useAdmin: () => ({ session, http: { request } }),
}));
vi.mock("@/features/admin/shared/forms/unsaved-guard", () => ({
  useUnsavedChanges: (d: boolean) => guard(d),
}));
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  session.userId = "employee";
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
  ).toEqual(["/admin/erp/stock"]);
  expect(canAccessAdminPath(session, "/admin/erp/stock", undefined, false)).toBe(false);
  request.mockResolvedValue({ rows: [sku] });
  mount(Stock);
  expect(await screen.findByText("20,5")).toBeVisible();
  expect(screen.queryByText("Điều chỉnh")).toBeNull();
  expect(document.body).not.toHaveTextContent("private-sku");
});
test("keyboard receipt entry, validation and same-key recovery even after reauthentication with a fresh cache", async () => {
  grants.push("stock.receive", "stock.confirm");
  const user = userEvent.setup(),
    attempts: { key: string; expectedNegatives?: unknown }[] = [];
  request.mockImplementation(async (path, opts) => {
    expect(opts.retryOnUnauthorized).toBe(false);
    if (opts.body) {
      attempts.push(opts.body);
      if (attempts.length === 1) throw new Error("network");
      if (attempts.length === 2) throw new AdminHttpError(401, "UNAUTHENTICATED", "expired");
      return { id: doc.id, revision: 1 };
    }
    if (path.includes("/operations/"))
      throw new AdminHttpError(404, "STOCK_OPERATION_NOT_FOUND", "Chưa thấy");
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
  await user.click(await button("Nhập kho"));
  expect(qty).toHaveAttribute("aria-invalid", "true");
  await user.clear(qty);
  await user.type(qty, "0,5");
  expect(screen.getByLabelText("Lý do")).toHaveValue("Nhập kho 1 mã sản phẩm");
  expect(guard).toHaveBeenLastCalledWith(true);
  await user.click(await button("Nhập kho"));
  expect(attempts[0]).toMatchObject({ confirmNow: true, reason: "Nhập kho 1 mã sản phẩm" });
  expect(Object.values(sessionStorage)).toEqual([attempts[0].key]);
  expect(screen.queryByText("Thử lại cùng yêu cầu")).toBeNull();
  await user.click(await button("Tra cứu kết quả"));
  await user.click(await button("Thử lại cùng yêu cầu"));
  await screen.findByText(/Đăng nhập lại/i);
  cleanup();
  mount();
  expect(screen.queryByText("Thử lại cùng yêu cầu")).toBeNull();
  await user.click(await button("Tra cứu kết quả"));
  await user.click(await button("Thử lại cùng yêu cầu"));
  await screen.findByText(/Đã lưu/);
  expect(sessionStorage.length).toBe(0);
  expect(attempts).toHaveLength(3);
  expect(attempts[0]).toMatchObject({ lines: [{ itemId: sku.id, qty: "0.5" }] });
  expect(attempts[2]).toEqual(attempts[0]);
});
test("filter survives drill-down; changing direction clears reason, conflict refreshes the right SKU, an override grant cannot bypass insufficient stock", async () => {
  grants.push("stock.adjust", "stock.override");
  const user = userEvent.setup(),
    attempts: { key: string; expectedNegatives?: unknown }[] = [];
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
  await user.click(await screen.findByRole("button", { name: /^Thao tác / }));
  await user.click(await screen.findByRole("menuitem", { name: "Sổ kho" }));
  await user.click(await button("Về tồn kho"));
  expect(screen.getByLabelText("Tìm sản phẩm")).toHaveValue("ST1");
  await user.click(await screen.findByRole("button", { name: /^Thao tác / }));
  await user.click(await screen.findByRole("menuitem", { name: "Điều chỉnh" }));
  await user.type(screen.getByLabelText("Số lượng dòng 1"), "100");
  expect(screen.getByLabelText("Lý do")).toHaveValue("Tăng số lượng sản phẩm 100 quyển");
  await user.clear(screen.getByLabelText("Số lượng dòng 1"));
  await user.type(screen.getByLabelText("Lý do"), "Tăng");
  await user.selectOptions(screen.getByLabelText("Loại điều chỉnh"), "-1");
  expect(screen.getByLabelText("Lý do")).toHaveValue("");
  await user.type(screen.getByLabelText("Lý do"), "Kiểm kê");
  await user.type(screen.getByLabelText("Số lượng dòng 1"), "1");
  await user.click(await button("Ghi điều chỉnh"));
  expect(await screen.findByRole("alert")).toHaveTextContent("ST1 · Tồn hiện có 0,5");
  await user.click(await button("Xem lại"));
  expect(await button("Ghi điều chỉnh")).toBeDisabled();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.getByText(/Không đủ tồn kho/)).toBeVisible();
  expect(attempts).toHaveLength(1);
  await user.click(await button("Quay lại sửa"));
  await user.clear(screen.getByLabelText("Số lượng dòng 1"));
  await user.type(screen.getByLabelText("Số lượng dòng 1"), "0.5");
  await user.click(await button("Ghi điều chỉnh"));
  await screen.findByText(/Đã lưu/);
  expect(attempts).toMatchObject([
    { delta: "-1", allowNegative: false, expectedNegatives: [] },
    { delta: "-0.5", allowNegative: false, expectedNegatives: [] },
  ]);
});
test("opening another action discards its predecessor's reason only on explicit discard", async () => {
  grants.push("stock.confirm", "stock.void");
  const user = userEvent.setup();
  request.mockImplementation(async (path) => (path.includes("receipts/") ? doc : { rows: [doc] }));
  mount();
  await user.click(await button("Thao tác PNK-01"));
  await user.click(await screen.findByRole("menuitem", { name: "Xem phiếu" }));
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
test("same actor keeps unsent lines across gate remount but not another operator or revoked grant", async () => {
  session.userId = "drafter";
  grants.push("stock.receive", "stock.confirm");
  const user = userEvent.setup();
  request.mockImplementation(async (path) => ({ rows: path.startsWith(root + "?") ? [sku] : [] }));
  mount();
  await user.click(await button("Lập phiếu nhập"));
  await user.click(await button("Thêm Sổ tay · ST1"));
  await user.type(screen.getByLabelText("Lý do"), "Riêng");
  cleanup();
  session.userId = "another";
  mount();
  expect(screen.queryByDisplayValue("Riêng")).toBeNull();
  cleanup();
  session.userId = "drafter";
  session.principal.revision = 2;
  mount();
  expect(screen.getByLabelText("Lý do")).toHaveValue("Riêng");
  expect(screen.getByLabelText("Số lượng dòng 1")).toHaveValue("1");
  cleanup();
  grants.splice(1);
  mount();
  expect(screen.queryByDisplayValue("Riêng")).toBeNull();
  expect(screen.queryByText("Xem lại")).toBeNull();
});
test("only the owner can look up a reload marker, never retry without the body", async () => {
  const key = crypto.randomUUID();
  sessionStorage.setItem("erp.stock.pending:reloaded", key);
  grants.push("stock.receive");
  request.mockImplementation(async (path, opts) => {
    expect(opts.body).toBeUndefined();
    if (path === root + "/operations/" + key) return { kind: "receipt", id: doc.id, revision: 1 };
    if (path.includes("receipts/")) return doc;
    return { rows: [] };
  });
  mount();
  expect(screen.queryByText("Tra cứu kết quả")).toBeNull();
  cleanup();
  session.userId = "reloaded";
  mount();
  expect(screen.queryByText("Thử lại cùng yêu cầu")).toBeNull();
  expect(screen.queryByText("Lập phiếu nhập")).toBeNull();
  await userEvent.click(await button("Tra cứu kết quả"));
  await screen.findByText(/Tìm thấy giao dịch cùng mã/);
  expect(screen.queryByText(/Đã ghi/)).toBeNull();
  expect(Object.values(sessionStorage)).toEqual([key]);
  expect(screen.queryByText("Thử lại cùng yêu cầu")).toBeNull();
});
test.each([false, true])("ledger pins posting only with history grant %s", async (history) => {
  if (history) grants.push("stock.history");
  request.mockImplementation(async (path) => {
    if (path.includes("movements"))
      return {
        rows: [
          {
            id: "m",
            kind: "receipt",
            documentId: doc.id,
            revision: 2,
            posted: doc.day,
            occurred: doc.day,
            delta: "1",
            before: "0",
            after: "1",
          },
        ],
      };
    if (path.includes("receipts/")) return doc;
    return { rows: [sku] };
  });
  mount(Stock);
  await userEvent.click(await screen.findByRole("button", { name: /^Thao tác / }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Sổ kho" }));
  await userEvent.click(await button(history ? "Xem lần 2" : "Xem phiếu hiện tại"));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      root + "-receipts/" + doc.id + (history ? "?revision=2" : ""),
      expect.anything(),
    ),
  );
});
test("an unresolved reload marker keeps documents browseable and requires explicit manual resolution", async () => {
  session.userId = "manual";
  const key = crypto.randomUUID();
  sessionStorage.setItem("erp.stock.pending:manual", key);
  grants.push("stock.receive", "stock.confirm");
  const user = userEvent.setup();
  request.mockImplementation(async (path) => {
    if (path.includes("/operations/"))
      throw new AdminHttpError(404, "STOCK_OPERATION_NOT_FOUND", "Chưa thấy");
    if (path.includes("receipts/")) return doc;
    return { rows: [doc] };
  });
  mount();
  await user.click(await button("Tra cứu kết quả"));
  await screen.findByText(/Chưa tìm thấy kết quả/);
  expect(screen.queryByText("Thử lại cùng yêu cầu")).toBeNull();
  await user.click(await button("Thao tác PNK-01"));
  await user.click(await screen.findByRole("menuitem", { name: "Xem phiếu" }));
  await button("Về danh sách");
  expect(screen.queryByText("Xác nhận nhập")).toBeNull();
  await user.click(await button("Đã đối soát kết quả"));
  await user.click(await button("Ở lại"));
  expect(Object.values(sessionStorage)).toEqual([key]);
  await user.click(await button("Đã đối soát kết quả"));
  await user.click(await button("Đóng yêu cầu"));
  await button("Xác nhận nhập");
  expect(sessionStorage.length).toBe(0);
  expect(request.mock.calls.every(([, opts]) => !opts.body)).toBe(true);
});
test.each(["REVISION_CONFLICT", "IDEMPOTENCY_CONFLICT"])(
  "delayed edit after revalidation: %s",
  async (code) => {
    session.userId = code;
    grants.push("stock.update_receipt");
    const user = userEvent.setup();
    let rejectPost!: (e: Error) => void;
    const post = new Promise((_, reject) => {
      rejectPost = reject;
    });
    request.mockImplementation(async (path, opts) => {
      if (opts.body) return post;
      if (path.startsWith(root + "?")) return { rows: [sku] };
      if (path.includes("/operations/")) return { id: "another", kind: "receipt", revision: 1 };
      if (path.includes("receipts/")) return doc;
      return { rows: [doc] };
    });
    mount();
    await user.click(await button("Thao tác PNK-01"));
    await user.click(await screen.findByRole("menuitem", { name: "Xem phiếu" }));
    await user.click(await button("Sửa nháp"));
    await user.type(screen.getByLabelText("Lý do"), "Bản B");
    await user.click(await button("Xem lại"));
    await user.click(await button("Lưu thay đổi"));
    await screen.findByText("Đang lưu…");
    cleanup();
    session.principal.revision++;
    mount();
    await screen.findByText("Đang lưu…");
    rejectPost(new AdminHttpError(409, code, "Xung đột"));
    if (code === "REVISION_CONFLICT") {
      await screen.findByText(/Đóng bản đang sửa/);
      expect(screen.getByLabelText("Lý do")).toHaveValue("Bản B");
      expect(screen.queryByText("Lập phiếu nhập")).toBeNull();
      expect(sessionStorage.length).toBe(0);
    } else {
      await user.click(await button("Tra cứu kết quả"));
      await screen.findByText(/Tìm thấy giao dịch cùng mã/);
      expect(screen.queryByText(/Đã ghi/)).toBeNull();
      expect(screen.getByText(/Bản B/)).toBeVisible();
      expect(screen.queryByText("Thử lại cùng yêu cầu")).toBeNull();
      expect(sessionStorage.length).toBe(1);
      await user.click(await button("Đã đối soát kết quả"));
      await user.click(await button("Đóng yêu cầu"));
      expect(screen.getByLabelText("Lý do")).toHaveValue("Bản B");
      expect(sessionStorage.length).toBe(0);
    }
    expect(request.mock.calls.filter(([, opts]) => opts.body)).toHaveLength(1);
  },
);

test.each([403, 409])("lookup %s never clears or retries an uncertain write", async (status) => {
  session.userId = "denied-" + status;
  grants.push("stock.confirm");
  const user = userEvent.setup();
  request.mockImplementation(async (path, opts) => {
    if (opts.body) throw new Error("network");
    if (path.includes("/operations/"))
      throw new AdminHttpError(
        status,
        status === 409 ? "OPERATION_RESULT_EXPIRED" : "FORBIDDEN",
        "Không thể xem",
      );
    if (path.includes("receipts/")) return doc;
    return { rows: [doc] };
  });
  mount();
  await user.click(await button("Thao tác PNK-01"));
  await user.click(await screen.findByRole("menuitem", { name: "Xem phiếu" }));
  await user.click(await button("Xác nhận nhập"));
  await user.type(screen.getByLabelText("Lý do"), "Duyệt");
  await user.click(await button("Xem lại"));
  await user.click(await button("Xác nhận nhập"));
  await user.click(await button("Tra cứu kết quả"));
  await screen.findByText(status === 409 ? /Kết quả đã hết hạn/ : /Không còn đủ quyền/);
  expect(screen.queryByText("Thử lại cùng yêu cầu")).toBeNull();
  expect(sessionStorage.length).toBe(1);
  expect(request.mock.calls.filter(([, opts]) => opts.body)).toHaveLength(1);
});

test("stock tables sort on the server and expose Website columns", async () => {
  request.mockResolvedValue({ rows: [sku], total: 1 });
  mount(Stock);
  fireEvent.click(await button("Tồn hiện tại"));
  expect(screen.queryByText("Xuất CSV trang này")).toBeNull();
  fireEvent.click(await button("Cột"));
  expect(await screen.findByRole("checkbox", { name: "Đơn vị" })).toBeChecked();
  fireEvent.click(await button("Số dư"));
  expect(request.mock.calls.at(-1)![0]).toContain("sort=onHand");
  fireEvent.change(screen.getByLabelText("Từ ngày ghi sổ"), { target: { value: "2026-01-01" } });
  expect(request.mock.calls.at(-1)![0]).toContain("from=2026-01-01");
  fireEvent.change(screen.getByLabelText("Trạng thái SKU"), { target: { value: "inactive" } });
  expect(request.mock.calls.at(-1)![0]).toContain("state=inactive");
});

test("CSV requires stock.export and rechecks permission with the filtered page", async () => {
  grants.push("stock.export");
  request.mockResolvedValue({ rows: [sku], total: 1 });
  mount(Stock);
  fireEvent.click(await button("Tồn hiện tại"));
  const csv = await button("Xuất CSV trang này");
  request.mockRejectedValueOnce(new Error("revoked"));
  fireEvent.click(csv);
  expect(await screen.findByRole("alert")).toHaveTextContent("Không thể xuất CSV");
  expect(request.mock.calls.at(-1)![0]).toMatch(/^\/api\/erp\/stock\?.*&export=1$/);
});
