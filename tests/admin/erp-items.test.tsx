import userEvent from "@testing-library/user-event";
import { test, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Items } from "../../src/features/admin/erp/pages";
import { AdminHttpError } from "../../src/lib/admin-http";

const request = vi.fn();
let fullAccess = false;
const grants = ["sales_items.view"];
vi.mock("../../src/features/admin/services/context", () => ({
  useAdmin: () => ({
    session: { kind: "http", userId: "staff", principal: { permissions: grants, fullAccess } },
    http: { request },
  }),
}));
afterEach(() => {
  fullAccess = false;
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
  itemType: "Sổ tay",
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
  expect(screen.queryByRole("option", { name: "Đã xóa" })).toBeNull();
  fireEvent.change(screen.getByLabelText("Trạng thái"), { target: { value: "inactive" } });
  await waitFor(() => expect(request.mock.lastCall?.[0]).toContain("status=inactive"));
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
  expect(screen.queryByLabelText("Mã SKU")).toBeNull();
  expect(screen.getByLabelText("Mã vạch")).toBeRequired();
  for (const [label, value] of [
    ["Tên sản phẩm", "Sổ"],
    ["Loại sản phẩm", "Sổ tay"],
    ["Đơn vị", "Cái"],
    ["Mã vạch", "00123"],
    ["Giá mặc định", "0.1234"],
  ])
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByText("Lưu"));
  await screen.findByText("Kiểm tra lại");
  const call = request.mock.calls[1];
  expect(call[1].body).not.toHaveProperty("code");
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
  expect(screen.getByLabelText("Mã SKU")).toHaveProperty("readOnly", true);
  fireEvent.click(screen.getByText("Lưu"));
  await waitFor(() => expect(request.mock.calls[1][1].body).toMatchObject({ unit: null }));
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
  fullAccess = true;
  grants.push("sales_items.delete");
  request
    .mockResolvedValueOnce({ items: [item], total: 1 })
    .mockRejectedValueOnce(new AdminHttpError(409, "ITEM_LINKED", "Còn tồn kho."));
  open();
  await userEvent.click(await screen.findByRole("button", { name: /^Thao tác / }));
  expect(screen.queryByRole("menuitem", { name: "Xóa vĩnh viễn" })).toBeNull();
  await userEvent.click(await screen.findByRole("menuitem", { name: "Xóa" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Còn tồn kho.");
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1][1].body).toMatchObject({
    rows: [{ kind: "items", id: "private", revision: 2 }],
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

test("admin receives a delete menu without trash", async () => {
  fullAccess = true;
  grants.push("sales_items.delete");
  request.mockResolvedValue({ items: [item], total: 1 });
  open();
  await userEvent.click(await screen.findByRole("button", { name: /^Thao tác / }));
  expect(screen.getByRole("menuitem", { name: "Xóa" })).toBeVisible();
  expect(screen.queryByText("Xóa vĩnh viễn")).toBeNull();
  expect(screen.queryByText("Thùng rác")).toBeNull();
});
test("a scoped delete grant alone cannot authorize direct deletion", async () => {
  grants.push("sales_items.delete", "sales_items.update");
  request.mockResolvedValue({ items: [item], total: 1 });
  open();
  await userEvent.click(await screen.findByRole("button", { name: /^Thao tác / }));
  expect(screen.queryByRole("menuitem", { name: "Xóa" })).toBeNull();
  expect(screen.queryByLabelText("Chọn trang hiện tại")).toBeNull();
});
test.each(["", "Còn phiếu nháp"])(
  "admin reviews all selected SKUs once, blocker %s",
  async (block) => {
    fullAccess = true;
    const items = [item, { ...item, id: "second", code: "XYZ", name: "Bút" }];
    const rows = items.map(({ id }) => ({ kind: "items", id, revision: 2 }));
    request
      .mockResolvedValueOnce({ items, total: 2 })
      .mockResolvedValueOnce({
        token: "proof",
        details: items.map((r, i) => ({
          ...r,
          ...rows[i],
          stock: "-5.0000",
          orders: 2,
          block: i ? block : "",
        })),
      })
      .mockResolvedValueOnce({ saved: true })
      .mockResolvedValue({ items: [], total: 0 });
    open();
    await userEvent.click(await screen.findByLabelText("Chọn trang hiện tại"));
    await userEvent.click(screen.getByRole("button", { name: "Xóa (2)" }));
    expect(request.mock.calls[1][0]).toBe("/api/erp/records/direct");
    expect(request.mock.calls[1][1].body).toEqual({ rows });
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("-5 → 0");
    expect(dialog).toHaveTextContent("2 phiếu");
    if (block) {
      expect(dialog).toHaveTextContent(block);
      expect(screen.queryByRole("button", { name: "Xóa vĩnh viễn" })).toBeNull();
      return;
    }
    await userEvent.click(screen.getByRole("button", { name: "Xóa vĩnh viễn" }));
    expect(request.mock.calls[2][1].body).toEqual({ rows, token: "proof" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText("Hoàn tác")).toBeNull();
  },
);
