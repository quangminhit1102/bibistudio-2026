import userEvent from "@testing-library/user-event";
import { test, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Items } from "../../src/features/admin/erp/pages";
import { AdminHttpError } from "../../src/lib/admin-http";

const request = vi.fn();
const grants = ["sales_items.view"];
vi.mock("../../src/features/admin/services/context", () => ({
  useAdmin: () => ({
    session: { kind: "http", userId: "staff", principal: { permissions: grants } },
    http: { request },
  }),
}));
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  request.mockReset();
  grants.splice(1);
});
const item = {
  id: "private",
  code: "ABC",
  name: "Sổ",
  barcode: "00123",
  unit: "Cái",
  defaultPrice: "0.1234",
  state: "active",
  revision: "2",
};
function open(client = new QueryClient()) {
  return render(
    <QueryClientProvider client={client}>
      <Items />
    </QueryClientProvider>,
  );
}
test("SKU table uses server pagination, resets filters and gates actions", async () => {
  request.mockResolvedValue({ items: [item], total: 45 });
  open();
  expect(await screen.findByText("00123")).toBeVisible();
  expect(screen.queryByText("Thêm mới")).toBeNull();
  expect(screen.queryByText("Xuất CSV")).toBeNull();
  expect(screen.queryByText("Sửa")).toBeNull();
  fireEvent.click(screen.getByLabelText("Trang cuối"));
  await waitFor(() => expect(request.mock.lastCall?.[0]).toContain("page=3"));
  fireEvent.change(screen.getByLabelText("Trạng thái"), { target: { value: "deleted" } });
  await waitFor(() => expect(request.mock.lastCall?.[0]).toContain("status=deleted"));
  expect(request.mock.lastCall?.[0]).toContain("page=1");
});
test("lost SKU response retains exactly the submitted barcode, price and key across remount", async () => {
  grants.push("sales_items.create");
  request
    .mockResolvedValueOnce({ items: [], total: 0 })
    .mockRejectedValueOnce(new Error("lost"))
    .mockImplementation(async (_, options) =>
      options.method === "POST" ? { id: item.id, revision: 1 } : { items: [item], total: 1 },
    );
  const client = new QueryClient();
  const view = open(client);
  const add = await screen.findByRole("button", { name: "Thêm mới" });
  expect(add.querySelector("svg")).toBeTruthy();
  fireEvent.click(add);
  for (const [label, value] of [
    ["Mã SKU", "ABC"],
    ["Tên sản phẩm", "Sổ"],
    ["Đơn vị", "Cái"],
    ["Mã vạch", "00123"],
    ["Giá mặc định", "0.1234"],
  ])
    fireEvent.change(screen.getByRole("textbox", { name: label }), { target: { value } });
  fireEvent.click(screen.getByText("Lưu"));
  await screen.findByText("Kiểm tra lại");
  const call = request.mock.calls[1];
  expect(call[1].body).toMatchObject({
    key: expect.any(String),
    action: "create",
    barcode: "00123",
    defaultPrice: "0.1234",
  });
  view.unmount();
  open(client);
  fireEvent.click(await screen.findByText("Kiểm tra lại"));
  await screen.findByText("Đã lưu sản phẩm.");
  await waitFor(() =>
    expect(request.mock.calls.filter(([, options]) => options.method === "POST")).toEqual([
      call,
      call,
    ]),
  );
});
test("a missing unit does not block code-only edits", async () => {
  grants.push("sales_items.update");
  request.mockResolvedValue({ items: [{ ...item, unit: null }], total: 1 });
  open();
  await userEvent.click(await screen.findByRole("button", { name: /^Thao tác / }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Sửa" }));
  expect(screen.getByLabelText("Đơn vị")).not.toBeRequired();
  fireEvent.change(screen.getByLabelText("Mã SKU"), { target: { value: "NEW" } });
  fireEvent.click(screen.getByText("Lưu"));
  await waitFor(() =>
    expect(request.mock.calls[1][1].body).toMatchObject({ code: "NEW", unit: null }),
  );
});
test("edit keeps dirty values on Escape and returns focus on explicit discard", async () => {
  grants.push("sales_items.update");
  request.mockResolvedValue({ items: [item], total: 1 });
  open();
  const edit = await screen.findByRole("button", { name: /^Thao tác / });
  edit.focus();
  await userEvent.click(edit);
  await userEvent.click(await screen.findByRole("menuitem", { name: "Sửa" }));
  expect(screen.queryByRole("textbox", { name: "Giá mặc định" })).toBeNull();
  const name = screen.getByRole("textbox", { name: "Tên sản phẩm" });
  fireEvent.change(name, { target: { value: "Mới" } });
  fireEvent.keyDown(document, { key: "Escape" });
  expect(await screen.findByText("Tiếp tục sửa")).toBeVisible();
  expect(name).toHaveValue("Mới");
  fireEvent.click(screen.getByText("Bỏ thay đổi"));
  await waitFor(() => expect(edit).toHaveFocus());
});
test("delete requires confirmation and displays a server link blocker", async () => {
  grants.push("sales_items.delete");
  request
    .mockResolvedValueOnce({ items: [item], total: 1 })
    .mockRejectedValueOnce(new AdminHttpError(409, "ITEM_LINKED", "Còn tồn kho."));
  open();
  await userEvent.click(await screen.findByRole("button", { name: /^Thao tác / }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Xóa" }));
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("Xác nhận"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Còn tồn kho.");
  expect(request.mock.calls[1][1].body).toMatchObject({
    action: "delete",
    id: "private",
    expectedRevision: 2,
  });
});

test("items opens its scoped Excel importer", async () => {
  grants.push("sales_items.create", "sales_items.import");
  request.mockResolvedValue({ items: [], rows: [], total: 0 });
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Import Excel" }));
  expect(await screen.findByRole("dialog")).toHaveTextContent("Chỉ tạo mới");
});
test("reload reconciles actor's items marker without replaying a write", async () => {
  const key = crypto.randomUUID();
  sessionStorage.setItem("erp-items:staff", key);
  request.mockImplementation(async (url, opts) =>
    url.endsWith("/reconcile") ? { saved: true } : { items: [], total: 0 },
  );
  open();
  fireEvent.click(await screen.findByText("Tra cứu lần lưu"));
  await waitFor(() => expect(sessionStorage.getItem("erp-items:staff")).toBeNull());
  expect(request).toHaveBeenCalledWith(
    "/api/erp/items/reconcile",
    expect.objectContaining({ body: { key } }),
  );
});
test("editing a default price submits its own revision", async () => {
  grants.push("sales_items.update", "pricing.update", "pricing.view", "customers.view");
  request.mockResolvedValue({ items: [{ ...item, defaultRevision: "1" }], total: 1 });
  open();
  await userEvent.click(await screen.findByRole("button", { name: /^Thao tác / }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Sửa" }));
  fireEvent.change(screen.getByLabelText("Giá mặc định"), { target: { value: "1234" } });
  fireEvent.click(screen.getByText("Lưu"));
  await waitFor(() =>
    expect(request.mock.calls[1][1].body.priceChange).toEqual({
      defaultRevision: 1,
      price: "1234",
    }),
  );
});
